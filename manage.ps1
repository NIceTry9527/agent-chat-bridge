#requires -Version 5.1
<#
.SYNOPSIS
Manage one installed bridge. Start runs a listener for this session only.
Install also registers a per-user login shortcut. Stop-auto removes it.
Uninstall stops the listener and removes this installation's integrations.
It preserves the installation, local mappings and all conversations.
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Position=0)]
    [ValidateSet('sync','status','verify','pause','resume','start','stop','install','stop-auto','register-plugin','uninstall','panel','catalog','select','auto')]
    [string]$Action = 'status',
    [Parameter(Position=1)][string]$Source = 'dsh',
    [Parameter(Position=2)][string]$Value = '',
    [Parameter(Position=3)][string]$Target = 'codex'
)
$ErrorActionPreference = 'Stop'
$Action = $Action.ToLowerInvariant()
$engine = Join-Path $PSScriptRoot 'engine'
$settingsFile = Join-Path $engine 'settings.json'
if (-not (Test-Path -LiteralPath $settingsFile -PathType Leaf)) {
    throw 'Run install.ps1 first, then use manage.ps1 in the installation directory.'
}
$settings = Get-Content -LiteralPath $settingsFile -Raw -Encoding UTF8 | ConvertFrom-Json
$sync = Join-Path $engine 'sync.mjs'
$disabled = Join-Path $engine 'disabled'
$winPS = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
$listener = Join-Path $PSScriptRoot 'run-listener.ps1'
$launchArgs = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File "' + $listener + '"'
$pluginId = 'agent-chat-bridge@bridge-local'
$market = Join-Path $PSScriptRoot 'marketplace'

if ($Target -ne 'codex' -and $Action -notin 'select','catalog') { throw 'Only catalog and select accept a custom destination.' }
if ($Action -in 'catalog','select','sync','auto') {
    $registry = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'agents.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $agents = @($registry.agents | Where-Object { $_.enabled -isnot [bool] -or $_.enabled })
    $id = if ($Source -ceq 'codexall') { 'codex' } else { $Source }
    if ($agents.id -cnotcontains $id -or $agents.id -cnotcontains $Target -or $id -ceq $Target) {
        throw 'Choose two distinct enabled agents from agents.json.'
    }
    if ($Action -eq 'auto' -and ($Value -cnotin 'on','off' -or -not ($agents | Where-Object id -CEQ $id).auto)) {
        throw 'Use on or off with a source that supports automatic import.'
    }
    if ($Action -eq 'select' -and $Value -cnotmatch '^[a-f0-9]{64}(,[a-f0-9]{64}){0,199}$') {
        throw 'Pass 1 to 200 catalog keys as a single comma-separated string.'
    }
}
if ($Action -notin 'status','catalog' -and -not $PSCmdlet.ShouldProcess($PSScriptRoot, "Agent Chat Bridge $Action $Source $Target")) { return }

function Invoke-BridgeSync {
    if (-not (Test-Path -LiteralPath $settings.node -PathType Leaf)) { throw 'Update the Node.js path in engine/settings.json.' }
    $result = & $settings.node $sync @args
    if ($LASTEXITCODE -ne 0) { throw "Bridge command failed. $result" }
    $result
}
function Read-BridgeStatus { Invoke-BridgeSync status | ConvertFrom-Json }
function Get-BridgeShortcutPath {
    $startup = Join-Path $env:APPDATA 'Microsoft/Windows/Start Menu/Programs/Startup'
    # Keep login shortcuts independent across installations.
    $hasher = [Security.Cryptography.SHA256]::Create()
    try {
        $hash = $hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($PSScriptRoot.ToUpperInvariant()))
        $id = [BitConverter]::ToString($hash,0,6).Replace('-','')
    } finally { $hasher.Dispose() }
    Join-Path $startup "Agent Chat Bridge $id.lnk"
}
function Get-BridgeShortcut {
    $path = Get-BridgeShortcutPath
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
    if ($shortcut.Arguments -ne $launchArgs -or $shortcut.TargetPath -ne $winPS) { throw 'The startup shortcut belongs to another installation.' }
    $shortcut
}
function Enable-BridgeStartup {
    if (Get-BridgeShortcut) { return }
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Get-BridgeShortcutPath))
    $shortcut.TargetPath = $winPS
    $shortcut.Arguments = $launchArgs
    $shortcut.WorkingDirectory = $PSScriptRoot
    $shortcut.Description = 'Start Agent Chat Bridge for this workspace.'
    $shortcut.WindowStyle = 7
    $shortcut.Save()
}
function Start-BridgeListener {
    if (Test-Path -LiteralPath $disabled) { Remove-Item -LiteralPath $disabled }
    if (-not (Read-BridgeStatus).running) {
        Start-Process -FilePath $winPS -ArgumentList $launchArgs -WindowStyle Hidden -WorkingDirectory $PSScriptRoot
    }
    for ($attempt=0; $attempt -lt 24; $attempt++) {
        $state = Read-BridgeStatus
        if ($state.running -and $state.monitor.pluginEnabled) { return }
        Start-Sleep -Milliseconds 500
    }
    throw 'Check engine/watcher.json and enable the optional bridge plugin if registered.'
}
function Stop-BridgeListener {
    Set-Content -LiteralPath $disabled -Value 'disabled' -Encoding ascii
    for ($attempt=0; $attempt -lt 24; $attempt++) {
        if (-not (Test-Path -LiteralPath (Join-Path $engine 'watcher.pid'))) { return }
        Start-Sleep -Milliseconds 500
    }
    if ((Read-BridgeStatus).running) { throw 'Listener is finishing a scan. Check status and retry after it exits.' }
}

