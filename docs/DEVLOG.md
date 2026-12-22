# 开发日志

这是一个个人作品集仓库，记录的是实际做过、实际验证过的取舍，而不是补写的完美过程。

## 2026-12-22 · 合并前补充复核

- 04 恢复数据时，如果原工作区或索引文件暂不可用，保留待补写状态。工作区恢复后可重试登记。两种情况各增加两项断言，假档案测试共 197 项。
- 05 续验结果返回时再次核对有效期。发现出口已切到其他地区时立即撤销旧连接。新增两项回环用例，Node 测试共 55 项，Windows 断言仍为 150 项。
- 本次在独立副本验证。没有操作真实会话、磁盘分区、VPN 或用户代理设置。

## 2026-12-22 · 第三轮复核修复（本地分支，未推送）

- 依据第三轮独立复核，在本地整合树 `2d78127` 上复现：04 清空列表后无法进入回收站、重复恢复重新置顶；05 手选地区约 60 秒到期就切断长连接、Edge NetLog 成对事件误计、交接在稳定等待后未复查截止时间/写代理未回读、同名同长度日志被替换检测不到、Follow 参数前先读配置；03 关闭在线翻译仍继续分段/重试并写缓存；02 `null` / 纯空白 / 重复键报告仍通过自检。
- 修复后（各自独立分支、本地提交）：05 严格审计 50 文件、53 项 Node、150 项 Windows 断言、5 个检查版均 64；04 假档案 193 项断言；03 完整 79 项（含隔离 Edge 26 项）、翻译单元 41 项；02 verify 自检 42 项、.NET 单测 38 项、三个工程离线编译通过。新增回归先对旧源码确认失败，修复后全过。
- 各项目细节见 03 / 04 / 05 的 README、CHANGELOG 与 05 的 `docs/VALIDATION.md`。以上均为本地/模拟结果；未推送，GitHub Actions 未运行，旧 CI 结果不能代表本轮提交；未做真实登录、断网、真实地区切换、真实 DSH 会话、真实磁盘或真实 MyMemory 验证。

## 2026-12-22 · 04 删除中断与恢复安全修复（复核第二轮）

- 复核复现：假档案模拟第二次移动失败时首项已移动，但批次清单和工作区索引备份都没有写入；恢复遇到同名目标时跳过两个数据项，却仍改索引/归档/置顶，并显示「恢复 1 个对话、移动 0 项」。
- 修复：移动第一项前先落盘 `manifest.json` 与 `workspace.json` 备份，逐项写回进度；失败批次可在 `r` 中按 `c` 继续或按 `b` 回滚。恢复遇同名目标整项跳过且不改索引/归档/置顶；报告区分已恢复、仅索引条目、冲突、已恢复过、部分恢复；重复恢复幂等；旧版 manifest 仍可恢复。
- 测试：只用 `tests\profile`、`tests\tmp` 下的假档案；新增第二次移动失败、索引写入失败、继续/回滚、同名目标、部分恢复、重复恢复、空壳登记等故障注入用例，由 46 项增至 134 项全部通过。没有读写真实 `%USERPROFILE%\.dsh` 会话。
- 文档：修正 `docs/PROJECT-MAP.md` 中「默认 dry-run」的矛盾（默认会真实删除，只有 `DSH_DRYRUN=1` 才预览）。

## 2026-12-22 · 03 第三轮复核修复（继续 `fix/03-edge-tests-translation`）

- 复现（修复前，合成 fetch，无真实外发）：900 字节（450+450）合成文本在段间执行 `setOnlineEnabled(false); clearCache()` 后仍发第 2 次请求、缓存写回 1 条；429 等待重试期间同样多 1 次请求、写回 1 条；`fetchImpl` 收到的 `init.signal` 从未 abort。
- 根因：`setOnlineEnabled` 只切换布尔、`clearCache` 只删缓存，都没有推进任务代次或取消请求；`requestChunk` 的重试循环与 `translateRemote` 的分段循环在 `await` 后不复核状态；`remember()` 不校验任务代次；`zh.js` 只在启动时 `storage.get` 一次，未监听 `chrome.storage.onChanged`。
- 修复：`zh-core.js` 每次请求创建 `AbortController`（timeout 与停用/清缓存共用同一 signal，传给 `fetchImpl`），停用/清缓存推进 generation 并 abort 全部在途控制器；每个 `await` 后校验代次，失效任务以 `cancelled` 拒绝，不重试、不写缓存、不改额度/冷却状态。`clearCache()` 也会中止在途任务。新增 `createStorageSyncBridge`：监听 `chrome.storage.onChanged` 同步开关；清缓存写入随机令牌，其它标签页看到新令牌会清空本地缓存并中止旧任务，清空自己的写入被 `isApplyingRemote` 抑制以避免回声；无存储时 `start()` 返回 false，退化为单页内存状态。
- 顺带修复首屏竞态：`zh.js` 现在等 `storage.get` 完成（hydrate + 设置）后才扫描/写缓存，避免首轮本地词表写入覆盖尚未 hydrate 的已联网译文和清缓存令牌；否则禁用后重载会丢掉缓存译文。
- 测试：翻译单元 30 → 41（900 字节分段关闭+清缓存、429 等待关闭+清缓存、双在途 abort、disable→enable 不复活、clearCache 旧结果不回写、clearCache 单独停分段、5 项存储总线同步）；静态契约 11 → 12；Edge 浏览器 23 → 26（离线重载缓存、真实 `chrome.storage.onChanged` 双标签页同步/共享缓存）；完整 64 → 79 项，静态模式 41 → 53 通过、23 → 26 跳过。仍只用合成 fetch、本机回环、CDP 合成响应与内存存储总线；浏览器 fixture 把 MyMemory 域名映射到 127.0.0.1，未访问真实服务。
- 待真实环境确认：真实 MyMemory 的限额与响应格式、真实 HLTV 页面上多标签页与后台标签页时序未联网验证；未重新打包/发布 CRX，未改版本号。

