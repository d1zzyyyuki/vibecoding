# Poless Verge Bridge

在 Windows 上从 Clash Verge Rev 的 **Poless** 策略组手动选择地区，由已登录的 PolessVPN 中文客户端在后台完成切换。20 个地区共用一条会话，同一时刻有一个实际出口。另保留 `PolessVPN` 选项，用于跟随客户端。此项目是社区适配，依赖原客户端运行。

**仓库提供源码、编译检查与离线测试。** 已部署的个人环境另有主订阅、规则缓存、客户端和用户设置。仓库只附带一个拒绝全部流量的构建样例，直接导入它会导致请求失败。仓库没有可用的独立节点、账户信息、成品安装包或自动部署器。

## 先验证源码

使用 Node.js 24 在仓库根目录运行，不需要 npm 安装依赖。测试采用模拟客户端和模拟出口，不会连接 PolessVPN 或切换网络。

```powershell
node --test tests/regions.test.cjs
```

在 Windows x64 上，如果已安装 .NET Framework 4.x 的编译器、WPF 和 Windows 辅助功能程序集，可以做编译检查。

```powershell
.\tools\Build.ps1
```

脚本将 5 个本地组件编译到新建的 `build\check-…` 子目录。它不会启动程序、安装服务或写入系统代理。`PolessSubscription` 的内嵌资源 `ClashProfile` 使用 `examples/blocked.example.yaml`。请勿运行或分发这套测试构建。

## 运行结构

| 组件 | 职责 |
| --- | --- |
| `windows/PolessSubscription.cs` | 通过本机 17898 提供 `/poless.yaml` 与 `/nodes.yaml`。17899 为 SOCKS5 TCP 转发，核对客户端虚拟网卡、核心进程和当前监听端口。 |
| `windows/PolessVerge.cs`、`UserProxyPoless.cs`、`PolessGuard.cs` | 联合启动、当前用户代理及退出后的备用入口。依赖对应的已安装程序和用户配置。 |
| `regions/catalog.json`、`regions/regions.cjs` | 20 组中英文地区标识、路由标签和本机端口。 |
| `regions/profile-extension.cjs`、`sExtPolessAI.js` | 生成器和对应的 Verge 单订阅脚本，给 Poless 手选组增加内联提供器 Poless-Regions，保留 Poless-Local。 |
| `regions/RegionHost.cs`、`StartRegions.ps1` | 由 Verge 启动脚本运行本机后台程序，限制重复启动，并随 Verge 退出。 |
| `regions/bridge.cjs`、`gate.cjs`、`relay.cjs` | 从 Verge 命名管道观察选择，核对地区，断开旧连接并控制 17900 地区入口。 |
| `regions/PolessPanel.cs` | 核对目标进程、版本哈希、节点列表和按钮，通过 Windows UI Automation 与 MSAA 调用同名按钮。 |
| `regions/region-mode.cjs` | 既有安装的离线修复逻辑，依赖原始脚本备份与固定哈希。在其他机器上需要先适配。 |
| `windows/verify-verge.cjs` | 复核指定部署的主配置、规则、入口、地区和 DNS。 |
| `windows/Windows-Proxy.ps1`、`edge-settings.cjs`、`test-edge-dualstack.cjs` | 原部署的 Windows 代理、Edge 设置与隔离测试。应用或还原设置会影响用户环境，不参与上述离线测试。 |

在原部署中，请求先到 `127.0.0.1:17897` 的 Verge 内核，随后由规则选择 AI、其他或 DIRECT。AI 和其他策略组都选 Poless，DNS 组选其他。用户选定地区后，受控的 TCP 请求经 17900 再到 17899。选择跟随模式时，直接使用 17899。本机 DNS 监听 `127.0.0.1:1053`。各端口均限本机。

## 适配其他环境前

1. 核对版本和目录。已测试组合为 Windows x64、PolessVPN 2.0.0 中文版、Clash Verge Rev 2.5.10、Verge Mihomo v1.19.33 与 Node.js 24。进程路径、版本哈希、命名管道格式、中文按钮、订阅 UID 和目录结构都可能随版本改变。
2. 自行准备有权使用的规则模板和自己环境的主配置。原环境使用 [Clash AI Guard 的对应提交](https://github.com/EPower233/clash-ai-guard/tree/9461a2c63b0887cfc7e1aec2e09f17fe443acdfb) 和 [Clash Verge Rev 2.5.10](https://github.com/clash-verge-rev/clash-verge-rev/releases/tag/v2.5.10)。上游模板、第三方安装程序、地理数据库和远程规则不随本仓库分发。
3. 现有部署约定主配置 UID 为 `RPolessAI`，其扩展 UID 为 `sExtPolessAI`。扩展只匹配 `Poless-Local` 提供器及其本机 `http://127.0.0.1:17898/nodes.yaml` 地址，并要求已有 `Poless` 手选组。只复制本机订阅地址无法获得额外 20 个地区。脚本中的 `region` 是本机 SOCKS 路由标记，真正的 VPN 认证仍由官方客户端管理。
4. 既有布局使用 `%LOCALAPPDATA%\ClashAIGuard-Poless\Clash-Verge\Regions` 放置地区组件、`enabled` 标识及脚本。Verge 的启动脚本指向 `StartRegions.ps1`。主订阅和用户自定义配置需要单独备份，本仓库不会自动创建这些文件。
5. 切区会影响同一会话下的所有应用。部署完成后保持 PolessVPN 已登录、已连接并停在中文首页，可最小化。在 Verge 的“代理 → Poless”点击地区名称，等待核对后再重连。测速无法切区，未选地区可能显示超时。若地区一直无法核对，可先选 `PolessVPN` 跟随客户端，再检查客户端连接。

## 保护范围与隐私

- 指定地区时，客户端显示和出口归属都要与选择一致。切换期或核对失败时，地区入口可以等待或拒绝请求。区域校验依赖站点可达性与 IP 地理数据，无法保证上游 IP 不变。跟随模式不强制指定地区。
- 运行中的桥接程序使用本机 Verge 的控制信息访问命名管道，并观察 Poless 客户端日志中与连接变化相关的事件。切换时可关闭旧的跟随连接。地区检查经原代理访问 `chatgpt.com/cdn-cgi/trace`，必要时访问 `www.cloudflare.com/cdn-cgi/trace`。站点可见代理出口 IP，状态记录只保留地区、时间与运行信息。勿上传运行配置、日志或备份。
- 原部署将 Edge 两份配置的浏览器 DoH 和 QUIC 关闭，WebRTC 设为 `disable_non_proxied_udp`。这可能影响实时音视频。Windows 仍可存在其他 IPv6 路由，绕过系统代理的应用、独立 UDP 和自带 DNS 的程序需要单独验证。
- 运行任何安装或修复逻辑前应审阅源码和依赖。敏感文件只在使用者机器上处理。Git 忽略清单限制新文件范围，提交前仍需审查文件内容和暂存差异。

详见[验证结果和限制](docs/VALIDATION.md)。
