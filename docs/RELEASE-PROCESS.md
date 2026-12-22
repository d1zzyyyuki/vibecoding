# 发布流程

2026-12-10 起采用正常开发流程，不再把历史压成“一版本一提交”。

## 日常开发

1. 正常小提交进 `main`：`feat:` / `fix:` / `docs:` / `test:` / `chore:`。
2. 大功能走分支；分支提交很碎时用 squash merge，复杂改动保留有意义的多个提交。
3. 流程要求是每次 push / PR 都必须跑 `.github/workflows/ci.yml`，五个 job 全绿；但工作流不会在所有 push 上自动触发，实际触发条件见下一节。

## CI 触发条件

以 `.github/workflows/ci.yml` 的 `on:` 为准，当前只有三种触发方式：

| 触发 | 实际条件 |
|---|---|
| `push` | 仅 `main` 分支。向功能分支 push 或推送 tag 都不会自动触发 CI。 |
| `pull_request` | 以任意分支为 base 的 PR 在 opened / synchronize / reopened 时触发；使用 base 分支上的工作流文件。 |
| `workflow_dispatch` | 在 Actions 页面手动启动；工作流文件需已在默认分支上，运行时可选择 ref。 |

因此，“每次 push / PR 必须跑 CI”是开发流程要求，不是自动保证：功能分支 push 后需要开 PR 或手动 `workflow_dispatch` 才会运行 CI。直接向 `main` push 会运行，PR 也会运行。合并或发布前，必须核对**待发布提交对应的 head** 的最近一次 CI 五个 job 全绿；旧提交（旧 head）的绿色运行不能当作新改动的结果。

### 全绿、跳过与已验证

- 01 的 `Download hashcat runtime (optional)` 与 `Install MinGW for mock CUDA driver (optional)` 是 `continue-on-error: true` 的可选步骤。缺少 hashcat 运行包，或 hashcat 检测不到 GPU 时，`tests/test_hashcat.py` 会打印跳过并返回 0；缺 gcc 时 `tests/test_cuda.py` 的模拟驱动用例会跳过。跳过的用例不计为通过，不能写进发布说明当作已验证。
- 其他项目如因环境缺失跳过用例，同样以测试输出为准，不计入已验证范围；各项目 README / VALIDATION 中写明的本机历史验证也与 CI 的覆盖范围不同。
- CI 全绿只说明本次实际执行的步骤和用例通过；真实账号、真实浏览器、真实磁盘、真实网络等场景未在 CI 中执行。

## 发布

1. 更新项目 `CHANGELOG.md` 和 `README.md` 的版本/下载链接。
2. 更新项目版本号（例如 03 的 `manifest.json`）。
3. 构建并验证发布产物。
4. 写 GitHub Release，附件上传构建产物。
5. 打 annotated tag：
   - 01：`v1.x.y`
   - 02：`diskmanager-v1.x.y`
   - 03：`hltv-adblocker-v1.x.y`
   - 04：`dsh-sessionkiller-v1.x.y`
   - 05：`poless-verge-bridge-v1.x.y`（首次发版时确认）
6. 已发布的 tag 不再移动；不为了数量对齐删除 Release 或重写历史。

## 当前发布约定

- 代码和素材版权边界见 `THIRD-PARTY-NOTICES.md`。
- 03 的扩展 ID 由 manifest `key` 固定，不把私钥放进仓库。
- 04 的发布物固定为单个 `DSH-SessionKiller.cmd`；源码通过构建脚本生成。
- 05 已采用 MIT，见 `05-PolessVergeBridge/LICENSE`；版本号和发布物尚未确认，当前只提交源码、文档、离线测试、构建脚本和拒绝全部流量的示例，不提供成品安装包。
