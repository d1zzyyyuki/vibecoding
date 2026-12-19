# Poless Verge Bridge

让 Windows 上的 Clash Verge Rev 使用已连接的 PolessVPN 客户端。用户可以在 `Poless` 策略组选择 `PolessVPN` 跟随客户端，也可以从 20 个地区中手动选一个。所有应用共用一条会话，同一时刻只有一个实际出口。登录、连接和账号认证由官方客户端完成。

**本项目只交付源码、编译检查、离线测试和拒绝全部流量的示例。** 仓库不包含可直接使用的订阅、账号、节点、第三方规则、内核或安装包。不要把 `examples/blocked.example.yaml` 导入日常使用的客户端。它的唯一规则是 `MATCH,REJECT`。

## 验证源码

在仓库根目录进入 `05-PolessVergeBridge`。Node.js 24 不需要安装 npm 依赖。Windows 构建检查需要 x64 Windows PowerShell 5.1、.NET Framework 4.x 编译器、WPF 和辅助功能程序集。

```powershell
Set-Location .\05-PolessVergeBridge
node --test tests/regions.test.cjs
powershell -NoProfile -ExecutionPolicy Bypass -File tools\Build.ps1
```

这两条检查命令与仓库 CI 的 05 作业一致。Node 测试只使用模拟输入、临时文件和系统随机分配的本机端口。构建脚本把 5 个组件编译到全新的 `build\check-…` 目录。Windows PowerShell 5.1 还会运行 `tests\Test-Windows.ps1`，用只读反射检查程序集。测试不会启动这些程序、切换 VPN、写注册表或改动真实 Edge 配置。

检查构建的入口统一为 `CompileOnly.Main`，直接返回退出码 2。脚本根据本次构建的 3 个配套组件生成 `BuildPins.g.cs`，避免混用不同批次的文件。`PolessSubscription` 只嵌入拒绝全部流量的示例。不要安装、提交或分发 `build`。

## 本机流量路径

| 回环端口 | 用途 |
| --- | --- |
| `17895` | Edge 固定 HTTP 代理。与 Windows 混合端口由同一内核提供。 |
| `17896` 或 `17897` | 使用 Windows 系统代理的应用。读取当前配置，只在识别到 Poless 服务占用且另一端口空闲时切换。 |
| `17898` | 本机 HTTP 订阅。`/poless.yaml` 提供主配置，`/nodes.yaml` 提供跟随入口或拒绝入口。 |
| `17899` | 只转发 TCP 的 SOCKS5 中继。核对 PolessVPN 网卡、服务进程和动态端口。 |
| `17900` | 地区选择入口。仅在所选地区、客户端显示和出口核对一致后转到 `17899`。 |
| `1053` | 本机 DNS，供已适配的规则配置使用。 |

原环境的 AI 和其他策略组选 `Poless`，DNS 组选其他。国内直连与 AI 分流由用户自己的规则决定。上游失联时，受保护的 AI 组需要保持拒绝兜底。单独复制本机订阅地址不能获得地区扩展，也无法在另一台电脑复用本机服务。

## 代码位置

| 文件 | 职责 |
| --- | --- |
| `windows/PolessVerge.cs`、`BridgePorts.cs` | 联合启动，核对内核和监听进程，必要时成对改写混合端口，监护订阅程序与可选的地区组件。 |
| `windows/PolessSubscription.cs` | 限制本机订阅的请求来源和路径。缓存中的跟随入口指向固定的本机中继，动态上游由中继重新确认。 |
| `windows/PolessGuard.cs`、`UserProxyPoless.cs`、`Windows-Proxy.ps1` | 已适配部署的备用内核和当前用户代理。备用方案依赖私有的安全配置与规则模板。 |
| `regions/catalog.json`、`regions.cjs`、`profile-extension.cjs`、`sExtPolessAI.js` | 地区映射与单订阅扩展。保留 `Poless-Local`，加入内联 `Poless-Regions`。 |
| `regions/controller.cjs`、`bridge.cjs` | 使用本机命名管道，核对活动配置和本机提供器，观察客户端连接变化。启动或重连后短时复查，状态不一致时只刷新 `Poless-Local`。 |
| `regions/gate.cjs`、`relay.cjs`、`PolessPanel.cs` | 判断手动选择、核对客户端版本和按钮、验证出口，选择失效时关闭旧连接与未完成的握手。 |
| `regions/RegionHost.cs`、`StartRegions.ps1`、`region-mode.cjs` | 地区进程、旧版启动钩子及旧部署离线修复。修复工具依赖对应版本的原始备份。 |
| `windows/Test-Bridge.ps1`、`verify-verge.cjs`、`Follow.cjs` | 已部署环境的只读诊断、跟随模式检查与显式恢复。 |
| `windows/edge-settings.cjs`、`test-edge-dualstack.cjs` | 指定 Edge 配置的设置、还原及单独的浏览器回环测试。 |

