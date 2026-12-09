# One headless process at a time across the T-063 workers. Labels are immutable.
# Example: .\tools\qa\t063-gpu.ps1 --focus t063materials --label t063-materials-baseline --game-revision b348917
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$mutex = [Threading.Mutex]::new($false, 'Local\TO2011DemoQA-GPU')
$owned = $false
Push-Location $root
try {
    try { $owned = $mutex.WaitOne([TimeSpan]::FromMinutes(15)) }
    catch [Threading.AbandonedMutexException] { $owned = $true }
    if (-not $owned) { throw 'GPU lane busy; no browser was launched.' }
    if ($args.Length -ge 2 -and $args[0] -eq '--live-gfx') {
        $liveArgs = $args[1..($args.Length-1)]
        & node (Join-Path $PSScriptRoot 'live-gfx-probe.mjs') @liveArgs
    } else {
        & node (Join-Path $PSScriptRoot 'audit-baseline.mjs') @args
    }
    $code = $LASTEXITCODE
} finally {
    if ($owned) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
    Pop-Location
}
exit $code
