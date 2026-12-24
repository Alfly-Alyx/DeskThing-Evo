// Passive aggregation only. This module never queries Windows or controls a
// player; it consumes the observations already made by the regression harness.
export async function runSeekPhases(phases, results, now = Date.now) {
  const failures = []
  for (const [name, action] of phases) {
    const result = { beganAt: now(), details: {} }
    results[name] = result
    try {
      await action(result.details)
      result.status = 'pass'
    } catch (error) {
      result.status = 'fail'
      result.error = error.message
      failures.push(`${name}: ${error.message}`)
    } finally {
      result.finishedAt = now()
      result.elapsedMs = result.finishedAt - result.beganAt
    }
  }
  if (failures.length) throw new Error(`Seek phases failed — ${failures.join('; ')}`)
}

export class SeekPropagationTracker {
  constructor(entries, { limitMs, osToleranceMs = 1800, physicalToleranceMs = 3000 }) {
    this.entries = entries
    this.limitMs = limitMs
    this.osToleranceMs = osToleranceMs
    this.physicalToleranceMs = physicalToleranceMs
    this.candidates = new Map()
  }

  begin({ caseId, sessionId, targetMs, commandBeganAt, title, artist }) {
    const entry = {
      id: this.entries.length,
      caseId,
      sessionId,
      targetMs,
      commandBeganAt,
      expectedMedia: { title, artist },
      physicalLimitMs: this.limitMs,
      osToleranceMs: this.osToleranceMs,
      physicalToleranceMs: this.physicalToleranceMs,
      outcome: 'awaiting-os-position',
      unavailableTimelineSamples: 0,
      scope: 'Observed Windows position to physical DeskThing; independent of the original scenario result'
    }
    this.entries.push(entry)
    return entry
  }

  commandResult(entry, { at, finishedAt, response }) {
    entry.commandBeganAt = at
    entry.commandFinishedAt = finishedAt
    entry.commandResponse = response
    if (!response?.ok) entry.outcome = 'command-not-accepted'
    const candidate = this.candidates.get(entry.id)
    if (candidate && candidate.receivedAt < at) this.candidates.delete(entry.id)
  }

  otherSeek({ sessionId, targetMs, at, via }) {
    for (const entry of this.entries) {
      if (!['awaiting-os-position', 'awaiting-physical-position'].includes(entry.outcome) || entry.sessionId !== sessionId || entry.commandFinishedAt == null || at <= entry.commandFinishedAt) continue
      entry.outcome = 'superseded-by-another-seek'
      entry.superseded = { at, targetMs, ...(via ? { via } : {}) }
      this.candidates.delete(entry.id)
    }
  }

  observeStatus(read) {
    if (read.request?.command !== 'timeline') return
    for (const entry of this.entries) {
      if (entry.outcome !== 'awaiting-os-position' || read.request.id !== entry.sessionId || read.beganAt < entry.commandBeganAt) continue
      const state = read.response
      entry.lastOsReadId = read.id
      entry.lastOsObservedAt = read.finishedAt
      if (!state?.ok || !Number.isFinite(state.durationMs) || !(state.durationMs > 0) || !Number.isFinite(state.positionMs)) {
        entry.unavailableTimelineSamples++
        entry.firstUnavailableOsReadId ??= read.id
        entry.lastUnavailableOsReadId = read.id
        continue
      }
      if (Math.abs(state.positionMs - entry.targetMs) > this.osToleranceMs) continue
      entry.osConfirmation = { readId: read.id, beganAt: read.beganAt, observedAt: read.finishedAt, caseId: read.caseId ?? null, positionMs: state.positionMs, durationMs: state.durationMs, isPlaying: state.isPlaying }
      entry.osConfirmationDelayMs = read.finishedAt - entry.commandBeganAt
      entry.physicalDeadlineAt = read.finishedAt + this.limitMs
      entry.outcome = 'awaiting-physical-position'
      const candidate = this.candidates.get(entry.id)
      if (candidate) this.confirmPhysical(entry, candidate)
    }
  }

  observeFrame(frame) {
    if (frame.origin !== 'physical-deskthing') return
    for (const entry of this.entries) {
      if (!['awaiting-os-position', 'awaiting-physical-position'].includes(entry.outcome) || frame.device_id !== entry.sessionId || frame.receivedAt < entry.commandBeganAt) continue
      const title = frame.track_name ?? frame.song_title
      if (entry.expectedMedia.title && title && title !== entry.expectedMedia.title) {
        entry.outcome = 'media-changed-before-confirmation'
        entry.mediaChangedAt = frame.receivedAt
        this.candidates.delete(entry.id)
        continue
      }
      if (entry.expectedMedia.artist && frame.artist && frame.artist !== entry.expectedMedia.artist) continue
      const positionMs = Number(frame.track_progress ?? frame.progress)
      const durationMs = Number(frame.track_duration ?? frame.duration)
      if (!(durationMs > 0) || !Number.isFinite(positionMs) || Math.abs(positionMs - entry.targetMs) > this.physicalToleranceMs) continue
      if (!this.candidates.has(entry.id)) this.candidates.set(entry.id, frame)
      if (entry.osConfirmation) this.confirmPhysical(entry, this.candidates.get(entry.id))
    }
  }

  confirmPhysical(entry, frame) {
    entry.physicalConfirmation = { receivedAt: frame.receivedAt, deviceId: frame.device_id, positionMs: Number(frame.track_progress ?? frame.progress), durationMs: Number(frame.track_duration ?? frame.duration), isPlaying: frame.is_playing }
    entry.physicalPrecededOsObservation = frame.receivedAt < entry.osConfirmation.observedAt
    entry.observedPropagationMs = Math.max(0, frame.receivedAt - entry.osConfirmation.observedAt)
    entry.outcome = entry.observedPropagationMs <= this.limitMs ? 'propagated-within-limit' : 'propagated-after-limit'
    this.candidates.delete(entry.id)
  }

  caseOutcome(caseId, status, error, failedAt) {
    for (const entry of this.entries) {
      if (entry.caseId !== caseId) continue
      entry.originalScenario = { status, ...(error ? { error, failedAt } : {}) }
    }
  }

  finish(at) {
    for (const entry of this.entries) {
      entry.observationFinishedAt = at
      if (entry.outcome === 'awaiting-os-position') entry.outcome = 'os-position-not-observed'
      else if (entry.outcome === 'awaiting-physical-position') entry.outcome = at >= entry.physicalDeadlineAt ? 'physical-position-not-confirmed-within-limit' : 'observation-ended-before-physical-deadline'
    }
    this.candidates.clear()
  }
}
