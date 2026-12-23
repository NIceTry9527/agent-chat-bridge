# 验证方法

在 Windows 的源码根目录运行。需要 Node.js 24 或更高版本和 Windows PowerShell 5.1，无需 `npm install`。模拟测试不需要登录或安装任何 Agent。

```powershell
npm.cmd run check
```

| 命令 | 检查范围 |
| --- | --- |
| `npm.cmd run check:privacy` | 核对发布文件清单、常见敏感模式、PNG 元数据和本地文档链接 |
| `npm.cmd test` | 测试本地文件编解码、20 条内置路线、10 条示例扩展路线、重复导入、分叉、监听和暂停 |
| `npm.cmd run test:install` | 临时安装、空目录、默认开关、拒绝覆盖、独立监听启停 |
| `npm.cmd run test:ui` | 用虚构数据测试 WPF 控件、切换项目范围和注册项变化 |
| `node examples/roundtrip.mjs` | 用临时目录演示 Pi → Gemini CLI → Pi |

默认测试以进程间通信模拟 Codex 应用服务，实际写出各目标文件并用项目内的读取器回读。通过表示文本往返匹配。各客户端升级后，仍需独立确认原生客户端能列出、恢复和继续相应会话。监听测试依赖文件系统事件，请在本地磁盘运行。

## 可选的 Codex 客户端检查

若已安装兼容的 Codex，可在独立临时用户目录中调用指定的真实可执行文件。测试会向空的临时 Codex 目录导入虚构 DSH 会话，检查分区、回读与四种导出路径。不会发起模型推理。

```powershell
node tests/codex-smoke.mjs (Get-Command codex.exe).Source
```

## 生成公开演示图

```powershell
powershell.exe -NoProfile -STA -File .\panel.ps1 -DemoPath .\docs\screenshots\panel.png
```

演示模式使用固定的虚构工作区、标题和时间。请勿用真实桌面截图代替。