function Invoke-BridgeCodex {
    $output = & $exe plugin @args
    if ($LASTEXITCODE -ne 0) { throw "Codex plugin command failed. $output" }
    $output
}
function Set-BridgePlugin([bool]$Enable) {
    if (-not $Enable -and -not $settings.registerPlugin) { return }
    if ((Read-BridgeStatus).running) { throw 'Stop the listener before changing plugin registration.' }
    $exe = $settings.exe
    if (-not $exe -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) {
        $exe = (Get-Command codex.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    }
    if (-not $exe) { throw 'Set the codex.exe path in engine/settings.json.' }
    $priorHome = $env:CODEX_HOME
    $env:CODEX_HOME = $settings.home
    try {
        if ($Enable) { [void][IO.Directory]::CreateDirectory($settings.home) }
        $listing = Invoke-BridgeCodex marketplace list --json | ConvertFrom-Json
        $existing = @($listing.marketplaces | Where-Object name -EQ 'bridge-local')
        if ($existing.Count -gt 0 -and ($existing.Count -ne 1 -or $existing[0].root -ne $market)) {
            throw 'The bridge-local marketplace belongs to another installation.'
        }
        if ($Enable) {
            $added = $false
            if (-not $existing.Count) {
                $addedMarket = Invoke-BridgeCodex marketplace add $market --json | ConvertFrom-Json
                if ($addedMarket.installedRoot -ne $market -or $addedMarket.marketplaceName -ne 'bridge-local') {
                    throw 'Unexpected marketplace returned by Codex.'
                }
                $added = -not $addedMarket.alreadyAdded
            }
            try {
                $installed = Invoke-BridgeCodex add $pluginId --json | ConvertFrom-Json
                if ($installed.pluginId -ne $pluginId -or $installed.version -ne $settings.version) {
                    throw 'Unexpected plugin version returned by Codex.'
                }
            } catch {
                if ($added) { Invoke-BridgeCodex marketplace remove bridge-local | Out-Null }
                throw
            }
        } elseif ($existing.Count) {
            Invoke-BridgeCodex remove $pluginId | Out-Null
            Invoke-BridgeCodex marketplace remove bridge-local | Out-Null
        }
        $settings.exe = $exe
        $settings.registerPlugin = $Enable
        $tmp = $settingsFile + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
        try {
            [IO.File]::WriteAllText($tmp, ($settings | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))
            [IO.File]::Replace($tmp, $settingsFile, [System.Management.Automation.Language.NullString]::Value)
        } finally { if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp } }
    } finally { $env:CODEX_HOME = $priorHome }
}

$priorEncoding = [Console]::OutputEncoding
try {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    switch ($Action) {
        'panel' {
            $panel = Join-Path $PSScriptRoot 'panel.ps1'
            $panelArgs = '-NoLogo -NoProfile -STA -WindowStyle Hidden -File "' + $panel + '"'
            Start-Process -FilePath $winPS -ArgumentList $panelArgs -WorkingDirectory $PSScriptRoot -WindowStyle Hidden
            return
        }
        'catalog' { Invoke-BridgeSync catalog $Source $Target; return }
        'select'  { Invoke-BridgeSync select $Source $Value $Target; return }
        'auto'    { Invoke-BridgeSync auto $Source $Value; return }
        'sync'    { Invoke-BridgeSync sync $Source; return }
        'verify'  { Invoke-BridgeSync verify; return }
        'pause'   { Invoke-BridgeSync pause | Out-Null }
        'resume'  { Start-BridgeListener; Invoke-BridgeSync resume | Out-Null }
        'start'   { Start-BridgeListener }
        'install' { Start-BridgeListener; Enable-BridgeStartup }
        'stop'    {
            Stop-BridgeListener
            # A one-session stop must not suppress the next requested login start.
            if (Get-BridgeShortcut) { Remove-Item -LiteralPath $disabled }
        }
        'register-plugin' { Set-BridgePlugin $true }
        { $_ -in 'stop-auto','uninstall' } {
            Stop-BridgeListener
            if (Get-BridgeShortcut) { Remove-Item -LiteralPath (Get-BridgeShortcutPath) }
            if ($Action -eq 'uninstall') { Set-BridgePlugin $false }
        }
    }
    $info = Read-BridgeStatus
    $startup = try { if (Get-BridgeShortcut) { 'startup' } else { 'none' } } catch { 'unknown' }
    $info | Add-Member -NotePropertyName autostart -NotePropertyValue $startup
    $info | Add-Member -NotePropertyName registerPlugin -NotePropertyValue $settings.registerPlugin
    $info | ConvertTo-Json -Depth 12 -Compress
} finally { [Console]::OutputEncoding = $priorEncoding }
