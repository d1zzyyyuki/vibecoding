# 发布流程

2026-12-10 起采用正常开发流程，不再把历史压成“一版本一提交”。

## 日常开发

1. 正常小提交进 `main`：`feat:` / `fix:` / `docs:` / `test:` / `chore:`。
2. 大功能走分支；分支提交很碎时用 squash merge，复杂改动保留有意义的多个提交。
3. 每次 push / PR 必须跑 `.github/workflows/ci.yml`，五个 job 全绿。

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
