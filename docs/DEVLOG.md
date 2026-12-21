# 开发日志

这是一个个人作品集仓库，记录的是实际做过、实际验证过的取舍，而不是补写的完美过程。

## 2026-12-22 · 交接查收与环境复核

- 查收 `D:\Deepseek\vibecoding` 的 handoff1 / handoff2；两份 `SHA256SUMS` 校验 315/315、155/155 通过，`handoff1.zip` 的 SHA256 与归档索引一致。工作仓库为 `main@6eda66d`，与 `origin/main` 一致，工作树干净。
- 复核工具链：Windows 11 build 26300、PowerShell 5.1.26100.10248、Git 2.56.1、Node 24.21.0、Python 3.12.14（`D:\dsh\work\arc-venv`）、.NET SDK 8.0.428、.NET Framework csc 14.8、Edge 159.0.4402.72。
- 01–05 共 156 项本地检查通过（47 + 38 + 18 + 46 + 7）；02 的 `tools\build.ps1` 完整构建通过且两次同哈希，`--selftest` 7/7；05 五个组件编译通过。本机无 NVIDIA 显卡，CUDA 只用 mock 驱动与 PTX 资源验证。
- 修复：`%TEMP%` 中 4 个 12-20/21 遗留的 `dsh-cleanup-*.ps1` 让 04 的「CMD 启动器未留下临时脚本」失败；清掉后 46 项全过（与 12-15 同类问题）。把归档里的 01 exe、03 CRX 复制回被忽略的本地产物目录。
- 归档：286 个跟踪文件与 `6eda66d` 一致；补回 `99-Handoff/handoff_vibecoding_20261210-1924.zip`，新增 `99-Handoff/ENVIRONMENT-CHECK-20261222.md` 并更新索引。索引里提到的 12-15 / 12-19 两份检查记录不在本机，要点保留在 DEVLOG。
- 待处理：PR `#2`（`fix/poless-verge-proxy-recovery` @ `96d27f2`）仍为 open，CI 五 job 成功、mergeable；未合并，main 与 tag / Release 未动。

## 2026-12-19 · 环境复核

- 复核交接包 SHA256SUMS（315/315、155/155）与本地工具链；01–05 共 156 项本地检查通过（47 + 38 + 18 + 46 + 7）。
- 复核 main `f719b93` 与 origin/main 一致，CI run `50261496425` 五个 job 成功；10 个 tag / 10 个 Release 未动。
- 修正 `docs/TOOLCHAIN.md` 中已失效的旧会话日志路径；清理 `D:\Github\02-DiskManager` 下的 47 个 `bin/obj` 缓存文件并刷新归档索引。

## 2026-12-15 · 接入 05 Poless Verge Bridge

- 从 Codex 交接包接入 Poless Verge Bridge 为 `05-PolessVergeBridge`；26 个文件逐个核对 SHA256 与原始换行，未改动源码。
- 离线测试 `node --test tests/regions.test.cjs` 7 项通过；`tools/Build.ps1` 5 个组件编译检查通过。
- 更新根 README、项目地图、工具链、AI 使用说明和 CI；作者确认后补充 `05-PolessVergeBridge/LICENSE`（MIT）并在该目录 `.gitignore` 放行；暂未打 tag 或发 Release。

## 2026-12-15 · 环境恢复与 fixture 去代理

- `D:\dsh` 丢失后从远端重新克隆仓库，HEAD 与 `23e7b5b` 一致；重装 01 的 Python 3.12 venv（PySide6 6.12.0 等）和 02 的 .NET SDK 8.0.428，恢复 hashcat 运行包并核对 SHA256。
- 03 的 Edge fixture 在本机系统代理下被劫持成 502；测试启动 Edge 时加 `--no-proxy-server`，18 项全过。
- 清理 `%TEMP%` 里遗留的 `dsh-cleanup-*.ps1` 后，04 的 46 项测试全过；02 的 38 项测试与完整构建通过。

## 2026-12-10 · 交接归档

