# HLTV-AdBlocker · 反立即捡钱插件

在 `hltv.org` 上屏蔽赌博、弹窗、背景和横幅广告，并为新闻、评论、选手和战队补充中文参考。

**版本：v1.2.1 · Microsoft Edge / Chromium · 安装后单文件 CRX**

[下载 HLTV-AdBlocker.crx v1.2.1](https://github.com/d1zzyyyuki/vibecoding/releases/download/hltv-adblocker-v1.2.1/HLTV-AdBlocker.crx) · [下载 Edge 白名单 CMD v2](https://github.com/d1zzyyyuki/vibecoding/releases/download/hltv-adblocker-v1.2.1/HLTV-AdBlocker-Edge-Policy.cmd)

> 下面“本次复核修复（未发布）”是 2026-12-22 复核后的本地改动，尚未重新打包 CRX 或发布；上面的 v1.2.1 下载仍是不包含这些改动的旧构建。

## 本次复核修复（未发布）

### 在线翻译隐私开关

- 在线翻译**默认关闭**。HLTV 页面左下角新增“HLTV 中文辅助”设置面板，里面是可见的“允许在线翻译（默认关闭）”复选框和“清除翻译缓存”按钮。
- 关闭时只使用本地词表、已知句式和本地缓存，**不发起任何翻译请求**；本地词表能处理的评论、新闻标题仍会显示参考翻译。
- 开启后，未命中本地词表的新闻标题和评论文字会发送给第三方 **MyMemory**（`api.mymemory.translated.net`）做机器翻译。请求用 `credentials: "omit"`，不携带 Cookie、账号或浏览历史；但 MyMemory 仍会看到请求 IP 和发送的文本，请不要在开启后翻译私人内容。
- 清除缓存会清空内存和扩展存储中的译文，并重建当前页的本地词表翻译；如果在线翻译仍开着，之后未命中本地词表的文字会重新请求 MyMemory。
- 停用在线翻译会立即停止尚未发送的分段和重试，并中止（`AbortController`）尚在进行的请求；关闭后马上重新开启也不会恢复旧任务。清缓存会推进缓存代次并中止在途旧任务，旧结果不能写回缓存；被取消的旧任务不会改动额度/冷却状态，也不覆盖状态栏。
- 开关状态和清缓存会通过 `chrome.storage.onChanged` 同步到同一 profile 内其它已打开的标签页：一个标签页关闭后，其它标签页也停用并中止在途请求；一个标签页清缓存后，其它标签页也清空本地缓存并重建本地词表翻译。`chrome.storage` 不可用时只保留当前标签页的内存状态（设置与缓存不持久化，也不跨标签页）。
- 开关状态和译文缓存从宿主页 `localStorage`（旧键 `hltv_zh_cache_v2`）迁到扩展隔离的 `chrome.storage.local`（`hltv_zh_settings_v1` / `hltv_zh_cache_v3`），manifest 增加 `storage` 权限。宿主页脚本不能读写这两个键，页面 `localStorage` 里也不再保存翻译结果。若启动时无法使用 `chrome.storage.local`，设置与缓存只保存在内存，不回退到宿主页存储。
- **旧缓存不迁移**：`hltv_zh_cache_v2` 与宿主页共享，页面脚本可以读取或投毒，无法确认可信；升级后不读取它，并在页面启动时删除该旧键。这是评估后的明确取舍，不是遗漏迁移。

### MyMemory 请求可靠性

- MyMemory 的 `q` 上限是 **500 个 UTF-8 字节**。`extension/zh-core.js` 现在按 450 字节预算分段（留余量），每段都不超过 450 字节。
- 分段不切断 Unicode 代理对/字素簇（如 226 个 `🙂`、ZWJ 表情），术语占位符 `ZXQTERM<n>QXZ` 作为不可分割单元，不跨段；300 个 `é` 会拆成两段而不是 600 字节的一段。
- HTTP 429 / `responseStatus: 429` 会遵守 `Retry-After` 并最多重试 2 次（默认退避 1s、2.5s）；仍失败则暂停本次会话的在线请求。网络错误、超时或 5xx 同样重试 2 次，之后进入 60 秒冷却，冷却期间只走本地词表；`MYMEMORY WARNING` 表示额度耗尽，立即暂停且不重试。
- 失败、空结果、429 和离线响应都**不写缓存**；只有本地命中、成功译文才缓存。重新打开开关会重置暂停状态，刷新页面也会重新开始。
- 本轮回归没有请求真实 MyMemory：成功、429、额度警告、5xx、断网/超时都由合成 fetch 替身、本机回环 HTTP 和 CDP 合成响应覆盖。

### 测试与 CI

- `node tests\test_extension.mjs` 默认是**完整模式**：必须找到 Edge 并实际跑完浏览器 fixture，Edge 缺失、CDP 超时或任一用例失败都会非零退出。
- 本地只想跑静态契约和翻译单元回归时，显式使用 `node tests\test_extension.mjs --static-only`，或设置 `HLTV_TEST_STATIC_ONLY=1`。静态模式会打印被跳过的浏览器用例数，跳过的用例不计为通过。
- CDP 的 `/json` 请求、WebSocket 打开、每个 CDP 命令和 fixture 等待都有超时；浏览器 fixture 使用 `%TEMP%` 下的临时 profile 和 `--no-proxy-server`，不接触真实 Edge 用户资料，也不改系统代理。
- 浏览器 fixture 还会在同一个隔离 profile 中打开第二个标签页，通过真实 `chrome.storage.onChanged` 验证另一个标签页能同步关闭开关和清缓存；Edge 启动参数把 `api.mymemory.translated.net` 映射到 `127.0.0.1`，且 CDP Fetch 仍截获并返回合成响应，绝不访问真实 MyMemory。
- CI 的 03 job 先检查 Edge 是否存在，再显式设置 `HLTV_TEST_REQUIRE_BROWSER=1` 运行完整模式；CI 不使用静态模式。
- 当前计数：**静态契约 12 + 翻译单元 41 + Edge 浏览器 26 = 79 项通过**；静态模式为 **53 通过、0 失败、26 跳过**。

## v1.2.1 工程化更新

- 增加 GitHub Actions：01 Python 测试、02 .NET 8 测试、03 Edge 无头 fixture 测试
- 03 增加可重复的扩展测试，覆盖广告清理、Logo、评论翻译、登录提示、赔率区、词表和新闻句式
- 根目录补 MIT LICENSE，并保留各项目目录内的许可证
- 新增开发日志、AI 使用说明和 01 异常处理审计报告
- 01 固定依赖版本，02 修正改名残留文案并把 PE/ADK 构建阻塞移入 TODO

## v1.2.0 更新

- 优化 `content.js` / `zh.js` 执行策略：选择器合并、增量 MutationObserver、正则预编译、翻译请求去重
- 修复内容脚本和翻译脚本互相误伤：含“领取/首充/充值”的译文或评论不再被广告清理器隐藏
- 修复 `.logoCon` 顶栏被整条隐藏的问题，现在只隐藏广告子节点，保留 HLTV Logo
- 翻译节点不再触发自身重扫；MyMemory 额度耗尽后停止请求
- 去掉无效的 MyMemory 权限，manifest 加入固定 `key` 保持扩展 ID
- 修复 `nice try` / `NT` 的翻译，输出“尽力了”
- 补 `olofmeister（奥拉夫）`
- 翻译缓存升级到 v2，旧版缓存里的 Wildcard 错误不会再复用
- CMD 升级为 v2：支持 `/status`、`/remove`、幂等写入和回读校验

## v1.1.2 新增

- 修复 `Lynn Vision qualify for Stage 2 over HEROIC` 译成“通过 HEROIC 进入第 2 阶段”的问题，现在输出 `LVG战胜HEROIC，晋级Stage 2`
- `Stage 1` / `Stage 2` 等阶段名统一保留英文，不再混用“第一阶段 / 第2阶段”
- `eliminate` 不再译成“消除”，改成“淘汰出”
- `bench` 不再译成“替补”，改成“将选手放上替补席”
- 修复比赛/新闻评论没有参考翻译的问题；HLTV 实际评论容器是 `.forum-middle`
- 修复把“登录或注册即可评论”的提示误当成评论翻译的问题
- 保留 v1.1.1 的全部别称、广告过滤和翻译修复

## v1.1.1 新增

- 补 `kyousuke（京介）`、`SunPayus（太阳神）`、`chopper（大超）` 等选手别称
- `Lynn Vision` 统一显示/翻译为 `LVG`；`BETBOOM` 统一为 `BB`
- `Wildcard` 保持英文，不翻译
- `Major`、`IEM`、`ESL`、`BLAST`、`CS2`、`MVP` 等 CS 术语保持原文
- 翻译里的战队称呼统一使用 CS 圈常用说法
- 战队页面的队员列表也补上选手外号，不再只在比赛数据页生效
- `FUT`、`MIBR` 等没有通用别称的战队保持原名
- 修复 `Wildcard` 仍被机翻的问题
- 修复 `device denies the plant with a crucial shot` 这类 CS 句式被译成“设备/工厂/镜头”的问题，现在输出 `device用关键一枪阻止了下包`

## v1.1.0 新增

- HLTV 首页 **Today's news** 标题下方增加灰色小字中文参考翻译
- 新闻和比赛评论下方增加灰色小字 `参考翻译：…`
- 比赛页、数据表里的选手名后补灰色中文别称，例如 `TeSeS（龙哥）`、`karrigan（大表哥）`
- 战队名后补灰色中文别称，例如 `Falcons（猎鹰）`、`Spirit（绿龙）`
- 新闻和评论的翻译文本里，战队/选手名会替换成中文别称；`FUT`、`MIBR` 这种没有通用别称的保持原名
- 视频播放器上的浮动广告继续过滤

## 为什么做这个

HLTV 的比赛数据和赛程更新很快，但页面会夹带大量赌博/博彩广告。直播时打开 HLTV，这些广告容易让直播间被平台警告。

这个插件只清理广告，不碰 HLTV 的赔率区块。

## 安装（Edge）

1. 打开 `edge://extensions`
2. 打开左下角 **开发人员模式**
3. 如果看到 **允许来自其他应用商店的扩展**，也打开
4. 把 `HLTV-AdBlocker.crx` 拖进扩展页面
5. 完全退出 Edge（任务栏右键退出，而不是只关窗口）
6. 可选：右键 [`HLTV-AdBlocker-Edge-Policy.cmd`](https://github.com/d1zzyyyuki/vibecoding/releases/download/hltv-adblocker-v1.2.1/HLTV-AdBlocker-Edge-Policy.cmd)，选择 **以管理员身份运行**
7. 重新打开 Edge，把 HLTV-AdBlocker 的开关打开
8. 刷新 HLTV 页面

如果之前装过旧版，先删除旧扩展，再重复第 4–7 步。

> CMD v2 是可选策略辅助，不是安装器。实际安装主要依赖开发者模式和 CRX；如果你的 Edge 没有配置 `ExtensionInstallBlocklist`，allowlist 可能不改变安装行为。如果 CRX 被拒绝，最稳的兜底是“加载解压缩的扩展”。

### 关于“单文件”

下载下来是 **CRX + 可选 CMD 两个小文件**；CMD 只做一次 Edge 白名单辅助，不参与插件运行。

- 扩展本体始终是一个 **CRX 单文件**，不需要解压、没有文件夹依赖。
- CMD 可以删除；插件安装完成后不依赖它。
- 换电脑时只需要 CRX；CMD 按需使用，便携、下载体积约 35 KB + 6 KB。

CMD v2 支持：

```text
HLTV-AdBlocker-Edge-Policy.cmd /status   只看当前策略，不需要管理员
HLTV-AdBlocker-Edge-Policy.cmd /remove   删除白名单项
```

## 如果提示 `CRX_REQUIRED_PROOF_MISSING`

这是 Edge 对“非 Edge 加载项商店来源”的 CRX 强制校验，和插件代码无关。优先按上面的开发者模式方式安装；如果仍然被拒，从源码仓库下载 `03-HLTV-AdBlocker/extension/` 目录，用 **加载解压缩的扩展** 安装。

## 会清理什么

- 顶部/两侧的赌博广告位、背景广告、`logoCon` 里夹带的赞助横幅
- Thunderpick、GG.Bet、1xBet 等博彩赞助框
- Google Ad Manager / DoubleClick 等广告网络的请求
- 弹窗、弹层类广告域名（PopAds、PropellerAds、Adsterra 等）
- 动态插入的广告 iframe、广告图片和广告容器

## 不会动什么

- **比赛赔率、赔率表、盘口数据**
- 赛程、比赛结果、新闻、数据页
- HLTV 站内的正常导航和链接

## 技术说明

- Manifest V3
- `declarativeNetRequest` 静态规则拦截广告网络（规则见 `extension/rules.json`）
- Content Script 在 HLTV 页面清理残留的广告容器和背景广告
- `zh.js` 负责新闻/评论参考翻译、选手和战队灰色别称
- `zh-core.js` 负责按 UTF-8 字节分段、术语占位符保护和带重试/降级的在线翻译服务
- 在线翻译默认关闭，必须在页面左下角的设置面板里手动开启；开启后仅把未命中本地词表的标题/评论文字发给 MyMemory，不发送 cookie、账号或浏览历史；开关与译文缓存在扩展隔离存储 `chrome.storage.local`
- 不注入远程代码，不收集数据；默认不发起翻译请求，只有用户开启在线翻译后才访问 MyMemory
- 所有广告域名规则只在 HLTV 页面发起的第三方请求上生效（`initiatorDomains: hltv.org`）

## 目录

```text
extension/           扩展源码（manifest、规则、content script、中文辅助、翻译核心、图标）
assets/              图标母版
tools/               图标生成、CRX 打包脚本
install/             Edge 白名单一次性修复脚本
dist/                构建产物（HLTV-AdBlocker.crx，不提交 Git）
```

## 构建

需要 Windows + Edge（Chromium 内核）。在项目目录执行：

```powershell
.\tools\build_crx.ps1
```

产物：

```text
dist/HLTV-AdBlocker.crx
```

首次构建会在 `keys/` 下生成签名私钥，后续构建复用它，保证扩展 ID 稳定。`keys/` 和 `dist/` 都不进仓库。

## 更新记录

### 未发布（2026-12-22 复核修复）

- 在线翻译默认关闭；页面左下角新增可见开关、第三方外发说明和清缓存入口。
- 译文缓存与开关迁移到扩展隔离的 `chrome.storage.local`，清理旧 `localStorage` 缓存；旧缓存不迁移的理由见上文。
- MyMemory 分段改为按 UTF-8 字节（450 字节预算，服务端上限 500 字节），保护 Unicode 字符/代理对与术语占位符。
- 429 遵守 `Retry-After` 有限重试，额度警告立即暂停，离线/5xx 退避后冷却降级，失败结果不缓存。
- 停用/清缓存会中止在途请求并作废旧任务（generation + AbortController），旧结果不能写回缓存，关闭后立刻重开不复活旧任务。
- `chrome.storage.onChanged` 同步多标签页的在线开关与清缓存（清缓存令牌避免回声）；首屏扫描等存储 hydrate 完成后再进行，避免本地词表首轮写入覆盖缓存。
- Edge 测试默认强制浏览器用例；新增 `--static-only` 显式静态模式、CDP 超时、隐私/开关/缓存回归与第二标签页真实 storage 同步，共 79 项。

### v1.2.1

- CI、根 LICENSE、开发日志、03 fixture 测试。
- 01 依赖固定版本，02 文档残留清理。

### v1.2.0

- 优化内容脚本执行策略，修复广告清理与翻译脚本互相误伤。
- `.logoCon` 只隐藏广告子节点，保留 Logo。
- `nice try` / `NT` 翻译为“尽力了”，补 `olofmeister（奥拉夫）`。
- 翻译缓存升级到 v2，修复旧缓存导致 Wildcard 仍被翻译的问题。
- manifest 去掉无效权限并固定 key。
- CMD v2 支持 status/remove/回读校验。

### v1.1.2

- 修复 LVG / HEROIC 晋级句的语义。
- Stage 1 / Stage 2 统一保留英文。
- `eliminate` 改译“淘汰出”，`bench` 改译“放上替补席”。
- 修复新闻/比赛评论翻译；排除登录提示，不再误翻。

### v1.1.1

- 补充京介、太阳神、大超等选手别称。
- `Lynn Vision → LVG`、`BETBOOM → BB`；`Wildcard` 保持英文。
- 保护 `Major` 等 CS 术语和赛事名，翻译里统一使用“战队”称呼。
- 战队页队员列表也补灰色外号。
- 翻译中的战队/选手名称统一走同一套词表。
- 修复 Wildcard 被机翻、CS 固定句式误译（device/plant/crucial shot）的问题。

### v1.1.0

- 新闻标题、新闻评论和比赛评论增加中文参考翻译。
- 选手和战队增加灰色中文别称；翻译文本里的队名/选手名同步替换。
- 保留 v1.0.0 的全部广告过滤和 Edge 安装方式。
- 视频悬浮广告过滤继续保留。
- 扩展简介已更新为“广告过滤 + 中文化”，保持精简。

### v1.0.0 整理

- 精简扩展简介文案。
- 补强视频播放器浮动广告、`/out2/` 广告链接容器、Betway / 九游 / 雷火 / 熊猫 / 开云 / Stake 等赞助位的过滤。
- 重写 Edge 安装说明，补充本地 CRX 白名单方式和“运行 CMD 后保持单文件 CRX”的说明。

## 已知限制

- 本地 CRX 安装需要 Edge 开发人员模式，这是 Edge 的限制，不是插件需要联网安装
- 在线翻译默认关闭，需要在页面左下角手动开启；本地词表与已知句式不需要联网
- 在线参考翻译依赖第三方 MyMemory 网络服务；开启后未命中本地词表的文本会发给第三方。额度耗尽、429 或离线时会暂停/降级为本地词表并提示，失败结果不缓存；稍后重开开关或刷新可再试
- 多标签页同步只在同一浏览器 profile 内已打开且能收到 `chrome.storage.onChanged` 的标签页之间生效；`chrome.storage` 不可用时退化为单页内存状态；被浏览器冻结或尚未加载的标签页会在下次加载时读取共享存储中的开关与缓存
- 本轮没有连接真实 MyMemory 或真实 HLTV 页面；在线成功、429、额度警告、离线和超时均由合成 fetch / 本机回环 HTTP / CDP 合成响应验证，真实服务的响应格式和配额策略仍以线上为准
- 机器翻译只作参考，新闻标题和评论里的语气/梗可能不准确
- HLTV 改版后广告容器类名可能变化，需要更新 `content.css` / `content.js`
- 第三方直播 iframe 内部的广告不在本插件控制范围内
- 没有上架 Edge 加载项商店，因此不会自动更新

## License

MIT，见 [LICENSE](LICENSE)。
