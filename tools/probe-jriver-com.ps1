$ErrorActionPreference = 'Stop'

$application = New-Object -ComObject 'MediaJukebox Application'
$playlist = $application.GetCurPlaylist()
$zones = $application.GetZones()
$activeZoneIndex = $zones.GetActiveZone()
$activeZone = $zones.GetZone($activeZoneIndex)
$playback = $activeZone.GetPlayback()
$playingFile = $activeZone.GetPlayingFile()

function Get-ComProperty {
  param($Object, [string] $Name)
  try {
    return $Object.GetType().InvokeMember(
      $Name,
      [Reflection.BindingFlags]::GetProperty,
      $null,
      $Object,
      @()
    )
  } catch {
    return "ERROR: $($_.Exception.Message)"
  }
}

[pscustomobject]@{
  State = Get-ComProperty $playback 'State'
  Position = Get-ComProperty $playback 'Position'
  Duration = Get-ComProperty $playback 'Duration'
  PlaylistPosition = Get-ComProperty $playlist 'Position'
  ActiveZone = $activeZoneIndex
  ZoneName = $activeZone.GetName()
  FileKey = if ($playingFile) { $playingFile.GetKey() } else { $null }
  Title = if ($playingFile) { Get-ComProperty $playingFile 'Name' } else { '' }
  Artist = if ($playingFile) { Get-ComProperty $playingFile 'Artist' } else { '' }
  Album = if ($playingFile) { Get-ComProperty $playingFile 'Album' } else { '' }
} | ConvertTo-Json -Compress
