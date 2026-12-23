# 贡献指南

欢迎提交格式兼容修复、界面改进和新适配器。请保持首次安装默认手动，复制之前确认范围，避免修改原始会话。

1. 从干净的源码分支开始。新增 Agent 时请先阅读[适配器指南](docs/adding-an-agent.md)。
2. 使用虚构内容复现问题，测试运行在临时目录。不得加入真实对话、账号、配置、个人路径、访问凭据或运行日志。
3. 保持 PowerShell 5.1 兼容。包含非 ASCII 字符的 PowerShell 脚本使用 UTF-8 BOM。新增发布文件时更新 [检查清单](scripts/check-release.mjs)。
4. 在 Windows 上执行 `npm.cmd run check`，检查 `git diff --cached` 和提交作者信息。请分别说明测试采用模拟服务还是实际客户端。
5. 在拉取请求中写明问题、变更、验证方法和已知限制。提交代码即表示同意按 [MIT](LICENSE) 许可贡献。

## 打包

先检查 Git 历史和即将归档的提交。下列命令只归档已提交文件。版本号变化时请同步修改文件名、插件清单和界面相关版本。

```powershell
node scripts/check-release.mjs --committed
if ($LASTEXITCODE -ne 0) { throw 'Release checks failed' }
git archive --format=zip --prefix=agent-chat-bridge/ --output=../agent-chat-bridge-3.1.0.zip HEAD
```

在独立目录解压后重跑[完整检查](docs/testing.md)。请勿打包本地安装目录。
