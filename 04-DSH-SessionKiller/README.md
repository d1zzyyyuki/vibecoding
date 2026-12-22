# DSH 会话清理器（DSH-SessionKiller）

DeepSeek Harness 的对话清理工具：列出全部 session，选中后移入回收站，并清理侧栏索引；支持从回收站恢复。

## 为什么需要它

DSH 的“归档”只会隐藏对话，不删除磁盘上的会话文件和工作区登记。时间久了，`%USERPROFILE%\.dsh\sessions` 和 `sessions_projcache` 会一直累积。

DSH 桌面端没有外部优雅退出接口：窗口关闭事件会被 Electron 主进程拦截并隐藏到托盘，所以本工具在用户确认后会结束 DSH 进程，再修改数据。

## 一个对话由三部分组成

1. `%USERPROFILE%\.dsh\sessions\<工作区目录>\<sessionId>\session.v4.jsonl.zstd`
   会话本体。
2. `%USERPROFILE%\.dsh\storages\session_projcache\sessions\<sessionId>.json`
   侧栏标题/最近活动缓存。
3. `%USERPROFILE%\.dsh\storages\workspace.json`
   工作区里的 `sessionIds`、`archivedSessionIds`、`pinnedSessionIds`。

删除时必须三处一起处理，否则会留下空壳登记或孤立缓存。

## 安全设计

- 默认不是 dry-run：不设置 `DSH_DRYRUN=1` 就会实际移动数据并改写工作区索引；只有显式设置 `DSH_DRYRUN=1` 才只预览（不关 DSH、不改磁盘）
- 删除前把文件移动到 `%USERPROFILE%\.dsh\trash\<时间戳>\`，不是直接 `Remove-Item`
- 移动第一项之前，先把批次 `manifest.json`（含 sessionId、原相对路径、工作区、归档/置顶状态和每项初始进度）与 `workspace.json` 备份落盘
- 每移动一项（会话目录 / 缓存）立刻把进度写回 `manifest.json`；失败或中断后批次状态为「删除未完成」，可在 `r` 里选该批次继续（`c`）或回滚（`b`）
- 全部数据移动完成后才清理工作区索引；索引写回走 `.tmp` + 重新解析校验，写失败时清理临时文件并保留可继续/回滚的批次
- 恢复前核对回收站数据与原位置：遇到同名目标会整项跳过，不覆盖目标，也不改该对话的索引、归档和置顶；报告区分已恢复、仅索引条目、冲突、已恢复过、部分恢复，并统计实际的恢复数和移动项数
- 如果原工作区或索引文件暂时缺失，会话文件可以先恢复。缺失的侧栏登记保持待补写，恢复对应工作区后重新选择同一批次即可。
- 已恢复批次默认只读：重复选择同一批次只报告「已恢复过」、恢复 0 个，不移动数据、不重写索引或批次清单；用户之后在 DSH 里取消的置顶、改过的归档和工作区成员关系都会保留
- 部分恢复只重试未完成项：已恢复的对话保持用户之后的置顶/归档/工作区修改不动，只处理仍冲突或缺失的对话
- 恢复时先记录索引待补写（批次 `indexState=pending`，条目 `restoreIndexState=pending`），`workspace.json` 写成功后才标 `applied`；写失败后重试只补写缺失索引，不重新移动数据，也不因批次 `state=restored` 而跳过
- 空壳登记（只有索引条目、没有数据文件）仍可删除和恢复，恢复时只改索引并计为「仅索引条目」
- 路径操作限制在 profile root 内，拒绝 `..` 逃逸
- 结束 DSH 时只精确结束枚举到的 PID，不杀进程树
- 结束进程后再次检查 DSH 是否被自动拉起，以及 `workspace.json` 是否仍被占用

## 使用

下载 Release 里的 `DSH-SessionKiller.cmd`，双击运行即可，不需要管理员权限。

[下载 v1.0.0](https://github.com/d1zzyyyuki/vibecoding/releases/download/dsh-sessionkiller-v1.0.0/DSH-SessionKiller.cmd)

也可以用源码运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File src\DSH-SessionCleanup.ps1
```

交互：

```text
1 3 5     多选
1-3       范围
1,3,5     逗号
r         回收站（恢复 / 继续未完成删除 / 回滚）
0         刷新列表
q         退出
```

当前列表为空（例如刚删除全部对话）时不会直接退出：主菜单仍保留 `r` 入口，可以恢复批次或继续/回滚未完成的删除。

