#requires -Version 5.1
$ErrorActionPreference = 'Stop'
$engine = Join-Path $PSScriptRoot 'engine'
if (Test-Path -LiteralPath (Join-Path $engine 'disabled')) { return }
$settings = Get-Content -LiteralPath (Join-Path $engine 'settings.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not (Test-Path -LiteralPath $settings.node -PathType Leaf)) {
    throw 'Update the Node.js path in engine/settings.json.'
}
& $settings.node (Join-Path $engine 'watcher.mjs')
if ($LASTEXITCODE -ne 0) { throw "Listener failed with exit code $LASTEXITCODE." }
