param(
    [ValidateSet('panel','status','catalog','sync','select','auto','verify','pause','resume','start')]
    [string]$Action = 'status',
    [string]$Source = 'dsh',
    [string]$Value = '',
    [string]$Target = 'codex'
)
$ErrorActionPreference = 'Stop'
# Created in the installed copy before Codex caches the plugin.
$link = Join-Path $PSScriptRoot 'installation.json'
if (-not (Test-Path -LiteralPath $link -PathType Leaf)) {
    throw 'Install the bridge using install.ps1 -RegisterPlugin first.'
}
$directory = (Get-Content -Raw -Encoding UTF8 -LiteralPath $link | ConvertFrom-Json).directory
$controller = Join-Path $directory 'manage.ps1'
if (-not (Test-Path -LiteralPath $controller -PathType Leaf)) {
    throw 'The linked Agent Chat Bridge installation could not be found.'
}
& $controller -Action $Action -Source $Source -Value $Value -Target $Target
