[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$scriptPath = Join-Path $PSScriptRoot 'publish-evo-release.ps1'
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
# Load definitions only: no production entry point, no credentials or HTTP calls.
foreach ($definition in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] }, $false)) {
    Invoke-Expression $definition.Extent.Text
}
$script:passed = 0
function Assert-True([bool]$Condition, [string]$Label) {
    if (-not $Condition) { throw "FAIL: $Label" }
    $script:passed++
}
function Assert-Throws([scriptblock]$Action, [string]$Label) {
    $thrown = $false
    try { & $Action | Out-Null } catch { $thrown = $true }
    Assert-True $thrown $Label
}

$api = 'https://api.github.com/repos/Alfly-Alyx/DeskThing-Evo'
$sha = 'a' * 40
foreach ($pair in @(
    @('GET', "$api/commits/$sha"), @('GET', "$api/git/ref/tags/v0.13.36"),
    @('GET', "$api/git/tags/$sha"), @('GET', "$api/releases?per_page=100&page=1"),
    @('GET', "$api/releases/42/assets?per_page=100&page=2"),
    @('POST', "$api/releases"), @('PATCH', "$api/releases/42"),
    @('POST', 'https://uploads.github.com/repos/Alfly-Alyx/DeskThing-Evo/releases/42/assets?name=deskthing-evo-win-0.13.36-setup.exe'),
    @('POST', 'https://uploads.github.com/repos/Alfly-Alyx/DeskThing-Evo/releases/42/assets?name=latest.yml')
)) { Assert-EvoRequestUri $pair[0] $pair[1]; Assert-True $true 'Exact repository endpoint accepted' }
foreach ($pair in @(
    @('DELETE', "$api/releases/42"), @('POST', "$api/releases/42"), @('GET', 'https://api.github.com/repos/attacker/DeskThing-Evo/releases?per_page=100&page=1'),
    @('GET', 'https://api.github.com.evil.test/repos/Alfly-Alyx/DeskThing-Evo/releases?per_page=100&page=1'),
    @('GET', 'http://api.github.com/repos/Alfly-Alyx/DeskThing-Evo/releases?per_page=100&page=1'),
    @('GET', "https://user:secret@api.github.com/repos/Alfly-Alyx/DeskThing-Evo/commits/$sha"),
    @('GET', "$api/../Other/releases?per_page=100&page=1"),
    @('GET', "$api/releases/42#fragment"), @('PATCH', "$api/releases/42?redirect=evil"),
    @('POST', 'https://uploads.github.com/repos/Alfly-Alyx/DeskThing-Evo/releases/42/assets?name=other.exe'),
    @('POST', 'https://uploads.github.com/repos/Alfly-Alyx/DeskThing-Evo/releases/42/assets?name=latest.yml&label=anything')
)) { Assert-Throws { Assert-EvoRequestUri $pair[0] $pair[1] } 'Unexpected HTTP operation, host or repository refused' }

$hash512 = ('A' * 86) + '=='
$metadata = "version: 0.13.36`nfiles:`n  - url: deskthing-evo-win-0.13.36-setup.exe`n    sha512: $hash512`n    size: 100`npath: deskthing-evo-win-0.13.36-setup.exe`nsha512: $hash512`nreleaseDate: '2026-09-06T10:09:58.222Z'`n"
Assert-EvoUpdateMetadata $metadata '0.13.36' 'deskthing-evo-win-0.13.36-setup.exe' 100 $hash512
Assert-True $true 'Exact Windows update metadata accepted'
foreach ($bad in @(
    $metadata.Replace('version: 0.13.36', 'version: 0.13.35'), $metadata.Replace('size: 100', 'size: 99'),
    $metadata.Replace('deskthing-evo-win-0.13.36-setup.exe', '../other.exe'),
    $metadata.Replace($hash512, ('B' * 86) + '=='), ($metadata + "path: evil.exe`n"),
    $metadata.Replace('files:', 'files: &alias')
)) { Assert-Throws { Assert-EvoUpdateMetadata $bad '0.13.36' 'deskthing-evo-win-0.13.36-setup.exe' 100 $hash512 } 'Mismatched or ambiguous update metadata refused' }
Assert-Throws { Assert-EvoRegularPath '\\server\share\notes.md' } 'Network notes are refused'
Assert-Throws { Assert-EvoRegularPath ($scriptPath + ':secret') } 'Alternate data stream is refused'
Assert-Throws { Assert-EvoRegularPath $PSScriptRoot } 'Directory is not an artifact'