- 补齐 `docs/TOOLCHAIN.md`、`docs/PROJECT-MAP.md`、`docs/RELEASE-PROCESS.md`，让下一个 AI 能直接知道四个项目怎么跑、怎么发版。
- 生成会话交接包和 `D:\Github` 归档；交接包只读复制，不改原件。
- 记录 DSH 会话日志的多帧 zstd 解码方法，避免后续 AI 整文件解压只得到第一帧。

## 2026-11-28 · 04 v1.0.0

- 把桌面单文件脚本整理成独立项目：源码、构建、测试和 Release 分离。
- 移除硬编码的 DSH 安装路径，改成从进程映像或常见安装位置查找。
- 增加 dry-run、路径越界检查、毫秒级回收站批次和恢复冲突保护。
- 用假档案覆盖列表、删除、恢复、空壳登记、dry-run 和单文件 CMD 启动；不碰真实 DSH 数据。

## 2026-11-28 · v1.2.1 工程化

- 增加 GitHub Actions，覆盖 01 的 Python 测试、02 的 .NET 8 测试、03 的 Edge 无头 fixture 测试。
- 根目录补 MIT LICENSE，并保留各项目目录内的许可证。
- 03 把版本脚本、翻译词表和评论选择器加入可重复的 fixture 测试。
- 02 修正改名残留文案，把 PE/ADK 构建阻塞移入 `docs/TODO.md`。
- 01 锁定依赖版本，并新增 `docs/EXCEPTION-AUDIT.md` 记录异常处理审计结论。

## 2026-11-27 · 03 v1.0.0 → v1.2.0

- 从“广告全部隐藏”转向“广告清理 + 翻译/别称 + 赔率区保护”。
- 发现 `.thread-message-text` 是登录提示而不是评论正文，评论区实际在 `.forum-middle`；修正后评论翻译才真正生效。
- Wildcard 反复被翻译：根因是旧 localStorage 缓存一直复用错误结果，升级为 `hltv_zh_cache_v2` 后解决。
- `nice try` / `NT` 按 CS 语境处理为“尽力了”；补 `olofmeister（奥拉夫）`。
- 处理 `dispatch ... to make Stage 2` / `outlast ... to progress to Stage 2` 这类新闻标题，统一为“战胜……，晋级 Stage 2”。
- 广告清理和翻译脚本曾互相误伤：翻译生成的“领取/首充”会被广告文本规则当成广告并连带隐藏评论容器。v1.2.0 通过跳过翻译节点、限定清理范围解决。
- 性能从“DOM 一变就全文档扫”改为增量 MutationObserver、选择器合并和正则预编译。
- Edge 本地 CRX 的 proof 限制仍然存在；安装说明改为“开发者模式 + CRX 为主，CMD 可选，加载解压兜底”。

## 2026-11-27 · 02 v1.0.0

- WPF `.NET Framework 4.8` 单文件版，38 项检查。
- VHD 上完成收缩、右移、GPT 更新、扩 C 的 journal/resume 测试；真实盘执行保持拒绝，必须显式 `--allow-real`。
- PE 构建脚本已写好，但 ADK 安装被 Windows Installer 1618 阻塞，移入 TODO，不把未完成能力写成已完成。

## 2026-11-26 · 01 v1.0.0 / v1.0.1

- 初始 C ZipCrypto CPU 引擎，后续接 Python UI、CUDA/OpenCL 和 hashcat。
- 实测定位并修复：hashcat `$HEX` 输出被当普通密码、尾部空格被 `strip()` 掉、单文件 ZIP 被错误限制到 8 位、关窗不清理 7z/hashcat 子进程、ZIP 只复核第一个条目。
- 单文件 ZIP 的 GPU 路径因只有一个校验字节而误报概率高，设计上主动退回 CPU；这是取舍，不是遗漏。
- 用 mock `nvcuda.dll` 在没有 NVIDIA 显卡的机器上覆盖 CUDA 绑定、显存搬运和扫描链路。

## 已知不完美

- 01 的 `core.py` / `ui.py` 仍然偏大，异常捕获还需继续收窄。
- 02 的真实磁盘写入仍未授权，PE 镜像未完成。
- 03 的翻译依赖 MyMemory，有额度和隐私外发边界；真实 HLTV DOM 变更会影响选择器。
