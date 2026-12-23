# 添加一个 Agent

核心把每种来源转换为统一的文本回合，再调用目标写入器。要支持第六个 Agent，只需新增一个模块和一项注册信息。面板和命令行都会读取同一个 [agents.json](../agents.json)。

## 先跑自带示例

```powershell
node tests/test-extension.mjs
```

测试会在临时副本中启用 [Sample JSON](../adapters/sample-json.mjs)，向五个内置目标各复制一次，再分别复制回来。测试结束后临时文件会清除，源仓库中的示例保持关闭。

若要在自己的面板里试用，编辑**安装目录**的 `agents.json`，将 `sample-json` 项的 `enabled` 改为 `true`，重新打开面板。选一个纯演示会话复制到 Sample JSON，再切换来源查看它。这个适配器会将会话保存为当前用户目录下 `.agent-chat-bridge-sample/<工作区摘要>` 中的明文 JSON。关闭适配器不会删除文件。

## 编写适配器

复制 `adapters/sample-json.mjs` 为 `adapters/my-agent.mjs`，换成目标客户端的目录约定和读写逻辑。在 `agents` 数组中增加一项。

```json
{ "id": "my-agent", "label": "My Agent", "module": "my-agent.mjs", "auto": false, "enabled": true }
```

- `id` 以小写字母开头，可含小写字母、数字和连字符，总长 2 至 32。禁止重复，保留 `codexall`、`constructor` 和 `prototype`。模块文件名必须等于 ID 加 `.mjs`，位于 `adapters` 的第一层。
- `label` 是面板显示名。`enabled` 缺省为真。至少启用 Codex 和一个其他 Agent。
- `auto` 代表是否允许自动导入到 Codex。建议从 `false` 开始。设置为 `true` 后仍要手动启用该来源。自定义适配器使用周期扫描，请确认它能识别尚未结束的会话。
- 只启用审阅过的代码。适配器使用当前用户权限运行，可调用 Node.js 的文件和网络接口。先停止监听，修改后重启面板和需要的监听器。

## 模块接口 v1

导出常量 `version = 1` 和三个函数，函数可同步或异步。

| 函数 | 输入与返回值 |
| --- | --- |
| `list({cwd, home})` | 返回当前工作区记录数组。每条记录含 `{id, file, cwd, createdAt}`。`file` 是普通文件的绝对路径，ID 是稳定的非空字符串，时间为 Unix 毫秒 |
| `read(entry, {cwd, home})` | 再次检查 ID、文件、项目与完成状态。返回下方结构。空会话返回 `null`，未完成时抛出 `Error('in-progress')` |
| `write(conversation, {id, now, cwd, home, base})` | 采用引擎提供的**新 ID** 写到目标的工作区目录，返回 `{file}`。`home` 是用户目录，`base` 是 DSH 专用路径。写完必须能通过 `list` 和 `read` 找到并读回该 ID |

```js
const conversation = {
  id: 'demo-thread',
  created: 1750000000000,
  title: '阅读清单',
  turns: [
    {text: '推荐一个书架名称', time: 1750000000000, last: 1750000001000, answer: ['午后短篇']}
  ]
}
```

引擎会按顺序比较用户文本和合并后的助手文本，忽略时间、显示名称及其他元数据。适配器需过滤非对话内容，拒绝链接、路径越界和不同项目的数据，避免覆盖现有文件。先写入同目录临时文件，再以排他方式发布。写入器不应启动模型或执行会话中包含的命令。

## 验证贡献

1. 复制 [扩展测试](../tests/test-extension.mjs) 的场景，换成新格式的虚构样例，检查正反向读取、重复导入、未完成状态以及原文件不变。按需调整内置测试的预期数量。
2. 运行 `node engine/registry.mjs` 和 `npm.cmd run test:ui`。六个启用项应产生 30 个有向组合。
3. 在 [发布检查](../scripts/check-release.mjs) 中登记新增测试或默认关闭的适配器文件。在新安装目录验证后再提交。
