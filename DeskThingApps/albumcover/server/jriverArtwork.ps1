param(
  [Parameter(Mandatory = $true)][string]$RequestBase64,
  [Parameter(Mandatory = $true)][string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

function Normalize-MediaText($Value) {
  if ($null -eq $Value) { return '' }
  $text = ([string]$Value).Normalize([Text.NormalizationForm]::FormKC)
  $text = [regex]::Replace($text, '[\x00-\x1f\x7f]', ' ')
  $text = [regex]::Replace($text, '\s+', ' ').Trim()
  if ($text.Length -gt 300) { $text = $text.Substring(0, 300) }
  return $text
}

function Read-PlayingMetadata($File) {
  $artist = [string]$File.Get('Artist', $false)
  if (-not $artist) { $artist = [string]$File.Get('Album Artist', $false) }
  return @{
    id = 'jriver:' + [string]$File.GetKey()
    track_name = Normalize-MediaText $File.Get('Name', $false)
    artist = Normalize-MediaText $artist
    album = Normalize-MediaText $File.Get('Album', $false)
  }
}

function Test-RequestedMetadata($Actual, $Requested) {
  if ($Requested.id -and $Actual.id -cne $Requested.id) { return $false }
  foreach ($field in @('track_name', 'artist', 'album')) {
    $expected = Normalize-MediaText $Requested.$field
    if ($expected -and -not [string]::Equals($expected, $Actual[$field], [StringComparison]::OrdinalIgnoreCase)) {
      return $false
    }
  }
  return $true
}

$automation = $null
$zones = $null
$zone = $null
$playingFile = $null
$currentFile = $null
$sha256 = $null
$result = $null
try {
  $request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($RequestBase64)) | ConvertFrom-Json
  if (-not (Normalize-MediaText $request.track_name)) {
    throw 'Invalid JRiver artwork request'
  }
  if ($request.id) {
    if ($request.id -cnotmatch '^jriver:([1-9]\d{0,9})$' -or [long]$Matches[1] -gt [int]::MaxValue) {
      throw 'Invalid JRiver file key'
    }
  } elseif ($request.device_id -cne 'fallback:jriver:local' -or
      -not (Normalize-MediaText $request.artist) -or -not (Normalize-MediaText $request.album)) {
    throw 'JRiver identity and complete metadata are required without a file key'
  }
  if (-not [IO.Path]::IsPathRooted($OutputDirectory)) { throw 'Artwork output must be absolute' }
  $destinationDirectory = [IO.Path]::GetFullPath($OutputDirectory)

  # Use the player's existing COM instance only. These methods do not control playback.
  $automation = [Runtime.InteropServices.Marshal]::GetActiveObject('MediaJukebox Application')
  $zones = $automation.GetZones()
  $activeZone = [int]$zones.GetActiveZone()
  $zone = $zones.GetZone($activeZone)
  $playingFile = $zone.GetPlayingFile()
  $metadata = Read-PlayingMetadata $playingFile
  if (-not (Test-RequestedMetadata $metadata $request)) { throw 'The requested track is no longer active' }

  # Media Center 33.tlb: IMAGEFILE_DISPLAY_NO_DEFAULT_STANDARD_JPEG = 7.
  # JRiver extracts embedded artwork itself; absent artwork does not become its default icon.
  $source = [string]$playingFile.GetImageFile(7)
  if (-not $source -or -not [IO.Path]::IsPathRooted($source)) { throw 'No JRiver artwork' }
  $info = Get-Item -LiteralPath $source
  if ($info.PSIsContainer -or $info.Length -le 2 -or $info.Length -gt 20MB) { throw 'Invalid artwork size' }
  $bytes = [IO.File]::ReadAllBytes($source)
  if ($bytes.Length -le 2 -or $bytes.Length -gt 20MB -or $bytes[0] -ne 255 -or $bytes[1] -ne 216) {
    throw 'JRiver did not return a JPEG'
  }

  # Reject a late result if playback moved while JRiver extracted its temporary image.
  if ([int]$zones.GetActiveZone() -ne $activeZone) { throw 'The active JRiver zone changed' }
  $currentFile = $zone.GetPlayingFile()
  $currentMetadata = Read-PlayingMetadata $currentFile
  if ($currentMetadata.id -cne $metadata.id -or -not (Test-RequestedMetadata $currentMetadata $request)) {
    throw 'The active JRiver track changed'
  }
  $sha256 = [Security.Cryptography.SHA256]::Create()
  $hash = ([BitConverter]::ToString($sha256.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant().Substring(0, 24)
  $filename = 'jriver-' + $metadata.id.Substring(7) + '-' + $hash + '.jpg'
  [void][IO.Directory]::CreateDirectory($destinationDirectory)
  $destination = [IO.Path]::Combine($destinationDirectory, $filename)
  [IO.File]::WriteAllBytes($destination, $bytes)
  $metadata.path = $destination
  $result = $metadata
} catch {
  # Missing COM instances and track changes are normal fallback misses.
} finally {
  if ($sha256) { $sha256.Dispose() }
  foreach ($com in @($currentFile, $playingFile, $zone, $zones, $automation)) {
    if ($com -and [Runtime.InteropServices.Marshal]::IsComObject($com)) {
      [void][Runtime.InteropServices.Marshal]::ReleaseComObject($com)
    }
  }
}
ConvertTo-Json -InputObject $result -Compress
