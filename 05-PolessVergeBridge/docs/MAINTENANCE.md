# 维护与适配

## 版本和边界

适配对象为 Windows x64、PolessVPN 2.0.0 中文版、[Clash Verge Rev 2.5.10](https://github.com/clash-verge-rev/clash-verge-rev/releases/tag/v2.5.10)、Verge Mihomo v1.19.33、Node.js 24。客户端和内核单独安装。进程哈希、窗口控件、配置格式和命名管道均有版本约束。其他版本需先复核源码和测试，勿移除验证强行兼容。

本项目保留原部署使用的 [Clash AI Guard 固定提交](https://github.com/EPower233/clash-ai-guard/tree/9461a2c63b0887cfc7e1aec2e09f17fe443acdfb)。该版本中 DNS 组指向其他组。上游后续模板有策略组和规则变化，当前生成器会拒绝不同字节的输入。维护者可单独评估新版变更，再同时更新生成器、验证和测试。上游模板、客户端、Geo 数据库和远程规则不在分发包内。

## 本地复现

先按 [README](../README.md) 做离线测试。自行检查并准备固定提交中的 `Combined-Profile.template.yaml` 与 `Safe-Direct.template.yaml`，保留原始字节和 LF 换行。以下示例假定模板放在项目以外的相邻目录。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools\Build.ps1 -TemplateDirectory ..\ai-guard-templates
```

脚本先验证两个源文件，再核对 5 个生成结果的 SHA-256。输出写入新的 `build/local-*` 文件夹。需要单独生成配置时可执行下列命令，目标目录必须尚不存在。

```powershell
node tools/prepare-profiles.cjs ..\ai-guard-templates ..\local-profiles
```

| 生成结果 | 适用范围 |
| --- | --- |
| `Poless-Clash.yaml` | 完整本机订阅，内嵌至 PolessSubscription，以本机 HTTP 提供器动态更新 |
| `Poless-Guard.yaml` | 仅使用固定本机 17899 转发的备用组合配置 |
| `LSafeLocal.yaml` | Verge 的离线安全直连，使用本机已存在的规则文件 |
| `combined.tmpl.yaml` | 兼容旧独立守护程序，运行时只替换已验证的 Poless 监听端口 |
| `safe-direct.yaml` | 退出后的离线备用配置。依赖单独准备的本地规则文件和地理数据库 |

前两份组合配置的远程规则源由内核经其他组更新。VPN 未连接且缺少缓存时，初次加载可能失败。离线备用不请求远程规则，依赖 `data/ruleset` 中的本地文件。保留所需文件及来源信息，更新时先在隔离目录验证。生成目录包含本地运行材料，不能提交或作为公开二进制发布。

## 组件和原部署布局

以下映射用于维护已配置好的用户态环境。程序不会从源码目录自动复制到 AppData。只复制若干 EXE 无法完成全新安装。

| 位置 | 内容 |
| --- | --- |
| `%LOCALAPPDATA%\ClashAIGuard-Poless` | PolessGuard、`Check.ps1`、`Windows-Proxy.ps1`、`edge-settings.cjs`、`WebRTC-Check.ps1` 和 `Edge-Google-Check.cmd` |
| 上述根目录的 `bin`、`data`、`tests` | 独立备用内核、离线模板及规则缓存、`ice-test.cjs` 本地测试页 |
| 根目录下的 `Clash-Verge` | PolessVerge、PolessSubscription、订阅 YAML、`Follow.cjs`、`verify-verge.cjs`、`dns-probe.cjs`、`edge-google.cjs`、`Shortcuts.ps1`、`Manage.ps1` 和 `Verge-2.5.10` 客户端目录 |
| `Clash-Verge\Regions` | 地区源码、PolessPanel、RegionHost、`verge-api.cjs` 和可选 `enabled` 标识 |
| `%APPDATA%\io.github.clash-verge-rev.clash-verge-rev` | 已初始化的 Verge 用户目录，包括 `profiles.yaml`、`profiles`、独立的 `ruleset`、`proxy_providers` 和 Geo 数据 |

- 主订阅 UID 为 `RPolessAI`，文件名为 `RPolessAI.yaml`。绑定的远程地址必须是本机完整订阅。安全直连 UID 为 `LSafeLocal`。请勿把个人配置或命名管道凭据放入仓库。
- `regions/profile-extension.cjs` 生成 `sExtPolessAI.js`，通过主订阅专属脚本绑定。只为指定的本机提供器添加地区入口。固定的 `region` 字符串是地区转发协议标记。VPN 授权始终由原客户端负责。
- PolessVerge 负责启动地区进程，Verge 的 `startup_script` 可为空。`region-mode.cjs` 是旧部署的兼容修复入口，依赖旧扩展备份和版本校验。缺少这些材料时停止操作。
- `BridgePins.g.cs` 来自同一次构建的订阅程序、地区宿主与备用程序摘要。`BridgeProfiles.g.cs` 固定备用配置。升级应成套部署并复核应用与内核的固定摘要。现有启动器的 `--validate` 只做文件检查和 Mihomo 配置预检。
- 登录启动文件夹中只需一个 **Clash AI Guard (PolessVPN)** 快捷方式，目标为 `PolessVerge.exe`，工作目录为其所在目录，不带参数。桌面入口使用同一目标和 `--open`。PolessVPN 由用户手动连接。
- 冷启动时只更新三个已知选项，`enable_silent_start` 为真，`enable_auto_launch` 和 `auto_check_update` 为假。请定期手动评估软件更新。规则和订阅更新独立保留。
- Windows 代理只接管兼容的当前用户设置，保留其他活动代理、PAC 和自动检测。Edge 配置工具以字段为单位备份，只在浏览器正常关闭后应用或还原。新建资料需要另行检查。

## 可选检查

以下命令只适用于已经完成本机配置的维护者，不能在普通 CI 中执行。

```powershell
powershell.exe -NoProfile -File windows\Shortcuts.ps1
powershell.exe -NoProfile -File windows\Check.ps1
node windows\Follow.cjs --check
node windows/edge-settings.cjs check
node windows/test-edge-dualstack.cjs --run
```

`Follow.cjs` 默认只读；要切回跟随并刷新本机提供器必须显式使用 `--apply`。旧的无参数 `Follow.cmd` 会变成只读检查并提示迁移，不会再自动改选择。

快捷方式脚本默认只检查。显式传入 `-CreateMissing` 后，现有用户目录必须通过预检，才会补建缺失的入口。它不会覆盖其他目标或修改 Windows 已禁用的启动项。双栈检查只复制网络字段到临时 Edge 资料，测试网页和 STUN 接收端都在本机。能力不足、对照组没有数据包或检测未完成时不能判定为通过。

明确需要访问外网时，`Check.ps1 -Network` 经已验证的代理入口请求 Google、gstatic、ChatGPT 和 Claude。`node windows/edge-google.cjs --run` 会用隔离 Edge 资料打开 Google 首页，检查 HTML、HTTP CONNECT、浏览器 DNS 事务与 QUIC。隔离资料不含已登录标签或个人扩展，结束后移除。请勿公开浏览器原始网络日志。

## 可选内核实验

`tools/core-lab.cjs` 接受已核对过的稳定内核、通过校验的 5 份配置输出目录以及含公开规则缓存的目录。实验复制固定文件名的数据库和规则，使用独立工作目录、随机回环端口和独立命名管道。配置中的远程规则改为本地文件，DNS 使用拒绝响应。模拟 SOCKS 接收端只返回测试标识，不向外转发。

```powershell
node tools/core-lab.cjs --run ..\verified-core\verge-mihomo.exe ..\local-profiles ..\public-assets
```

## 回滚与提交

先保存本机原程序、校验值、订阅、规则和仅需修改的设置。更新失败时应按本地记录恢复同一版本的程序与校验值，避免用旧文件整目录覆盖其他应用的当前设置。还原代理和 Edge 字段会取消对应保护。既有部署若提供受控还原入口，应先预览再执行。

只从干净源码树提交，依次检查 `node tools/audit.cjs --strict`、测试、编译、`git diff --cached --check` 和实际暂存差异。默认审计允许本地 `build` 和独立仓库的 `.git` 目录。严格模式拒绝额外目录。扫描规则只覆盖常见敏感内容，仍需人工复核。
