#requires -Version 5.1
<#
.SYNOPSIS
Installs an independent copy of Agent Chat Bridge for one Windows workspace.
.EXAMPLE
.\install.ps1 -Workspace . -Destination "$env:LOCALAPPDATA\AgentChatBridge" -WhatIf
.NOTES
The optional -CreateProject flag permits project creation on a future Codex write.
Only -RegisterPlugin makes changes to Codex during installation.
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [ValidateNotNullOrEmpty()][string]$Workspace = (Get-Location).Path,
    [ValidateNotNullOrEmpty()][string]$Destination = (Join-Path $env:LOCALAPPDATA 'AgentChatBridge'),
    [string]$CodexExe,
    [string]$NodeExe,
    [string]$DshBase,
    [string]$CodexHome = $env:CODEX_HOME,
    [ValidatePattern('^[A-Za-z0-9_.-]+$')][string]$Provider = 'openai',
    [switch]$CreateProject,
    [switch]$RegisterPlugin
)
$ErrorActionPreference = 'Stop'
$version = '3.1.0'

function Resolve-BridgePath([string]$Path) {
    $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
}
function Find-BridgeTool([string]$Path, [string]$Name) {
    if ($Path) {
        $file = Get-Item -LiteralPath $Path -ErrorAction Stop
        if ($file.PSIsContainer -or $file.Extension -ine '.exe') { throw "Expected an executable file for $Name." }
        return $file.FullName
    }
    $found = Get-Command -Name $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) { return $found.Source }
    return ''
}
function Get-BridgeDshSlug([string]$Path) {
    $slug = ($Path -replace '[:\\/]+','-').TrimStart('-')
    $slug = [regex]::Replace($slug, '[^a-zA-Z0-9_.-]', { param($match) '~{0:X4}' -f [int][char]$match.Value })
    return '--' + $slug.Substring(0,[Math]::Min(251,$slug.Length)) + '--'
}
function Write-BridgeJson([string]$Path, $Value) {
    $json = ConvertTo-Json -InputObject $Value -Depth 10
    [IO.File]::WriteAllText($Path, $json + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
}

$workspaceDir = Get-Item -LiteralPath $Workspace -Force
if (-not ($workspaceDir -is [IO.DirectoryInfo])) { throw 'Workspace must be an existing directory.' }
$cwd = $workspaceDir.FullName
$dest = Resolve-BridgePath $Destination
if (Test-Path -LiteralPath $dest) { throw "Destination already exists. Choose a new directory. $dest" }
$dest = $dest.TrimEnd([char]92,[char]47)
if (-not $CodexHome) { $CodexHome = Join-Path $env:USERPROFILE '.codex' }
if (-not $DshBase) { $DshBase = Join-Path $env:USERPROFILE ('.dsh-beta/sessions/' + (Get-BridgeDshSlug $cwd)) }
$node = Find-BridgeTool $NodeExe 'node.exe'
if (-not $node) { throw 'Install Node.js 24 or newer or supply -NodeExe.' }
$nodeVersion = & $node --version
if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^v([0-9]+)\.' -or [int]$Matches[1] -lt 24) {
    throw 'This bridge requires Node.js 24 or newer.'
}
$codex = Find-BridgeTool $CodexExe 'codex.exe'
if (-not $codex -and $RegisterPlugin) { throw 'Plugin registration requires -CodexExe or codex.exe on PATH.' }
$settings = [ordered]@{
    cwd = $cwd
    base = Resolve-BridgePath $DshBase
    home = Resolve-BridgePath $CodexHome
    node = $node
    exe = $codex
    version = $version
    provider = $Provider
    registerPlugin = $false
    createProject = [bool]$CreateProject
}

# Execute only the registry validator. No adapter, watcher or session reader is loaded.
& $node (Join-Path $PSScriptRoot 'engine/registry.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Invalid agents.json.' }
$registry = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'agents.json') | ConvertFrom-Json
$pluginRoot = 'marketplace/plugins/agent-chat-bridge'
$skillRoot = "$pluginRoot/skills/agent-chat-bridge"
$files = @(
    'agents.json','panel.ps1','manage.ps1','run-listener.ps1','engine/append-owned.ps1',
    'marketplace/.agents/plugins/marketplace.json',"$pluginRoot/.codex-plugin/plugin.json",
    "$skillRoot/SKILL.md","$skillRoot/agents/openai.yaml","$skillRoot/scripts/manage.ps1"
)
# Never copy an existing installation's local settings, mappings, transcripts or logs.
foreach ($folder in 'engine','adapters') {
    $dir = Join-Path $PSScriptRoot $folder
    if (Test-Path -LiteralPath $dir -PathType Container) {
        $files += @(Get-ChildItem -LiteralPath $dir -File -Filter '*.mjs' | ForEach-Object { "$folder/$($_.Name)" })
    }
}
foreach ($agent in $registry.agents) {
    if ($agent.enabled -is [bool] -and -not $agent.enabled) { continue }
    if ($agent.module -and $files -cnotcontains "adapters/$($agent.module)") { throw "Missing adapter $($agent.module)." }
}
foreach ($file in $files) {
    $item = Get-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Invalid package file $file." }
}
$plan = "Install Agent Chat Bridge $version for $cwd. Register plugin = $RegisterPlugin. Allow future project creation = $CreateProject"
if (-not $PSCmdlet.ShouldProcess($dest,$plan)) { return }

# Stage a complete installation next to its destination, then move it without replacement.
$parent = [IO.Path]::GetDirectoryName($dest)
$stage = Join-Path $parent ('.bridge-stage-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($stage)
try {
    [void][IO.Directory]::CreateDirectory((Join-Path $stage 'adapters'))
    foreach ($file in $files) {
        $target = Join-Path $stage $file
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
        [IO.File]::Copy((Join-Path $PSScriptRoot $file), $target, $false)
    }
    Write-BridgeJson (Join-Path $stage 'engine/settings.json') $settings
    Write-BridgeJson (Join-Path $stage 'engine/state.json') ([ordered]@{rows=@{}; skip=@{}; project=$null})
    Write-BridgeJson (Join-Path $stage 'engine/modes.json') @{}
    Write-BridgeJson (Join-Path $stage "$skillRoot/scripts/installation.json") @{directory=$dest}
    [IO.Directory]::Move($stage,$dest)
} finally {
    if ([IO.Directory]::Exists($stage) -and [IO.Path]::GetDirectoryName($stage) -eq $parent -and
        [IO.Path]::GetFileName($stage) -match '^\.bridge-stage-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}
$control = Join-Path $dest 'manage.ps1'
if ($RegisterPlugin) {
    try { & $control register-plugin | Out-Null }
    catch { throw "Files installed in $dest. Plugin registration failed. Fix the reported problem and retry with manage.ps1 register-plugin. $_" }
}
[pscustomobject]@{ directory=$dest; controller=$control; workspace=$cwd; version=$version; registerPlugin=[bool]$RegisterPlugin; createProject=[bool]$CreateProject }