## 2026-12-22 · 03 复核修复（独立工作树 `fix/03-edge-tests-translation`）

- 复现：子进程把 Edge 路径指空时，旧测试只跑静态 7 项、跳过浏览器用例并退出 0；300 个 `é` 被旧 `splitText` 产成单段 600 字节；226 个 `🙂` 在 `cut + 1` 处切断代理对，`encodeURIComponent` 抛 `URIError`；术语占位符在 450 字符边界会被切开；CDP `/json`、WebSocket 与请求没有超时。
- 浏览器测试：默认完整模式必须找到 Edge 并跑完浏览器用例，缺失时明确 FAIL 并退出 1；新增显式 `--static-only` / `HLTV_TEST_STATIC_ONLY=1`（跳过数单列、不计通过）；`/json`、WebSocket 打开、每个 CDP 请求和 fixture 等待都有超时。CI 先预检 Edge，再以 `HLTV_TEST_REQUIRE_BROWSER=1` 运行完整模式；仍使用临时 profile 与 `--no-proxy-server`。
- 翻译：新增 `extension/zh-core.js`，按 UTF-8 字节预算 450（服务端上限 500）分段，保护代理对/字素簇和 `ZXQTERM<n>QXZ` 占位符；429 遵守 `Retry-After` 有限重试后暂停，`MYMEMORY WARNING` 立即暂停，网络/5xx 退避后进入冷却，失败结果不缓存。
- 隐私：页面左下角新增可见的在线翻译开关、第三方外发说明与清缓存入口；在线翻译默认关闭，关闭时只用本地词表/缓存、零请求；缓存与开关从宿主页 `localStorage` 迁到 `chrome.storage.local`（manifest 加 `storage` 权限），旧 v2 缓存不迁移并在启动时清除；无法使用扩展存储时只保存在内存。
- 测试：旧 18 项 → 新 64 项（静态 11 + 翻译单元 30 + Edge 浏览器 23）；`--static-only` 为 41 通过、23 跳过。新增回归只用合成 fetch、本机回环 HTTP 与 CDP Fetch 合成响应，不访问真实 MyMemory。README、TOOLCHAIN 与 03 更新记录已同步；未重新打包或发布 CRX。
- 待真实环境确认：真实 MyMemory 限额与响应格式、真实 HLTV 页面上的设置面板样式和站点策略未在本轮联网验证；CDP 超时由代码路径与合成 HTTP 超时用例覆盖，没有人为制造浏览器挂死。
## 2026-12-22 · 复核修复：CI 退出码与工具链文档

- 复现 GitHub Actions 的 PowerShell 包装：`$ErrorActionPreference = 'stop'` 不会因原生命令返回非零而中断，步骤末尾只按最后一条命令的 `$LASTEXITCODE` 退出。同一脚本先 `cmd /c exit 17` 再 `cmd /c exit 0`，整个步骤仍返回 0；拆成独立步骤后返回非零。
- 01 的四个 Python 测试拆成独立步骤；后三步用 `!cancelled()` 保持“一个失败也继续跑其余测试”，不再让后一个成功掩盖前一个失败。下载 hashcat 运行包、安装 MinGW 两步明确标为 optional（仍是 `continue-on-error`）。01 源码与发布物未改。
- `docs/TOOLCHAIN.md` 同步 05 的完整离线命令（严格审计、全部 Node 测试、`Build.ps1`、构建后审计），并去掉个人盘符路径；`docs/RELEASE-PROCESS.md` 写明实际触发条件（`push` 仅 `main`、`pull_request`、`workflow_dispatch`）及 CI 全绿与跳过用例的区别。
- 在 PR #3 head `7cc7b85` 的 05 临时导出目录复跑：严格审计 49 个文件通过，36 项 Node 测试通过，5 个组件编译成功且检查版均返回 64，106 项 Windows 断言通过，构建后审计通过。未改 05 源码，未切换真实地区；01 的 Python 测试本轮没有重跑。
- 05 第二轮复核（独立修复分支，未推送）补测并修复 Follow 只读、日志缺口/出口确认时效、Edge DNS 证据分类、退出交接超时与端口重读；修复后为 50 个文件严格审计、47 项 Node 测试、136 → 141 项 Windows 断言。细节见 05 的 `docs/VALIDATION.md`。

