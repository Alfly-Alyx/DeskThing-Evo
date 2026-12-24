import { useMusicStore, useSettingsStore } from '@src/stores'
import { ViewMode } from '@deskthing/types'
import { useEffect, useRef, useState, memo } from 'react'
import Logger from '@src/utils/Logger'

interface ProgressBarProps {
  className?: string
}

/**
 * The `ProgressBar` component is a React functional component that renders a progress bar for a music player. It uses the `useMusicStore` and `useSettingsStore` hooks to access the necessary state and functions from the application's stores.

 * The component handles various user interactions, such as dragging the progress bar, clicking on the progress bar, and handling touch events. It updates the progress of the current song and triggers actions like seeking, playing the next song, or playing the previous song based on the user's interactions.

 * The component also manages the state of the progress bar, including the total length of the song, the current progress, and whether the user is currently dragging the progress bar. It updates the progress bar's appearance based on the current progress and the user's theme settings.
 */
const ProgressBar: React.FC<ProgressBarProps> = memo(
  ({ className }) => {
    const miniplayerState = useSettingsStore((store) => store.preferences.miniplayer)
    const primary = useSettingsStore((store) => store.preferences.theme.primary)
    const setMiniplayerState = useSettingsStore((store) => store.updatePreferences)
    const songData = useMusicStore((store) => store.song)
    const seek = useMusicStore((store) => store.seek)
    const requestSongData = useMusicStore((store) => store.requestMusicData)
    const [totalLength, setTotalLength] = useState(0)
    const [progress, setCurrentProgress] = useState(0)
    const [isDragging, setIsDragging] = useState(false)
    const dragProgress = useRef(0)
    const dragging = useRef(false)
    const suppressNextClick = useRef(false)

    useEffect(() => {
      if (!songData || isDragging) return

      const reportedDuration = Math.max(0, Number(songData.track_duration) || 0)
      const reportedProgress = Math.max(0, Number(songData.track_progress) || 0)

      if (reportedDuration > 0) {
        setTotalLength(reportedDuration)
        setCurrentProgress(Math.min(reportedProgress, reportedDuration))
      } else {
        setTotalLength(0)
        setCurrentProgress(reportedProgress)
      }

      if (!songData.is_playing || reportedDuration <= 0) return

      // Advance from the clock, not by +1 s per tick: a busy Car Thing delays
      // timers, and adding a fixed second each tick then made the bar lag and
      // jump at the next update.
      const base = Math.min(reportedProgress, reportedDuration)
      const startedAt = Date.now()
      const timer = setInterval(() => {
        setCurrentProgress(Math.min(base + (Date.now() - startedAt), reportedDuration))
      }, 250)
      return () => clearInterval(timer)
    }, [
      songData?.id,
      songData?.track_duration,
      songData?.track_progress,
      songData?.is_playing,
      isDragging
    ])

    useEffect(() => {
      // Checking if the song is done
      let isValid = true
      let timeoutId: NodeJS.Timeout | undefined = undefined
      if (totalLength > 0 && totalLength <= progress && !isDragging) {
        setCurrentProgress(totalLength)

        timeoutId = setTimeout(() => {
          // manually request song data after a delay to avoid race conditions
          if (isValid) {
            requestSongData()
          }
        }, 2000)
      }

      return () => {
        isValid = false
        clearTimeout(timeoutId)
      }
    }, [progress, totalLength, isDragging])

    const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
      if (miniplayerState.state == 'hidden') return
      if (e.cancelable) {
        e.preventDefault()
      }
      e.stopPropagation()
      const rect = e.currentTarget.getBoundingClientRect()
      if (totalLength <= 0) return
      const newProgress = Math.max(
        0,
        Math.min(totalLength, ((e.clientX - rect.left) / rect.width) * totalLength)
      )
      e.currentTarget.setPointerCapture(e.pointerId)
      dragProgress.current = newProgress
      dragging.current = true
      setCurrentProgress(newProgress)
      setIsDragging(true)
    }

    const finishDrag = () => {
      if (miniplayerState.state == 'hidden' || !dragging.current) return
      const requestedProgress = dragProgress.current
      Logger.info('mouse up ' + requestedProgress)
      // The progress bar always controls the position, including both ends.
      // Previous/next have their own buttons and made edge drags unexpectedly
      // change the YouTube video instead of seeking where the user released.
      Logger.info('seeking to ' + requestedProgress)
      seek(Math.round(requestedProgress))
      dragging.current = false
      setIsDragging(false)
      suppressNextClick.current = true
      window.setTimeout(() => {
        suppressNextClick.current = false
      }, 0)
    }

    const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
      if (miniplayerState.state == 'hidden') return
      if (dragging.current) {
        const rect = e.currentTarget.getBoundingClientRect()
        const x = e.clientX - rect.left
        const percentage = x / rect.width
        const newProgress = Math.max(0, Math.min(totalLength, percentage * totalLength))
        dragProgress.current = newProgress
        setCurrentProgress(newProgress)
      }
    }

    const handlePointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
      finishDrag()
    }

    const handlePointerCancel = (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
      dragging.current = false
      setIsDragging(false)
    }

    const onClick = (e: React.MouseEvent<HTMLButtonElement>) => {
      if (miniplayerState.state == 'hidden') {
        setMiniplayerState({
          miniplayer: {
            position: miniplayerState.position || 'bottom',
            state: ViewMode.PEEK,
            visible: miniplayerState.visible ?? true
          }
        })
        return
      }

      // Some Chromium builds used by the DeskThing do not preserve the
      // mouse-down state when the thin progress bar receives the mouse-up.
      // A normal click therefore needs its own reliable seek path.
      if (suppressNextClick.current || totalLength <= 0) return
      const rect = e.currentTarget.getBoundingClientRect()
      const requestedProgress = Math.max(
        0,
        Math.min(totalLength, ((e.clientX - rect.left) / rect.width) * totalLength)
      )
      setCurrentProgress(requestedProgress)
      seek(Math.round(requestedProgress))
    }

    return (
      <button
        className={`${className} w-screen ${isDragging ? 'h-6' : 'h-2'} transition-[height] bg-zinc-900`}
        onClick={onClick}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
      >
        <div className="w-full absolute h-5 -top-5"></div>
        <div
          style={{
            width: `${totalLength > 0 ? (progress / totalLength) * 100 : 0}%`,
            backgroundColor: primary
          }}
          className="h-full w-full bottom-0 bg-gray-200"
        ></div>
      </button>
    )
  },
  (prevProps, nextProps) => {
    return prevProps.className === nextProps.className
  }
)

export default ProgressBar
