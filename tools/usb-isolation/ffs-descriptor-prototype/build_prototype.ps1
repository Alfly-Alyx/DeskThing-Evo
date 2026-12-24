[CmdletBinding()]
param(
    [string]$ZigPath = (Join-Path $PSScriptRoot '..\out\toolchains\zig-x86_64-windows-0.16.0\zig.exe')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$taskCompiler = (Resolve-Path -LiteralPath $ZigPath).ProviderPath
$taskExpectedHash = '086ce9d47ba42f33a514e1a6e04eb1d4a8fa1d75e0868e0213caad447c91e864'
if ((Get-FileHash -LiteralPath $taskCompiler -Algorithm SHA256).Hash.ToLowerInvariant() -ne $taskExpectedHash) {
    throw 'Unexpected compiler identity; use the pinned official Zig 0.16.0 toolchain.'
}
if ((& $taskCompiler version) -ne '0.16.0' -or $LASTEXITCODE -ne 0) {
    throw 'Unexpected Zig compiler version.'
}

$taskOldGlobalCache = $env:ZIG_GLOBAL_CACHE_DIR
$taskOldLocalCache = $env:ZIG_LOCAL_CACHE_DIR
Push-Location -LiteralPath $PSScriptRoot
try {
    New-Item -ItemType Directory -Path (Join-Path $PSScriptRoot 'out') -Force | Out-Null
    $env:ZIG_GLOBAL_CACHE_DIR = Join-Path $PSScriptRoot 'out\zig-global-cache'
    $env:ZIG_LOCAL_CACHE_DIR = Join-Path $PSScriptRoot 'out\zig-local-cache'

    & $taskCompiler cc -target arm-linux-gnueabihf.2.17 -std=c11 -shared -fPIC -O2 -s -Wall -Wextra -Werror -fvisibility=hidden '-Wl,-z,defs' '-Wl,-z,relro' '-Wl,-z,now' '-Wl,-soname,libevo_ffs_descriptor.so' -o out/libevo_ffs_descriptor.so preload_write.c ffs_descriptor.c -ldl
    if ($LASTEXITCODE -ne 0) { throw 'ARM library build failed.' }
    node .\inspect_arm_elf.cjs
    if ($LASTEXITCODE -ne 0) { throw 'ARM ELF audit failed.' }

    & $taskCompiler cc -target x86_64-linux-gnu.2.17 -std=c11 -shared -fPIC -O2 -s -Wall -Wextra -Werror -fvisibility=hidden '-Wl,-z,defs' '-Wl,-z,relro' '-Wl,-z,now' -o out/libevo_ffs_descriptor_host.so preload_write.c ffs_descriptor.c -ldl
    if ($LASTEXITCODE -ne 0) { throw 'Host library build failed.' }
    & $taskCompiler cc -target x86_64-linux-gnu.2.17 -std=c11 -O2 -UNDEBUG -Wall -Wextra -Werror -o out/test_descriptor_host ffs_descriptor.c test_descriptor.c
    if ($LASTEXITCODE -ne 0) { throw 'Host descriptor test build failed.' }
    & $taskCompiler cc -target x86_64-linux-gnu.2.17 -std=c11 -O2 -UNDEBUG -Wall -Wextra -Werror -o out/test_interposer_host test_interposer.c
    if ($LASTEXITCODE -ne 0) { throw 'Host interposition test build failed.' }
    & $taskCompiler cc -target x86_64-linux-gnu.2.17 -std=c11 -O2 -UNDEBUG -Wall -Wextra -Werror -o out/test_interposer_mock_host test_interposer_mock.c ffs_descriptor.c -ldl
    if ($LASTEXITCODE -ne 0) { throw 'Host mocked interposition test build failed.' }
} finally {
    $env:ZIG_GLOBAL_CACHE_DIR = $taskOldGlobalCache
    $env:ZIG_LOCAL_CACHE_DIR = $taskOldLocalCache
    Pop-Location
}