## 2026-12-22 · 交接查收与环境复核

- 查收本机交接目录的 handoff1 / handoff2；两份 `SHA256SUMS` 校验 315/315、155/155 通过，`handoff1.zip` 的 SHA256 与归档索引一致。工作仓库为 `main@6eda66d`，与 `origin/main` 一致，工作树干净。
- 复核工具链：Windows 11 build 26300、PowerShell 5.1.26100.10248、Git 2.56.1、Node 24.21.0、Python 3.12.14（本机虚拟环境）、.NET SDK 8.0.428、.NET Framework csc 14.8、Edge 159.0.4402.72。
- 01–05 共 156 项本地检查通过（47 + 38 + 18 + 46 + 7）；02 的 `tools\build.ps1` 完整构建通过且两次同哈希，`--selftest` 7/7；05 五个组件编译通过。本机无 NVIDIA 显卡，CUDA 只用 mock 驱动与 PTX 资源验证。
- 修复：`%TEMP%` 中 4 个 12-20/21 遗留的 `dsh-cleanup-*.ps1` 让 04 的「CMD 启动器未留下临时脚本」失败；清掉后 46 项全过（与 12-15 同类问题）。把归档里的 01 exe、03 CRX 复制回被忽略的本地产物目录。
- 归档：286 个跟踪文件与 `6eda66d` 一致；补回 `99-Handoff/handoff_vibecoding_20261210-1924.zip`，新增 `99-Handoff/ENVIRONMENT-CHECK-20261222.md` 并更新索引。索引里提到的 12-15 / 12-19 两份检查记录不在本机，要点保留在 DEVLOG。
- 待处理：PR `#2`（`fix/poless-verge-proxy-recovery` @ `96d27f2`）仍为 open，CI 五 job 成功、mergeable；未合并，main 与 tag / Release 未动。

## 2026-12-19 · 环境复核

- 复核交接包 SHA256SUMS（315/315、155/155）与本地工具链；01–05 共 156 项本地检查通过（47 + 38 + 18 + 46 + 7）。
- 复核 main `f719b93` 与 origin/main 一致，CI run `50261496425` 五个 job 成功；10 个 tag / 10 个 Release 未动。
- 修正 `docs/TOOLCHAIN.md` 中已失效的旧会话日志路径；清理本机归档目录中 `02-DiskManager` 下的 47 个 `bin/obj` 缓存文件并刷新归档索引。

## 2026-12-15 · 接入 05 Poless Verge Bridge

- 从 Codex 交接包接入 Poless Verge Bridge 为 `05-PolessVergeBridge`；26 个文件逐个核对 SHA256 与原始换行，未改动源码。
- 离线测试 `node --test tests/regions.test.cjs` 7 项通过；`tools/Build.ps1` 5 个组件编译检查通过。
- 更新根 README、项目地图、工具链、AI 使用说明和 CI；作者确认后补充 `05-PolessVergeBridge/LICENSE`（MIT）并在该目录 `.gitignore` 放行；暂未打 tag 或发 Release。

## 2026-12-15 · 环境恢复与 fixture 去代理

- 本机工作目录丢失后从远端重新克隆仓库，HEAD 与 `23e7b5b` 一致；重装 01 的 Python 3.12 venv（PySide6 6.12.0 等）和 02 的 .NET SDK 8.0.428，恢复 hashcat 运行包并核对 SHA256。
- 03 的 Edge fixture 在本机系统代理下被劫持成 502；测试启动 Edge 时加 `--no-proxy-server`，18 项全过。
- 清理 `%TEMP%` 里遗留的 `dsh-cleanup-*.ps1` 后，04 的 46 项测试全过；02 的 38 项测试与完整构建通过。

## 2026-12-10 · 交接归档

- 补齐 `docs/TOOLCHAIN.md`、`docs/PROJECT-MAP.md`、`docs/RELEASE-PROCESS.md`，让下一个 AI 能直接知道四个项目怎么跑、怎么发版。
- 生成会话交接包和本机归档；交接包只读复制，不改原件。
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
