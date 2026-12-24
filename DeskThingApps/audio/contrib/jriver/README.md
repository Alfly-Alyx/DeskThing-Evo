# JRiver Media Center integration for DeskThing

This folder isolates the JRiver-specific part of DeskThing Evo so it can be
reviewed and proposed to the original DeskThingApps repository independently
from the Evo user-interface and installer changes.

## Problem

JRiver Media Center 33 does not publish a Windows Global System Media Transport
Controls session in this setup. Reading `curplaylist.jmd` is also insufficient:
the playlist index may move during prebuffering, and its file timestamp is not
the audible playback position. This caused stale or early track changes and a
progress bar offset of roughly 20 to 30 seconds.

## Solution

`JRiverAutomationBridge.ps1` attaches to JRiver's already running local COM
automation object (`MediaJukebox Application`) and reads the active zone:

- exact file key, title, artist and album;
- exact playback position and duration;
- playing / paused state;
- play, pause, stop, next and previous commands.

It does not enable Media Network, open a listening port, or require an MCWS
access key.

JRiver declares `State`, `Position` and `Duration` as legacy `VAR_DISPATCH`
members in `Media Center 33.tlb`. PowerShell returns `null` for those members,
so the bridge reads their dispatch IDs directly:

- `State`: 1
- `Position`: 3
- `Duration`: 4

One important transport detail is that JRiver's `Play()` restarts the current
file. Resuming a paused file must call `Pause()` again because it is a toggle.

## Integration

Dot-source the bridge once from the Windows media worker:

```powershell
. "$PSScriptRoot/JRiverAutomationBridge.ps1"
```

Poll `Get-DeskThingJRiverStatus` and translate its object to DeskThing's media
message. Route JRiver transport requests through
`Invoke-DeskThingJRiverCommand`.

Keep the existing Windows media-session path for other players and use JRiver
automation only when the active player is JRiver or when the user explicitly
selects JRiver.

## Validation on Media Center 33

- Track change observed on the DeskThing 42 ms after the JRiver source change.
- Repeated status reads took 61 to 80 ms after initialization.
- Title, artist, album, duration and progress were verified on the device.
- Pause and resume were verified without restarting the current track.
- The implementation attaches with `GetActiveObject`; it never launches a
  second JRiver instance.

This contribution is intended to be submitted under the original
DeskThingApps repository's licensing and attribution terms.
