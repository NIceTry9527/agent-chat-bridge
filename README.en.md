# Agent Chat Bridge

> ## 🌐 [👉 点击切换到中文版 README](README.md)


[中文](README.md) · [Adapter guide](docs/adding-an-agent.md) · [Privacy](docs/privacy.md) · [MIT](LICENSE)

Copy selected local conversations between Codex, DSH, Claude Code, Gemini CLI and Pi on Windows. All 20 directed pairs support manual transfer. The Chinese desktop panel supports title search, multi-select and destination selection.

![Chinese desktop panel with a fictional reading-list project](docs/screenshots/panel.png)

## Quick start

Use Windows PowerShell 5.1, Node.js 24 or later and a local filesystem with hard links. No npm dependencies are required. From an extracted release, replace the sample path with an existing project.

```powershell
.\install.ps1 -Workspace 'C:\Projects\bookshelf'
$bridge = Join-Path $env:LOCALAPPDATA 'AgentChatBridge\manage.ps1'
& $bridge panel
```

Choose a source on the left and a different target at the top. Select a completed conversation and use the bottom-right button. Open the same project in the receiving client. For targets other than Codex, the top-right results button shows the session file and resume instructions. Codex receives a project section for each source. Cross-project browsing requires an explicit opt-in when Codex is the source.

The installer refuses to overwrite an existing directory. Use `-Destination` for a fresh location, `-WhatIf` for a preview, `-NodeExe` or `-CodexExe` for custom executables, `-CodexHome` for a separate profile and `-DshBase` for the directory containing one project's DSH session folders. Codex routes need a compatible local app server. Use `-Provider` for the provider ID and `-CreateProject` to allow project creation when writing to Codex. The default matches an existing project. An optional `-RegisterPlugin` adds a Codex skill that can open the separate Windows panel.

## Automatic imports

New installations are manual. Run `& $bridge start` and select Codex as the target to enable automatic imports per source. Turning a source on also checks existing eligible conversations and clears a global pause. `& $bridge pause` suspends automatic imports. Use `& $bridge resume` to restart them, `& $bridge install` to opt into login startup and `& $bridge stop-auto` to stop it and remove the shortcut. `& $bridge uninstall` removes integrations while preserving local data and installation files.

## Limits

The bridge copies visible text. Attachments are represented by placeholders. Tools, hidden reasoning, live jobs, software settings and project files stay behind. Codex copies may receive incremental updates. Other targets receive independent snapshots. Back up important histories and try a harmless sample first. Client formats can change. Pattern-based credential masking cannot remove all personal information. Continuing in a client may send history to that client's provider. Only install trusted code.

Run `node examples/roundtrip.mjs` for a disposable demonstration or `npm.cmd run check` for the Windows checks. See [testing](docs/testing.md) and [contributing](CONTRIBUTING.md). This independently maintained project is unaffiliated with the client vendors.
