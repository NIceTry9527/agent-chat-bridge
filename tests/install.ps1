#requires -Version 5.1
# Exercise the distribution without registering any plugins or login hooks.
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$install = Join-Path $repo 'install.ps1'
$temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([char]92)
$root = Join-Path $temp ('bridge-test-' + [Guid]::NewGuid().ToString('N'))
$old = @{}
function Assert-BridgeTest([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
[void][IO.Directory]::CreateDirectory($root)
try {
    foreach ($name in 'USERPROFILE','HOME','CODEX_HOME','APPDATA','LOCALAPPDATA','TEMP','TMP') {
        $old[$name] = [Environment]::GetEnvironmentVariable($name)
        $location = Join-Path $root $name
        [void][IO.Directory]::CreateDirectory($location)
        [Environment]::SetEnvironmentVariable($name,$location)
    }
    $old['PSModuleAnalysisCachePath'] = $env:PSModuleAnalysisCachePath
    $env:PSModuleAnalysisCachePath = Join-Path $root 'ModuleAnalysisCache'
    $workspace = Join-Path $root 'demo 示例'
    $dest = Join-Path $root 'bridge 安装'
    $dsh = Join-Path $root 'missing-sessions'
    [void][IO.Directory]::CreateDirectory($workspace)
    $params = @{Workspace=$workspace; NodeExe=$node; Destination=$dest; DshBase=$dsh; CodexHome=$env:CODEX_HOME}
    & $install @params -WhatIf 6>$null
    Assert-BridgeTest (-not (Test-Path -LiteralPath $dest)) 'WhatIf created files'
    $result = & $install @params
    $manager = Join-Path $dest 'manage.ps1'
    $status = & $manager status | ConvertFrom-Json
    Assert-BridgeTest ($result.directory -eq $dest -and $status.version -eq $result.version) 'Bad installation'
    Assert-BridgeTest (-not $status.running -and -not $status.registerPlugin -and $status.autostart -eq 'none' -and $status.automatic.Count -eq 0) 'Default state'
    $state = Get-Content -LiteralPath (Join-Path $dest 'engine/state.json') -Encoding UTF8 -Raw | ConvertFrom-Json
    Assert-BridgeTest ($null -eq $state.project -and @($state.rows.PSObject.Properties).Count -eq 0) 'Unexpected mappings'
    foreach ($source in 'dsh','gemini','pi') {
        $list = & $manager catalog $source -Target claude | ConvertFrom-Json
        Assert-BridgeTest ($list.items.Count -eq 0 -and $list.issues.Count -eq 0) 'Empty source should list cleanly'
    }
    Assert-BridgeTest (-not (Test-Path -LiteralPath $dsh)) 'Created an unused DSH folder'
    Assert-BridgeTest (-not (Get-ChildItem -Force -LiteralPath $env:CODEX_HOME)) 'Modified Codex home'
    $refused = $false
    try { & $install @params | Out-Null } catch { $refused = $_.Exception.Message -like '*already exists*' }
    Assert-BridgeTest $refused 'Destination overwrite was allowed'
    & $manager start | Out-Null
    try {
        $status = & $manager status | ConvertFrom-Json
        Assert-BridgeTest ($status.running -and $status.monitor.pluginEnabled -and $status.monitor.scans -eq 0) 'Standalone listener'
    } finally { & $manager stop | Out-Null }
    Assert-BridgeTest (-not (Test-Path -LiteralPath (Join-Path $dest 'engine/watcher.pid'))) 'Listener did not exit'
    Write-Output 'PASS isolated installation, no overwrite, manual defaults, empty catalogs, standalone start and stop'
} finally {
    foreach ($name in $old.Keys) { [Environment]::SetEnvironmentVariable($name,$old[$name]) }
    $resolved = (Resolve-Path -LiteralPath $root).ProviderPath
    if ($resolved -ne $root -or [IO.Path]::GetDirectoryName($resolved) -ne $temp -or [IO.Path]::GetFileName($resolved) -notmatch '^bridge-test-[0-9a-f]{32}$') {
        throw 'Unexpected test directory'
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
