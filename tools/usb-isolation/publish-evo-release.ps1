<#
Stage-by-stage GitHub release helper. No git push/tag/reset; no asset/release deletion.
Examples (replace both hashes with independently reviewed full hashes):
  .\publish-evo-release.ps1 -Mode status -Commit <40-hex> -InstallerSha256 <64-hex>
  .\publish-evo-release.ps1 -Mode create-draft -Commit <40-hex> -InstallerSha256 <64-hex> -ReleaseBodyPath <approved-notes.md>
Repeat with upload, then publish only after reviewing status. Each invocation
revalidates local files and the remote commit/tag/release. Never automatically retries
a write after uncertain network failure: rerun status to reconcile first.
The explicit installer hash must come from the independently built/tested artifact;
this helper validates consistency, but does not establish binary build provenance.
REST schemas: https://docs.github.com/en/rest/releases/releases
              https://docs.github.com/en/rest/releases/assets
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('status', 'create-draft', 'upload', 'publish')][string]$Mode,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{40}$')][string]$Commit,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$InstallerSha256,
    [string]$ArtifactsDirectory,
    [string]$ReleaseBodyPath
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Assert-EvoRegularPath([string]$Path, [switch]$Directory) {
    if ([string]::IsNullOrWhiteSpace($Path) -or $Path -match '["\r\n\x00]' -or $Path.StartsWith('\\')) { throw 'Unsafe local release path.' }
    $full = [IO.Path]::GetFullPath($Path)
    if ($full.Substring([IO.Path]::GetPathRoot($full).Length).Contains(':')) { throw 'Alternate data streams are not allowed.' }
    $item = Get-Item -LiteralPath $full -Force -ErrorAction Stop
    if ([bool]$item.PSIsContainer -ne [bool]$Directory) { throw 'Release path has the wrong file type.' }
    $current = $item
    while ($null -ne $current) {
        if (($current.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Release paths must not contain links or junctions.' }
        if ($current -is [IO.DirectoryInfo]) { $current = $current.Parent } else { $current = $current.Directory }
    }
    return $full
}

function Invoke-EvoGit([string]$Root, [string[]]$GitArguments) {
    $output = @(& git -C $Root @GitArguments 2>$null)
    if ($LASTEXITCODE -ne 0) { throw 'Read-only git verification failed.' }
    return ($output -join "`n").Trim()
}

function Assert-EvoGitState([string]$Root, [string]$ExpectedCommit, [string]$Version) {
    $origin = Invoke-EvoGit $Root @('remote', 'get-url', 'origin')
    if ($origin -cnotmatch '^https://github\.com/Alfly-Alyx/DeskThing-Evo(?:\.git)?$') { throw 'Origin is not the fixed EVO repository.' }
    $top = Invoke-EvoGit $Root @('rev-parse', '--show-toplevel')
    if ([IO.Path]::GetFullPath($top).TrimEnd('\', '/') -ine $Root.TrimEnd('\', '/')) { throw 'Unexpected repository root.' }
    $head = Invoke-EvoGit $Root @('rev-parse', '--verify', 'HEAD')
    if ($head -ine $ExpectedCommit) { throw 'HEAD does not match the explicitly approved commit.' }
    # Dirty tracked or staged source files invalidate the claimed build commit.
    [void](Invoke-EvoGit $Root @('diff', '--quiet', 'HEAD', '--'))
    $committed = (Invoke-EvoGit $Root @('show', ($ExpectedCommit + ':DeskThingServer/package.json'))) | ConvertFrom-Json
    if ($committed.version -cne $Version -or $committed.name -cne 'deskthing-evo') { throw 'The committed server version differs from the release.' }
}

function Get-EvoStreamHash([IO.Stream]$Stream, [ValidateSet('SHA256', 'SHA512')][string]$Algorithm) {
    $hasher = [Security.Cryptography.HashAlgorithm]::Create($Algorithm)
    try {
        $Stream.Position = 0
        $bytes = $hasher.ComputeHash($Stream)
        if ($Algorithm -eq 'SHA512') { return [Convert]::ToBase64String($bytes) }
        return ([BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
    } finally { $Stream.Position = 0; $hasher.Dispose() }
}

function Assert-EvoUpdateMetadata([string]$Text, [string]$Version, [string]$InstallerName, [long]$InstallerSize, [string]$InstallerSha512) {
    # Accept only electron-builder's single-Windows-installer metadata schema.
    # Reject extra YAML keys/aliases/duplicate values rather than guessing at YAML.
    $pattern = '\Aversion: (?<version>[0-9]+\.[0-9]+\.[0-9]+)\r?\nfiles:\r?\n  - url: (?<url>[A-Za-z0-9.-]+)\r?\n    sha512: (?<filehash>[A-Za-z0-9+/]{86}==)\r?\n    size: (?<size>[0-9]+)\r?\npath: (?<path>[A-Za-z0-9.-]+)\r?\nsha512: (?<hash>[A-Za-z0-9+/]{86}==)\r?\nreleaseDate: ''(?<date>[0-9T:.Z-]+)''\r?\n?\z'
    $match = [regex]::Match($Text, $pattern)
    if (-not $match.Success -or $match.Groups['version'].Value -cne $Version -or
        $match.Groups['url'].Value -cne $InstallerName -or $match.Groups['path'].Value -cne $InstallerName -or
        $match.Groups['size'].Value -cne $InstallerSize.ToString([Globalization.CultureInfo]::InvariantCulture) -or
        $match.Groups['filehash'].Value -cne $InstallerSha512 -or $match.Groups['hash'].Value -cne $InstallerSha512) {
        throw 'latest.yml does not exactly describe the approved installer and server version.'
    }
}

function New-EvoReleaseContext([string]$Root, [string]$Directory, [string]$ExpectedCommit, [string]$ExpectedSha256, [string]$NotesPath, [string]$Stage) {
    $streams = @()
    try {
        $Root = Assert-EvoRegularPath $Root -Directory
        $packagePath = Assert-EvoRegularPath (Join-Path $Root 'DeskThingServer\package.json')
        $package = [IO.File]::ReadAllText($packagePath) | ConvertFrom-Json
        if ($package.name -cne 'deskthing-evo' -or $package.version -cnotmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$') { throw 'Unexpected server package or release version.' }
        Assert-EvoGitState $Root $ExpectedCommit $package.version
        if (-not $Directory) { $Directory = Join-Path $Root 'DeskThingServer\dist' }
        $Directory = Assert-EvoRegularPath $Directory -Directory
        $installer = "deskthing-evo-win-$($package.version)-setup.exe"
        $assets = @()
        foreach ($name in @($installer, "$installer.blockmap", 'latest.yml')) {
            $path = Assert-EvoRegularPath (Join-Path $Directory $name)
            # Hold handles for the entire operation, denying concurrent writes/deletes.
            $stream = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
            $streams += $stream
            if ($stream.Length -le 0) { throw 'A release artifact is empty.' }
            $assets += [pscustomobject]@{ Name = $name; Path = $path; Stream = $stream; Size = $stream.Length; Sha256 = (Get-EvoStreamHash $stream SHA256) }
        }
        if ($assets[0].Sha256 -ine $ExpectedSha256) { throw 'Installer SHA256 differs from the explicitly approved hash.' }
        $installerSha512 = Get-EvoStreamHash $assets[0].Stream SHA512
        Assert-EvoUpdateMetadata ([IO.File]::ReadAllText($assets[2].Path)) $package.version $installer $assets[0].Size $installerSha512
        $body = $null
        if ($NotesPath) {
            $NotesPath = Assert-EvoRegularPath $NotesPath
            if ((Get-Item -LiteralPath $NotesPath).Length -gt 100000) { throw 'Release notes exceed the reviewable size limit.' }
            $body = [IO.File]::ReadAllText($NotesPath)
            if ([string]::IsNullOrWhiteSpace($body) -or $body.Contains([char]0)) { throw 'Release notes must contain approved nonempty text.' }
        } elseif ($Stage -ne 'status') { throw 'An approved local ReleaseBodyPath is required for every write stage.' }
        return [pscustomobject]@{
            Root = $Root; Commit = $ExpectedCommit.ToLowerInvariant(); Version = $package.version
            Tag = "v$($package.version)"; Title = "DeskThing Evo v$($package.version)"; Body = $body; Assets = $assets
        }
    } catch { foreach ($stream in $streams) { $stream.Dispose() }; throw }
}

function Get-EvoCredential([string]$Root) {
    # Only Git Credential Manager through git's configured credential plumbing.
    # No credential files, terminal output, persistent env vars, or command arguments.
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = 'git.exe'
    $start.Arguments = '-C "' + $Root + '" credential fill'
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.EnvironmentVariables['GIT_TERMINAL_PROMPT'] = '0'
    $start.EnvironmentVariables['GCM_INTERACTIVE'] = 'Never'
    $process = New-Object Diagnostics.Process
    $process.StartInfo = $start
    $raw = $null
    try {
        if (-not $process.Start()) { throw 'Git credential lookup could not start.' }
        $output = $process.StandardOutput.ReadToEndAsync()
        $errors = $process.StandardError.ReadToEndAsync()
        $process.StandardInput.Write("protocol=https`nhost=github.com`npath=Alfly-Alyx/DeskThing-Evo.git`n`n")
        $process.StandardInput.Close()
        if (-not $process.WaitForExit(30000)) { try { $process.Kill() } catch {}; throw 'Git credential lookup timed out.' }
        $raw = $output.GetAwaiter().GetResult()
        [void]$errors.GetAwaiter().GetResult()
        if ($process.ExitCode -ne 0) { throw 'Git credential lookup failed.' }
        $passwords = @($raw -split '\r?\n' | Where-Object { $_.StartsWith('password=') })
        if ($passwords.Count -ne 1 -or $passwords[0].Length -le 9) { throw 'No unique GitHub credential was returned.' }
        $token = $passwords[0].Substring(9)
        if ($token -match '[\s\x00]') { throw 'Invalid GitHub credential.' }
        return $token
    } catch { throw 'GitHub authentication is unavailable; no credential details have been emitted.' }
    finally { $raw = $null; $passwords = $null; $token = $null; $output = $null; $errors = $null; $process.Dispose() }
}

function Assert-EvoRequestUri([string]$Method, [string]$Url) {
    $api = 'https://api\.github\.com/repos/Alfly-Alyx/DeskThing-Evo'
    $allowed = switch ($Method) {
        'GET' { @("^$api/commits/[a-f0-9]{40}$", "^$api/git/ref/tags/v[0-9]+\.[0-9]+\.[0-9]+$", "^$api/git/tags/[a-f0-9]{40}$", "^$api/releases\?per_page=100&page=[1-9][0-9]*$", "^$api/releases/[1-9][0-9]*$", "^$api/releases/[1-9][0-9]*/assets\?per_page=100&page=[1-9][0-9]*$") }
        'POST' { @("^$api/releases$", '^https://uploads\.github\.com/repos/Alfly-Alyx/DeskThing-Evo/releases/[1-9][0-9]*/assets\?name=(?:deskthing-evo-win-[0-9]+\.[0-9]+\.[0-9]+-setup\.exe(?:\.blockmap)?|latest\.yml)$') }
        'PATCH' { @("^$api/releases/[1-9][0-9]*$") }
        default { @() }
    }
    if (-not @($allowed | Where-Object { [regex]::IsMatch($Url, $_, [Text.RegularExpressions.RegexOptions]::CultureInvariant) }).Count) {
        throw 'Request refused outside the fixed repository release endpoints.'
    }
}

function Invoke-EvoApi([string]$Method, [string]$Url, [string]$Token, $Body = $null, $Asset = $null, [switch]$AllowNotFound) {
    Assert-EvoRequestUri $Method $Url
    Add-Type -AssemblyName System.Net.Http
    $handler = New-Object Net.Http.HttpClientHandler
    $handler.AllowAutoRedirect = $false # Never forward the bearer credential elsewhere.
    $client = New-Object Net.Http.HttpClient($handler)
    $client.Timeout = [TimeSpan]::FromMinutes(15)
    $request = New-Object Net.Http.HttpRequestMessage([Net.Http.HttpMethod]::new($Method), $Url)
    $upload = $null
    try {
        $request.Headers.Authorization = [Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $Token)
        $request.Headers.Add('Accept', 'application/vnd.github+json')
        $request.Headers.Add('X-GitHub-Api-Version', '2026-03-10')
        $request.Headers.Add('User-Agent', 'DeskThing-Evo-reviewed-release-helper')
        if ($null -ne $Asset) {
            # A separate read handle is denied write sharing while context stays locked.
            $upload = [IO.File]::Open($Asset.Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
            if ($upload.Length -ne $Asset.Size -or (Get-EvoStreamHash $upload SHA256) -cne $Asset.Sha256) { throw 'Upload handle does not match the approved artifact.' }
            $request.Content = [Net.Http.StreamContent]::new($upload)
            $request.Content.Headers.ContentType = [Net.Http.Headers.MediaTypeHeaderValue]::new('application/octet-stream')
            $request.Content.Headers.ContentLength = $Asset.Size
        } elseif ($null -ne $Body) {
            $request.Content = [Net.Http.StringContent]::new(($Body | ConvertTo-Json -Depth 10 -Compress), [Text.Encoding]::UTF8, 'application/json')
        }
        $response = $client.SendAsync($request).GetAwaiter().GetResult()
        try {
            $status = [int]$response.StatusCode
            if ($status -eq 404 -and $AllowNotFound) { return $null }
            if ($status -lt 200 -or $status -ge 300) { throw 'HTTP request not confirmed.' }
            $text = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            return ($text | ConvertFrom-Json)
        } finally { $response.Dispose() }
    } catch {
        # Never include request headers, response body or exception objects: an
        # uncertain POST/PATCH may have succeeded and must be reconciled by status.
        throw 'GitHub request was not confirmed. Run status before retrying any write; no automatic retry occurred.'
    } finally { $request.Dispose(); if ($null -ne $upload) { $upload.Dispose() }; $client.Dispose(); $handler.Dispose(); $Token = $null }
}

function Get-EvoRemoteList([string]$Url, [string]$Token) {
    $all = @()
    for ($page = 1; $page -le 100; $page++) {
        $batch = @(Invoke-EvoApi GET ($Url + '?per_page=100&page=' + $page) $Token)
        $all += $batch
        if ($batch.Count -lt 100) { return ,$all }
    }
    throw 'Remote listing exceeded the bounded pagination limit; no write allowed.'
}

function Assert-EvoRemoteCommit($Context, [string]$Token, [switch]$RequireTag) {
    $base = 'https://api.github.com/repos/Alfly-Alyx/DeskThing-Evo'
    $remote = Invoke-EvoApi GET "$base/commits/$($Context.Commit)" $Token
    if ($remote.sha -cne $Context.Commit) { throw 'Approved commit is not confirmed on the fixed remote repository.' }
    $reference = Invoke-EvoApi GET "$base/git/ref/tags/$($Context.Tag)" $Token -AllowNotFound
    if ($null -eq $reference) {
        if ($RequireTag) { throw 'The published release tag is not confirmed on the approved commit.' }
        return
    }
    if ($reference.ref -cne "refs/tags/$($Context.Tag)") { throw 'Unexpected remote tag reference.' }
    $object = $reference.object
    for ($depth = 0; $depth -lt 8 -and $object.type -eq 'tag'; $depth++) {
        if ($object.sha -cnotmatch '^[a-f0-9]{40}$') { throw 'Malformed annotated tag.' }
        $tag = Invoke-EvoApi GET "$base/git/tags/$($object.sha)" $Token
        if ($tag.sha -cne $object.sha) { throw 'Annotated tag identity mismatch.' }
        $object = $tag.object
    }
    if ($object.type -cne 'commit' -or $object.sha -cne $Context.Commit) { throw 'Existing remote tag points to another commit.' }
}

function Assert-EvoRelease($Release, $Context) {
    if ($Release.id.ToString() -cnotmatch '^[1-9][0-9]*$' -or
        $Release.tag_name -cne $Context.Tag -or $Release.target_commitish -cne $Context.Commit -or
        $Release.name -cne $Context.Title -or $Release.prerelease -ne $false -or
        ($Release.draft -ne $true -and $Release.draft -ne $false) -or
        ($null -ne $Context.Body -and $Release.body -cne $Context.Body)) { throw 'Existing release metadata differs; nothing will be overwritten.' }
    $expected = "https://api.github.com/repos/Alfly-Alyx/DeskThing-Evo/releases/$($Release.id)"
    if ($Release.url -cne $expected -or $Release.upload_url -cne "https://uploads.github.com/repos/Alfly-Alyx/DeskThing-Evo/releases/$($Release.id)/assets{?name,label}") { throw 'Release URLs do not belong to the fixed repository.' }
}

function Assert-EvoAssets($RemoteAssets, $Context, [switch]$RequireComplete) {
    foreach ($asset in @($RemoteAssets)) {
        $matches = @($Context.Assets | Where-Object { $_.Name -ceq $asset.name })
        if ($matches.Count -ne 1 -or @($RemoteAssets | Where-Object { $_.name -ceq $asset.name }).Count -ne 1) { throw 'Unexpected or duplicate release asset; no overwrite allowed.' }
        $local = $matches[0]
        if ($asset.state -cne 'uploaded' -or $asset.size -ne $local.Size -or $asset.digest -cne "sha256:$($local.Sha256)") { throw 'Existing asset is incomplete or has a different size/digest; no overwrite allowed.' }
    }
    if ($RequireComplete -and @($RemoteAssets).Count -ne $Context.Assets.Count) { throw 'All three verified assets are required before publishing.' }
}

function Invoke-EvoReleaseStage($Context, [string]$Stage, [string]$Token) {
    $base = 'https://api.github.com/repos/Alfly-Alyx/DeskThing-Evo'
    Assert-EvoRemoteCommit $Context $Token
    $releases = Get-EvoRemoteList "$base/releases" $Token
    $matches = @($releases | Where-Object { $_.tag_name -ceq $Context.Tag })
    if ($matches.Count -gt 1) { throw 'Duplicate remote release tags; no write allowed.' }
    $release = if ($matches.Count -eq 1) { $matches[0] } else { $null }
    if ($null -eq $release) {
        if ($Stage -eq 'status') { return [pscustomobject]@{ stage = $Stage; tag = $Context.Tag; commit = $Context.Commit; state = 'absent'; uploaded = 0 } }
        if ($Stage -ne 'create-draft') { throw 'Create and review a draft before this stage.' }
        $release = Invoke-EvoApi POST "$base/releases" $Token @{
            tag_name = $Context.Tag; target_commitish = $Context.Commit; name = $Context.Title
            body = $Context.Body; draft = $true; prerelease = $false; generate_release_notes = $false
        }
    }
    Assert-EvoRelease $release $Context
    $assets = Get-EvoRemoteList "$base/releases/$($release.id)/assets" $Token
    Assert-EvoAssets $assets $Context
    if (-not $release.draft) {
        Assert-EvoRemoteCommit $Context $Token -RequireTag
        Assert-EvoAssets $assets $Context -RequireComplete
        return [pscustomobject]@{ stage = $Stage; tag = $Context.Tag; commit = $Context.Commit; state = 'already-published-identical'; uploaded = $assets.Count }
    }
    if ($Stage -eq 'upload') {
        foreach ($asset in $Context.Assets) {
            if (@($assets | Where-Object { $_.name -ceq $asset.Name }).Count) { continue }
            # Refetch each time so a concurrently published draft is not modified.
            $release = Invoke-EvoApi GET "$base/releases/$($release.id)" $Token
            Assert-EvoRelease $release $Context
            if (-not $release.draft) { throw 'Draft was published concurrently; upload stopped.' }
            $uploaded = Invoke-EvoApi POST "https://uploads.github.com/repos/Alfly-Alyx/DeskThing-Evo/releases/$($release.id)/assets?name=$($asset.Name)" $Token -Asset $asset
            Assert-EvoAssets @($uploaded) $Context
            $assets += $uploaded
        }
        $assets = Get-EvoRemoteList "$base/releases/$($release.id)/assets" $Token
        Assert-EvoAssets $assets $Context -RequireComplete
    }
    if ($Stage -eq 'publish') {
        Assert-EvoAssets $assets $Context -RequireComplete
        Assert-EvoRemoteCommit $Context $Token
        $release = Invoke-EvoApi GET "$base/releases/$($release.id)" $Token
        Assert-EvoRelease $release $Context
        $assets = Get-EvoRemoteList "$base/releases/$($release.id)/assets" $Token
        Assert-EvoAssets $assets $Context -RequireComplete
        if ($release.draft) {
            $release = Invoke-EvoApi PATCH "$base/releases/$($release.id)" $Token @{ draft = $false; make_latest = 'true' }
            Assert-EvoRelease $release $Context
            if ($release.draft) { throw 'Publication is not confirmed; reconcile with status.' }
        }
        Assert-EvoRemoteCommit $Context $Token -RequireTag
        $assets = Get-EvoRemoteList "$base/releases/$($release.id)/assets" $Token
        Assert-EvoAssets $assets $Context -RequireComplete
        return [pscustomobject]@{ stage = $Stage; tag = $Context.Tag; commit = $Context.Commit; state = 'published'; uploaded = $assets.Count }
    }
    return [pscustomobject]@{ stage = $Stage; tag = $Context.Tag; commit = $Context.Commit; state = 'draft'; uploaded = $assets.Count; expected = $Context.Assets.Count }
}

# Entry point is deliberately separate so tests load function definitions only.
$context = $null
$credential = $null
try {
    $repositoryRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
    $context = New-EvoReleaseContext $repositoryRoot $ArtifactsDirectory $Commit $InstallerSha256 $ReleaseBodyPath $Mode
    $credential = Get-EvoCredential $context.Root
    Invoke-EvoReleaseStage $context $Mode $credential | ConvertTo-Json -Depth 6
} finally {
    $credential = $null
    if ($null -ne $context) { foreach ($asset in $context.Assets) { $asset.Stream.Dispose() } }
    $context = $null
}