## 已部署环境的排查

下列命令只适用于已经完成版本和目录适配的 Windows 环境，不属于离线测试。以本项目目录为当前目录运行。诊断会读取本机进程、代理或配置。`verify-verge.cjs` 还会查询本机 DNS 和控制器。

```powershell
powershell -NoProfile -File .\windows\Test-Bridge.ps1
node .\windows\verify-verge.cjs
node .\windows\Follow.cjs --check
node .\windows\edge-settings.cjs check
```

1. 手动连接 PolessVPN，等待虚拟网卡就绪。确认 `VergePair`、`SystemProxy` 和 `Subscription` 为真。`Login` 区分启动项已禁用、已启用、采用默认状态、目标不同及缺失。脚本不会替用户启用登录启动。
2. 若使用地区扩展，确认 `RegionOwner` 为真。出现选区不符时，先看客户端是否已连接。选区仅在手动变更时尝试点击，冷启动、失联恢复和过期响应都需要重新核对。
3. 如果确实希望所有应用改为跟随当前 PolessVPN 出口，可显式执行 `node .\windows\Follow.cjs --apply`。它只会选择 `PolessVPN` 并刷新本机提供器。AI 已选 `REJECT` 或检查期间用户改选时保留原选择。退出码 0 表示跟随入口就绪，2 表示保留了选择或节点未就绪，1 表示检查失败。入口就绪不保证网站可达。
4. `edge-settings.cjs` 的 `apply` 和 `restore` 会写入用户设置，必须在 Edge 完全关闭并备份后使用。管理范围仅限 `Default` 与存在的 `Profile 1`。它保留其他显式代理，配置发生冲突时停止。`test-edge-dualstack.cjs` 会启动临时未登录的 Edge 实例做 IPv4/IPv6 回环 STUN 测试，单独执行并查看标准输出。

## 移植与限制

- 原适配环境为 Windows x64、PolessVPN 2.0.0 中文版、Clash Verge Rev 2.5.10、Verge Mihomo v1.19.33 和 Node.js 24。进程路径、程序哈希、窗口按钮、配置格式及命名管道可能随版本变化。本项目是社区适配，与官方客户端分开维护。
- 自行准备有权使用的主订阅与规则。原环境参考 [Clash AI Guard 对应提交](https://github.com/EPower233/clash-ai-guard/tree/9461a2c63b0887cfc7e1aec2e09f17fe443acdfb) 和 [Clash Verge Rev 2.5.10](https://github.com/clash-verge-rev/clash-verge-rev/releases/tag/v2.5.10)。上游模板、程序、数据库和远程规则均不随仓库分发。
- 现有布局把地区目录放在 `%LOCALAPPDATA%\ClashAIGuard-Poless\Clash-Verge\Regions`。主配置 UID 为 `RPolessAI`，单订阅脚本 UID 为 `sExtPolessAI`。主配置绑定本机 `http://127.0.0.1:17898/poless.yaml`，`Poless-Local` 使用 HTTP、`proxy: DIRECT` 和 `http://127.0.0.1:17898/nodes.yaml`。控制器只支持这套生成格式，无法确认时拒绝写入。脚本中的 `region` 只是本机路由标记。
- 已有备用部署依赖 `safe-direct.yaml` 和 `combined.tmpl.yaml`。模板使用 `port: 17895` 和 `mixed-port: 17896`，在线模板还应有唯一的嵌套 `port: __POLESS_PORT__`。私有文件和完整部署步骤不在仓库中。不要直接替换运行中的程序。
- 切换地区会影响同一会话的所有应用。客户端需停在可识别的中文首页。地区核对经原代理查询 `chatgpt.com/cdn-cgi/trace` 或 `www.cloudflare.com/cdn-cgi/trace`，对方会看到出口 IP。地区归属取决于站点可达性和地理数据。
- 关闭浏览器 DoH 和 QUIC、限制 WebRTC 非代理 UDP 可能影响实时音视频。绕过系统代理、自带 DNS 的应用及其他 UDP/IPv6 路径需要分别检查。不要上传个人配置、日志、凭据、备份或运行时文件。

详见[验证结果和限制](docs/VALIDATION.md)与 [MIT 许可证](LICENSE)。