$stream = New-Object IO.MemoryStream(,[Text.Encoding]::UTF8.GetBytes('abc'))
try {
    Assert-True ((Get-EvoStreamHash $stream SHA256) -ceq 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad') 'Stream SHA256 is correct'
    Assert-True ($stream.Position -eq 0) 'Hashing rewinds the held stream'
} finally { $stream.Dispose() }

$script:gitOrigin = 'https://github.com/Alfly-Alyx/DeskThing-Evo.git'
$script:gitHead = $sha
$script:gitDirty = $false
$script:gitVersion = '0.13.36'
$script:gitTop = 'C:/fixture'
function Invoke-EvoGit([string]$Root, [string[]]$GitArguments) {
    switch ($GitArguments -join ' ') {
        'remote get-url origin' { return $script:gitOrigin }
        'rev-parse --show-toplevel' { return $script:gitTop }
        'rev-parse --verify HEAD' { return $script:gitHead }
        'diff --quiet HEAD --' { if ($script:gitDirty) { throw 'Mock tracked changes.' }; return '' }
        default {
            if ($GitArguments[0] -eq 'show') { return (@{ name = 'deskthing-evo'; version = $script:gitVersion } | ConvertTo-Json) }
            throw 'TEST BUG: unexpected git operation.'
        }
    }
}
Assert-EvoGitState 'C:\fixture' $sha '0.13.36'
Assert-True $true 'Exact origin, HEAD and committed server version accepted'
$script:gitOrigin = 'https://github.com/ItsRiprod/DeskThing.git'
Assert-Throws { Assert-EvoGitState 'C:\fixture' $sha '0.13.36' } 'Original upstream cannot be release destination'
$script:gitOrigin = 'https://user:secret@github.com/Alfly-Alyx/DeskThing-Evo.git'
Assert-Throws { Assert-EvoGitState 'C:\fixture' $sha '0.13.36' } 'Embedded origin credentials are refused'
$script:gitOrigin = 'https://github.com/Alfly-Alyx/DeskThing-Evo.git'
$script:gitHead = 'f' * 40
Assert-Throws { Assert-EvoGitState 'C:\fixture' $sha '0.13.36' } 'Unapproved HEAD is refused'
$script:gitHead = $sha
$script:gitDirty = $true
Assert-Throws { Assert-EvoGitState 'C:\fixture' $sha '0.13.36' } 'Uncommitted tracked modifications are refused'
$script:gitDirty = $false
$script:gitVersion = '0.13.35'
Assert-Throws { Assert-EvoGitState 'C:\fixture' $sha '0.13.36' } 'Committed package version must match artifacts'
$script:gitVersion = '0.13.36'
$script:gitTop = 'C:/other'
Assert-Throws { Assert-EvoGitState 'C:\fixture' $sha '0.13.36' } 'Unexpected repository root refused'

$script:context = [pscustomobject]@{
    Root = 'C:\fixture'; Commit = $sha; Version = '0.13.36'; Tag = 'v0.13.36'; Title = 'DeskThing Evo v0.13.36'; Body = 'User-approved release notes.'
    Assets = @(
        [pscustomobject]@{ Name = 'deskthing-evo-win-0.13.36-setup.exe'; Size = 100; Sha256 = ('b' * 64) },
        [pscustomobject]@{ Name = 'deskthing-evo-win-0.13.36-setup.exe.blockmap'; Size = 30; Sha256 = ('c' * 64) },
        [pscustomobject]@{ Name = 'latest.yml'; Size = 20; Sha256 = ('d' * 64) }
    )
}
function New-MockRelease {
    return [pscustomobject]@{
        id = 42; tag_name = $script:context.Tag; target_commitish = $script:context.Commit; name = $script:context.Title
        body = $script:context.Body; draft = $true; prerelease = $false
        url = 'https://api.github.com/repos/Alfly-Alyx/DeskThing-Evo/releases/42'
        upload_url = 'https://uploads.github.com/repos/Alfly-Alyx/DeskThing-Evo/releases/42/assets{?name,label}'
    }
}
function New-MockAsset($Local) {
    return [pscustomobject]@{ name = $Local.Name; size = $Local.Size; digest = "sha256:$($Local.Sha256)"; state = 'uploaded' }
}
function Reset-Fixture {
    $script:release = $null
    $script:remoteAssets = @()
    $script:calls = @()
    $script:remoteCommit = $script:context.Commit
    $script:tagCommit = $null
    $script:failUpload = $false
    $script:concurrentPublish = $false
}
# All network and authentication dependencies are mocks. Never call the real ones.
function Get-EvoCredential { throw 'TEST BUG: credential access is forbidden.' }
function Invoke-EvoApi([string]$Method, [string]$Url, [string]$Token, $Body = $null, $Asset = $null, [switch]$AllowNotFound) {
    Assert-EvoRequestUri $Method $Url
    $script:calls += [pscustomobject]@{ Method = $Method; Url = $Url; Body = $Body }
    if ($Method -eq 'GET' -and $Url -match '/commits/') { return [pscustomobject]@{ sha = $script:remoteCommit } }
    if ($Method -eq 'GET' -and $Url -match '/git/ref/tags/') {
        if ($null -eq $script:tagCommit) { return $null }
        return [pscustomobject]@{ ref = "refs/tags/$($script:context.Tag)"; object = [pscustomobject]@{ type = 'commit'; sha = $script:tagCommit } }
    }
    if ($Method -eq 'GET' -and $Url -match '/releases\?') { if ($null -ne $script:release) { return $script:release }; return }
    if ($Method -eq 'GET' -and $Url -match '/assets\?') { return $script:remoteAssets }
    if ($Method -eq 'GET' -and $Url -match '/releases/42$') {
        if ($script:concurrentPublish) { $script:release.draft = $false }
        return $script:release
    }
    if ($Method -eq 'POST' -and $Url -match 'api.github.com/.*/releases$') {
        $script:release = New-MockRelease
        return $script:release
    }
    if ($Method -eq 'POST' -and $Url.StartsWith('https://uploads.github.com/')) {
        if ($script:failUpload) { throw 'Simulated uncertain upload, no retries allowed.' }
        $item = New-MockAsset $Asset
        $script:remoteAssets += $item
        return $item
    }
    if ($Method -eq 'PATCH') { $script:release.draft = $false; $script:tagCommit = $script:context.Commit; return $script:release }
    throw 'Unrecognized mocked endpoint.'
}

Reset-Fixture
$status = Invoke-EvoReleaseStage $script:context status 'mock-only'
Assert-True ($status.state -ceq 'absent') 'Status reports absent release'
Assert-True (@($script:calls | Where-Object { $_.Method -ne 'GET' }).Count -eq 0) 'Status never writes'
Assert-Throws { Invoke-EvoReleaseStage $script:context upload 'mock-only' } 'Upload cannot create a release'
Assert-Throws { Invoke-EvoReleaseStage $script:context publish 'mock-only' } 'Publish cannot create a release'

Reset-Fixture
$status = Invoke-EvoReleaseStage $script:context create-draft 'mock-only'
$creates = @($script:calls | Where-Object { $_.Method -eq 'POST' })
Assert-True ($status.state -ceq 'draft' -and $creates.Count -eq 1 -and $creates[0].Body.draft -eq $true) 'Creation is draft-only'
Assert-True ($creates[0].Body.target_commitish -ceq $sha -and $creates[0].Body.generate_release_notes -eq $false) 'Creation pins commit and approved notes'
[void](Invoke-EvoReleaseStage $script:context create-draft 'mock-only')
Assert-True (@($script:calls | Where-Object { $_.Method -eq 'POST' }).Count -eq 1) 'Identical draft resumes without creating another'
Assert-Throws { Invoke-EvoReleaseStage $script:context publish 'mock-only' } 'Missing assets block publication'
$status = Invoke-EvoReleaseStage $script:context upload 'mock-only'
Assert-True ($status.uploaded -eq 3 -and $status.state -ceq 'draft') 'All three assets uploaded into draft'
$writesBefore = @($script:calls | Where-Object { $_.Method -ne 'GET' }).Count
[void](Invoke-EvoReleaseStage $script:context upload 'mock-only')
Assert-True (@($script:calls | Where-Object { $_.Method -ne 'GET' }).Count -eq $writesBefore) 'Identical assets resume without replacement'
$status = Invoke-EvoReleaseStage $script:context publish 'mock-only'
Assert-True ($status.state -ceq 'published') 'Verified draft publishes only in publish stage'
$patches = @($script:calls | Where-Object { $_.Method -eq 'PATCH' })
Assert-True ($patches.Count -eq 1 -and $patches[0].Body.draft -eq $false -and $patches[0].Body.Keys.Count -eq 2) 'Publish changes only draft and latest flags'
[void](Invoke-EvoReleaseStage $script:context publish 'mock-only')
Assert-True (@($script:calls | Where-Object { $_.Method -eq 'PATCH' }).Count -eq 1) 'Identical published release is never overwritten'
$script:tagCommit = $null
Assert-Throws { Invoke-EvoReleaseStage $script:context status 'mock-only' } 'An orphan published release is not reported as verified'

foreach ($field in @('name', 'target_commitish', 'body', 'upload_url', 'url')) {
    Reset-Fixture
    $script:release = New-MockRelease
    $script:release.$field = 'different'
    Assert-Throws { Invoke-EvoReleaseStage $script:context upload 'mock-only' } 'Different release metadata blocks writes'
    Assert-True (@($script:calls | Where-Object { $_.Method -ne 'GET' }).Count -eq 0) 'Conflicting metadata is not overwritten'
}
foreach ($field in @('digest', 'size', 'state', 'name')) {
    Reset-Fixture
    $script:release = New-MockRelease
    $bad = New-MockAsset $script:context.Assets[0]
    $bad.$field = 'different'
    $script:remoteAssets = @($bad)
    Assert-Throws { Invoke-EvoReleaseStage $script:context upload 'mock-only' } 'Different or incomplete asset blocks upload'
    Assert-True (@($script:calls | Where-Object { $_.Method -ne 'GET' }).Count -eq 0) 'Conflicting assets are not replaced'
}
Reset-Fixture
$script:release = New-MockRelease
$script:remoteAssets = @(New-MockAsset $script:context.Assets[0]; New-MockAsset $script:context.Assets[0])
Assert-Throws { Invoke-EvoReleaseStage $script:context upload 'mock-only' } 'Duplicate assets block writes'
Reset-Fixture
$script:remoteCommit = 'f' * 40
Assert-Throws { Invoke-EvoReleaseStage $script:context create-draft 'mock-only' } 'Unpushed or mismatched remote commit blocks creation'
Reset-Fixture
$script:tagCommit = 'f' * 40
Assert-Throws { Invoke-EvoReleaseStage $script:context create-draft 'mock-only' } 'Existing wrong tag cannot be moved or reused'
Reset-Fixture
$script:release = New-MockRelease
$script:failUpload = $true
Assert-Throws { Invoke-EvoReleaseStage $script:context upload 'mock-only' } 'Uncertain upload aborts'
Assert-True (@($script:calls | Where-Object { $_.Method -eq 'POST' }).Count -eq 1) 'Uncertain upload is never retried automatically'
Reset-Fixture
$script:release = New-MockRelease
$script:concurrentPublish = $true
Assert-Throws { Invoke-EvoReleaseStage $script:context upload 'mock-only' } 'Concurrently published release stops uploads'
Assert-True (@($script:calls | Where-Object { $_.Method -ne 'GET' }).Count -eq 0) 'Concurrent publication receives no writes'

Write-Output "PASS: $script:passed release-helper checks; all HTTP and authentication mocked."
