# Agent Chat Bridge

> ## 🌐 [👉 Switch to English README](README.en.md)


[English](README.en.md) · [新增 Agent](docs/adding-an-agent.md) · [隐私说明](docs/privacy.md) · [测试方法](docs/testing.md) · [MIT](LICENSE)

在 Windows 上把一段本机对话复制到另一个 AI 编程助手，保留原对话。可以把 Codex 的讨论交给 Gemini CLI 接着做，也可以把 Claude Code 的方案带回 DSH。五个内置 Agent 之间支持 **20 个手动复制方向**。

![使用虚构的阅读清单项目展示 DSH 到 Codex 的选择面板](docs/screenshots/panel.png)

*演示图使用虚构内容，展示开启自动抓取后的状态。新安装默认使用手动选择。*

## 快速开始

需要 Windows、Windows PowerShell 5.1、Node.js 24 或以上，以及支持硬链接的本地磁盘。无需安装 npm 依赖。涉及 Codex 的操作需要支持相应本机应用服务接口的 `codex.exe`。其他目标可独立使用。

1. 解压源码，在仓库根目录打开 PowerShell。把下方示例换成已有项目目录。
2. 运行安装脚本，再从安装目录启动面板。

```powershell
$project = 'C:\Projects\bookshelf'
.\install.ps1 -Workspace $project
$bridge = Join-Path $env:LOCALAPPDATA 'AgentChatBridge\manage.ps1'
& $bridge panel
```

3. 在左栏选择来源，在上方选择目标。搜索并勾选已完成的会话，确认目标后点击右下角按钮。切换来源、目标或项目范围会清空选择。
4. 在目标应用打开同一工作区。复制到非 Codex 目标后，点击「续聊方式」查看文件位置和打开方法。首次使用建议先复制一条非敏感示例，确认目标客户端能恢复上下文。

安装时加 `-WhatIf` 可预览。默认目录已存在时，使用 `-Destination` 指定**新的空闲路径**，并从该目录调用 `manage.ps1`。每个安装绑定一个工作区，请避免多个安装同时同步同一个项目。安装过程不会迁移会话、启动监听或注册登录启动。

### 在 Codex 中打开

安装时加 `-RegisterPlugin`，或在安装后执行 `& $bridge register-plugin`。这会将独立的 `agent-chat-bridge@bridge-local` 注册到本地 Codex 插件市场。刷新插件列表并确认启用后，可向 Codex 说「用 Agent Chat Bridge 打开本机对话互转面板」。面板是独立的 Windows 窗口，插件提供调用入口。直接运行 `& $bridge panel` 也可以打开。

### 复制后到哪里找

| 目标 | 保存方式 | 如何继续 |
| --- | --- | --- |
| Codex | 项目内按「来源 · 工作区名」分区 | 在项目中查看，也可用「核对 Codex」检查导入副本 |
| DSH | 当前项目会话目录中的新 v4 会话 | 刷新列表，按标题查找，必要时查看未分组会话 |
| Claude Code | 对应项目下新建 JSONL 会话 | 在工作区运行面板给出的 `claude --resume` 命令 |
| Gemini CLI | 对应项目 chats 目录下的新会话 | 使用面板给出的 `gemini --resume` 命令 |
| Pi | 对应工作区的新会话文件 | 使用面板给出的 `pi --session` 命令 |

默认只读取当前项目。以 Codex 为来源时，可以勾选「包含其他项目」，选中的副本会进入安装时指定的工作区。项目代码和附件不会随对话复制。

### 可选设置

| 参数 | 用途 |
| --- | --- |
| `-CodexExe`、`-NodeExe` | 指定可执行文件的完整路径 |
| `-CodexHome` | 指定本机 Codex 数据目录，默认优先使用 `CODEX_HOME` |
| `-DshBase` | 指定项目的 DSH 会话父目录，里面是各会话子目录。若自动定位失败请检查该目录 |
| `-Provider` | 设置写入 Codex 的提供商标识，默认 `openai`。使用自定义提供商时请填匹配的标识，不填 API 密钥 |
| `-CreateProject` | 首次写入 Codex 时找不到对应项目，允许创建。默认只匹配已有项目 |

## 自动抓取

自动抓取只写入 Codex。每个来源独立开关。首次开启会检查该工作区**已有及后续**符合条件的会话，并解除全局暂停。其他方向需要手动选择，以免循环复制。

```powershell
& $bridge start         # 启动监听，不设置登录启动
& $bridge panel         # 选来源、选 Codex，点击「自动抓取」或「手动选择」
& $bridge status        # 查看监听和各来源开关
```

| 命令 | 效果 |
| --- | --- |
| `& $bridge auto dsh on` 或 `off` | 通过命令行切换一个来源。可换成 `claude`、`gemini` 或 `pi` |
| `& $bridge pause` 或 `resume` | 暂停全部已启用来源，或恢复并检查更新 |
| `& $bridge install` | 启动监听，并为当前用户添加登录启动快捷方式 |
| `& $bridge stop` 或 `stop-auto` | 停止当前监听。`stop-auto` 还会移除登录启动 |
| `& $bridge uninstall` | 停止监听，移除本安装的登录启动和插件注册。保留安装目录、映射与所有会话 |

## 数据边界与故障排查

- 迁移用户和助手的可见文本，附件只保留占位说明。工具调用、隐藏推理、运行环境、模型权限和正在执行的任务不会迁移。多段回复可能合并。文本中的私人信息仍可能进入目标会话。详见[隐私说明](docs/privacy.md)。
- 相同内容再次复制会尝试复用。Codex 副本可追加新回合，若副本另有续写则保留并在需要时分叉。其他目标使用独立快照。不同客户端版本可能改变本地格式，请先备份重要数据。
- `PROJECT_UNAVAILABLE` 表示匹配不到工作区。可先在 Codex 中打开该目录并建立项目，或在安装时选择 `-CreateProject`。`DSH_BASE_UNAVAILABLE` 表示目标 DSH 会话目录不存在，请先在该工作区建立 DSH 会话或检查 `-DshBase`。
- 列表显示「等待中」时，请等当前生成或文件写入结束再刷新。若出现回读错误，先检查目标是否已有副本，避免重复操作。

## 开发与贡献

```powershell
node examples/roundtrip.mjs  # 只使用临时模拟数据
npm.cmd run check            # 发布文件、引擎、安装及 WPF 测试
```

通过 [agents.json](agents.json) 和 [示例适配器](adapters/sample-json.mjs) 新增 Agent。另见[架构](docs/architecture.md)、[贡献指南](CONTRIBUTING.md)、[安全反馈](SECURITY.md)和[更新记录](CHANGELOG.md)。本项目独立维护，与各客户端厂商无隶属关系。
