# 项目地图

更新：2026-12-15

| 项目 | 状态 | 最新版本 / 标签 | 入口 |
|---|---|---|---|
| 01 压缩包密码找回（ArchivePasswordFinder） | 可用，测试通过 | `v1.0.1` | `01-ArchivePasswordFinder/README.md` |
| 02 磁盘管理器（DiskManager） | 半成品，安全门保持默认拒绝 | `diskmanager-v1.0.0`（预发布） | `02-DiskManager/README.md` |
| 03 反立即捡钱插件（HLTV-AdBlocker） | 可用，Edge MV3 | `hltv-adblocker-v1.2.1` | `03-HLTV-AdBlocker/README.md` |
| 04 DSH 会话清理器（DSH-SessionKiller） | 可用；删除/恢复、中断续跑/回滚、空列表回收站入口、只读重复恢复与索引待补写重试有假档案测试（197 项断言）；默认非 dry-run，需显式 `DSH_DRYRUN=1` 才只预览 | `dsh-sessionkiller-v1.0.0` | `04-DSH-SessionKiller/README.md` |
| 05 Poless Verge Bridge（PolessVergeBridge） | 源码与离线测试通过；依赖 PolessVPN 官方客户端与 Clash Verge Rev | 未发版 | `05-PolessVergeBridge/README.md` |

## 关键约束

- 01：不要把旧截图当作新 UI 证据；真实盘/真实密码包操作要保留日志。
- 02：真实磁盘写入默认拒绝，必须显式授权并先做 VHD/备份验证。
- 03：评论正文选择器是 `.forum-middle`，登录提示是 `.thread-message-text`；不要把登录提示当评论。
- 04：默认会实际移动数据并改写工作区索引，只有显式设置 `DSH_DRYRUN=1` 才只预览；删除是移动到 `.dsh\trash`，不是安全擦除；删除中断后可在回收站批次里继续或回滚；列表清空后仍可进入回收站，已恢复批次默认只读，索引待补写时重试会补写缺失索引。
- 05：20 个地区共用一条 PolessVPN 会话，不是独立订阅；仓库只有源码、离线测试和编译检查，`examples/blocked.example.yaml` 会拒绝全部流量；真实配置、日志和账号不要提交；代码采用 MIT。

## 重要文档

- `docs/DEVLOG.md`：真实问题、取舍和修复记录。
- `docs/TOOLCHAIN.md`：版本、路径、测试/构建命令、会话日志解码。
- `docs/AI-USAGE.md`：哪些部分由 AI 参与、如何验证。
- 各项目 `README.md` / `CHANGELOG.md`：使用方式与版本变化。

## 当前待办

1. 01：继续收窄 `except Exception`，优先看 `docs/EXCEPTION-AUDIT.md`。
2. 02：真实磁盘验收清单和恢复日志，未完成前不要发布生产版。
3. 03：真实 HLTV 页面选择器回归、MyMemory 额度/隐私边界。
4. 04：在真实 DSH 数据上先 dry-run（显式设置 `DSH_DRYRUN=1`），再验证删除/恢复；不要拿当前会话做实验。
5. 05：首发安排待定；真实地区连通性只有交接方的历史验证（JP/SG），其余 18 个地区需在使用者环境另行验证。