## 中断、继续与回滚

- 删除过程中任何一步失败（移动文件失败、`workspace.json` 写入失败等），工具会退出并保留回收站批次。批次清单在移动第一项前就已写好，并逐项记录进度。
- 重新运行本工具，输入 `r` → 选择带 `[删除未完成]` 的批次：
  - `c`：按清单和磁盘现状继续完成删除（已移走的项不会重复移动）；
  - `b`：回滚到删除前——把已移走的数据移回原位，并按批次里的 `workspace.json.bak` 恢复索引。
- 已完成的批次选 `r` 可恢复；再次选同一个已恢复批次只会报告「已恢复过」，不再移动数据或写索引。
- 已恢复批次默认只读：重复选 `r` 不会再置顶、归档或改工作区索引，也不会改写批次清单；用户之后在 DSH 里做的设置修改保持不动。
- 部分恢复的批次再次选 `r` 只重试未完成（冲突/缺失）的对话；此前已恢复的对话同样保留用户后来的置顶、归档和工作区修改。
- 恢复时 `workspace.json` 写失败会显示「恢复中断」并保留待补写状态；再次选 `r` 只补写缺失索引（报告恢复 N 个、移动 0 项）。如果批次被标成 `已恢复` 但索引仍待补写，回收站里会显示「已恢复（索引待补写）」，重试同样会补写而不是跳过。
- 恢复遇到同名目标（原位置已有文件/目录）时，该对话的数据留在回收站，索引、归档、置顶保持原样；处理掉同名目标后可重新选 `r` → 该批次继续恢复。
- 回收站列表会标出批次状态：`可恢复`、`删除未完成`、`恢复中断`、`部分恢复`、`已恢复`、`已恢复（索引待补写）`、`已回滚`。

## 环境变量

| 变量 | 作用 |
|---|---|
| `DSH_PROFILE_ROOT` | 覆盖 DSH 数据目录，默认 `%USERPROFILE%\.dsh` |
| `DSH_SKIP_APP_CHECK=1` | 跳过 DSH 运行检查，自动化测试用 |
| `DSH_NO_PAUSE=1` | 结束后不等待回车 |
| `DSH_DRYRUN=1` | 只预览删除，不关 DSH、不改磁盘（可选；默认关闭，即真实删除） |
| `DSH_APP_CLOSE_DRYRUN=1` | 只打印将结束的 PID，不实际结束 |

`DSH_DRYRUN` 不是默认开启的：不设置它就会实际移动会话数据并改写 `workspace.json`。先预览请显式设置 `DSH_DRYRUN=1`。

## 构建

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\build-cmd.ps1
```

产物：`dist\DSH-SessionKiller.cmd`。它由批处理头 + PowerShell 载荷组成，批处理只负责把载荷解到 `%TEMP%` 后执行，中文不受 CMD 代码页影响。

## 测试

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tests\run-tests.ps1
```

测试只在 `tests\profile`、`tests\tmp` 下的假 DSH 档案（由 `tests\make-fixture.ps1` 生成）里操作，覆盖列表、dry-run、删除、恢复、空壳登记、越界输入和单文件 CMD 启动，并注入故障验证：第二次移动失败、索引写入失败、继续删除、回滚、已有同名目标、部分恢复、重复恢复和旧版 manifest 兼容。还覆盖只剩一条 / 全选 7 条清空后的空列表回收站入口（恢复、继续、回滚）、已恢复批次只读并保留用户取消置顶/改归档/移出工作区、部分恢复只重试未完成项、恢复时索引写失败后的补写（含批次已标 `restored` 但 `indexState=pending`），以及上一版恢复中断/部分恢复清单（无 `restoreIndexState`）的兼容。另测索引文件或工作区暂时不可用时的恢复和重试。共 197 项断言。测试不接触真实档案或 `%USERPROFILE%\.dsh`。

## 限制

- 仅支持 Windows PowerShell 5.1 / Windows 10/11
- 需要先让 DSH 退出才能改数据；工具会在确认后结束进程
- 删除是移动到本地回收站，不是安全擦除；要彻底清理需自行删除 `trash`
- 回滚会按批次里的 `workspace.json.bak` 原样恢复索引；删除失败后如果又手动改过索引，请先确认再回滚
- DSH 的存储格式变化可能导致列表/索引逻辑失效，升级 DSH 后先小范围验证

## 许可证

MIT，见 [LICENSE](LICENSE)。
