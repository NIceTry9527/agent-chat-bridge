# 数据流与边界

```text
panel.ps1 / manage.ps1 / optional Codex skill
                       |
                 engine/sync.mjs
                       |
        registry -> list -> read -> text turns
                                      |
                   +------------------+------------------+
                   |                                     |
             Codex project                       other destinations
        append or create a branch                 create a snapshot
                   |                                     |
                   +------- read back and compare -------+
```

1. `engine/registry.mjs` 检查注册表。手动选择任意两个不同的启用项，名称和能力由注册表提供。`codexall` 只是 Codex 跨工作区读取选项。
2. `sources.mjs` 检查工作区、文件稳定性和重复 ID。DSH 使用 Zstandard 帧，Claude Code 和 Pi 按父子关系选择分支，Gemini CLI 兼容 JSON 和 JSONL。Codex 由本机应用服务分页读取。外部模块按需加载。
3. `rollouts.mjs` 负责文本整理、常见凭据遮盖与可见消息摘要。接收方不依赖来源客户端的账户、工具权限或模型状态。
4. `codex.mjs` 在第一次写入时匹配工作区根目录。它以新会话登记副本，再通过应用服务核对项目、内容和分区。只有已映射副本与原先内容相符，才会在写入锁下追加。发现独立续写时会保留已有内容，必要时另建分支。归档和手动调整的分区会被尊重。
5. `transfer.mjs` 为其他目标生成新 ID，先记录待确认映射，再写入。回读通过后记录文件状态。相同来源与内容会先复核现有副本。目标已有续写时可产生新快照。读取失败时请先检查是否已有目标文件。
6. `watcher.mjs` 监听已启用的内置来源目录，文件变化后通常等待 12 秒再扫描，每 3 分钟补扫一次。自定义适配器通过补扫发现变化。自动导入仅写往 Codex，跳过已知导出副本。显式选择允许把副本带回 Codex。

同一安装的写入操作由 `busy.json` 协调。不同安装没有共享锁或去重映射。映射和状态只在安装后生成。详见[隐私说明](privacy.md)。
