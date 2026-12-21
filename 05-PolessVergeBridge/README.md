# Poless Verge Bridge

让 Windows 版 Clash Verge Rev 使用已登录的 PolessVPN 出口。Edge 和使用当前用户系统代理的应用先进入同一个 Mihomo 内核，再由 Clash AI Guard 规则分流。默认跟随客户端。可选的地区扩展能在 Verge 的 **Poless** 组手选 20 个地区，同一时刻共享一个上游会话。

**这是已有环境的适配源码。** 首次使用需要自行准备客户端、模板、规则缓存和对应的 Verge 配置。源码包没有安装器、账户、付费线路或可脱离 PolessVPN 的独立订阅。请勿把 `examples/blocked.example.yaml` 导入日常使用的配置，它会拒绝全部流量。

## 已配置的电脑怎么用

1. 登录 Windows 后，原启动项 **Clash AI Guard (PolessVPN)** 静默启动订阅程序和 Clash Verge。手动打开并连接 PolessVPN，照常使用 Edge。
2. 主订阅选 **PolessVPN · AI Guard**，选择**规则**模式。**AI** 和 **其他** 组选择 **Poless**，**DNS** 组选择 **其他**。**Poless** 组选择 **PolessVPN** 跟随原出口。
3. 想手选时，在 **Poless** 组点一个地区，保持官方中文客户端已连接并停在首页。等待客户端和出口地区核对完成。测速不会切换线路，未选择地区可能显示超时。切换会影响使用这个会话的其他应用。
4. 用 **Clash Verge - PolessVPN** 快捷方式打开界面。关窗口可收回托盘。完全退出时，离线备用程序接管原入口，主要 Google 和 AI 请求被拒绝，普通网站依规则直连。交接中可能有数秒中断。需要 Google 时请重新打开联合入口。

### 本机订阅

| 地址 | 用途 |
| --- | --- |
| `http://127.0.0.1:17898/poless.yaml` | 完整订阅，包含策略组、分流和 DNS 设置 |
| `http://127.0.0.1:17898/nodes.yaml` | 供 Mihomo 的 `proxy-providers` 使用，返回一个本机跟随节点，离线时为拒绝节点 |

这两个地址仅在运行订阅程序的电脑上可用。完整订阅本身提供跟随入口。20 个地区由原订阅的扩展脚本添加，重新导入相同 URL 不会自动绑定该脚本。请勿把本机 URL 交给在线转换服务。

### Google 打不开时

| 现象 | 优先检查 |
| --- | --- |
| 正在使用安全直连、备用程序或 AI 组的 REJECT | 拦截符合当前选择。需要联网时从联合入口打开主订阅，手动确认 AI 组选择 |
| 客户端刚连接，节点仍显示 Reject | 稍等本机提供器刷新。默认每 15 秒刷新一次，也会在隧道状态发生变化时提前核对 |
| 指定地区一直未就绪 | 在 Poless 组选择 PolessVPN，恢复跟随。或运行 `node Follow.cjs --apply` 切回跟随并刷新本机提供器；工具会保留 AI 组的 REJECT。`--check` 与无参数调用只读，不修改选择 |
| 网络检查能访问 Google，浏览器失败 | 运行可选的 Edge 检查，核对当前资料、扩展、策略和端口。隔离检查不会加载个人扩展或登录状态 |
| 所有应用均异常 | 检查本机端口归属、当前用户代理、已选模式和 `route-status.txt`。保留其他软件配置的代理或 PAC，先确认冲突来源 |

**Follow 工具的只读约定。** `node Follow.cjs` / `--check` 只读取当前选择与配置并报告状态，不发出任何修改请求；只有显式 `--apply` 才会切回跟随并刷新本机提供器。未知参数返回非零且零写入。旧版无参数 `Follow.cmd` 不再悄悄执行修改：它现在只做只读检查、以非零退出并提示迁移，请把命令改成 `node Follow.cjs --apply`。AI 组选择 REJECT、或检查期间选择发生变化时，任何模式都不会覆盖。

## 审核源码

在本项目目录中使用 Node.js 24。离线测试无需 npm 依赖、账户、客户端或网络出口。严格审计用于**未构建的干净源码目录**。

```powershell
node tools/audit.cjs --strict
node --test "tests/*.test.cjs"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools\Build.ps1
node tools/audit.cjs
```

构建要求 Windows x64、.NET Framework 4.x 编译器及 WPF 辅助功能程序集。输出在新的 `build/check-*` 下。默认构建使用拒绝示例，5 个程序的入口都直接以 64 退出。脚本会验证这一点，并独立运行回环测试。它不会安装服务、启动真实客户端或接管系统代理。

## 流量和隐私边界

| 入口或目标 | 路径 |
| --- | --- |
| Edge HTTP 代理 | `127.0.0.1:17895` |
| 当前用户 Windows 代理 | `127.0.0.1:17896`，遇到已识别的 Poless 核心端口冲突时可切换到 `17897` |
| Google、ChatGPT、Claude 等匹配项 | AI → Poless → 跟随端口 17899，或经核验的地区入口 17900 → 17899 |
| 其他代理请求 | 其他 → Poless → 同一出口 |
| 局域网和明确直连的资源 | DIRECT，后续由 Windows 路由和现有 VPN 决定 |
| Mihomo DNS | `127.0.0.1:17953`，仅本机 TCP 和 UDP。受保护域名在内核需要解析时通过 AI 组的 DoH |

程序保持 PolessVPN 的隧道，Verge 的 TUN、DNS 覆写、LAN 共享和外部 TCP 控制器关闭。授权状态和线路由官方客户端维护。订阅程序只查找会话 0 中、同时监听 IPv4 回环 TCP 和 UDP、能协商 SOCKS5 的 `poless_core` 端口。固定转发地址可避免缓存继续访问已失效的随机端口。

Edge 使用固定代理，关闭浏览器 DoH、网络预测和 QUIC，限制 WebRTC 未代理 UDP。可能影响实时语音和视频。使用独立 DNS、直接 UDP、绕过系统代理的应用、其他 IPv6 默认路由和已有连接需要单独评估。系统范围的无泄漏和固定公网地址均无法保证。

地区扩展会在本机观察与连接变化有关的客户端日志事件，并使用当前 Verge 实例的本地命名管道。指定地区的核验经上游访问 ChatGPT 或 Cloudflare 的 trace 接口，只保留地区代码。可选外网检查会访问对应的目标网站。禁止公开运行配置、原始网络日志、个人订阅、浏览器资料和备份。

[维护、构建和本机检查](docs/MAINTENANCE.md) · [验证范围](docs/VALIDATION.md) · [变更记录](CHANGELOG.md) · [MIT 许可证](LICENSE)
