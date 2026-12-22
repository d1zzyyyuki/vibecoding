# 工具链与环境

最后核对：2026-12-22，Windows 11 x64（NT 10.0.26300.0）。

## 基础环境

下表是 2026-12-22 在本机核对到的版本。命令假定 `git`、`node`、`python`、`dotnet` 已能从 `PATH`（或 01 的项目虚拟环境）调用；安装位置因机器而异，不固定盘符。如果某个工具不在 `PATH`，用本机对应的可执行文件替换命令开头的名字。

| 组件 | 版本 / 位置 | 用途 |
|---|---|---|
| Windows | 11 x64（NT 10.0.26300.0） | 本机开发环境 |
| Windows PowerShell | 5.1.26100.10248 | 本地 `.ps1`、CMD 载荷、04 工具；CI 的 `shell: powershell` 步骤 |
| Git | 2.56.1.windows.2 | 提交、标签、推送 |
| Node.js | v24.21.0 | 03 扩展测试、05 离线测试、会话日志解码 |
| Python | 3.12.14（虚拟环境） | 01 测试与构建 |
| .NET SDK | 8.0.428 | 02 构建 |
| .NET Framework x64 csc | 14.8（`%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe`） | 05 编译检查 |
| Microsoft Edge | 159.0.4402.72 | 03 CRX 打包与无头测试 |

CI 运行在 GitHub 的 `windows-latest` 上，工作流显式选择 Python 3.12、Node 24 和 .NET 8；.NET Framework csc 与 Edge 用 runner 自带版本。未写 `shell:` 的 `run` 步骤在 Windows 上默认用 PowerShell 7（`pwsh`）。

## 仓库与工作目录

- 仓库根目录：本仓库的检出目录；下文命令在根目录执行，或先 `cd` 到对应项目目录。
- 远端：`https://github.com/d1zzyyyuki/vibecoding`
- DSH 数据目录：默认 `%USERPROFILE%\.dsh`（可用 `DSH_HOME` 覆盖）。
- 桌面交付目录、归档目录：本机个人目录，不属于仓库，也不要提交。

## 各项目命令

### 01 ArchivePasswordFinder

在仓库根目录安装依赖，然后进入项目目录运行测试：

```powershell
python -m pip install -r 01-ArchivePasswordFinder\requirements.txt
cd 01-ArchivePasswordFinder
python tests\test_smoke.py
python tests\test_capability.py
python tests\test_cuda.py
python tests\test_hashcat.py
```

依赖版本固定见 `requirements.txt`；hashcat 运行包由 `tools/get_hashcat.py` 下载并校验 SHA256。

`test_cuda.py` 的模拟驱动用例需要 gcc（`tools/mock_nvcuda.c`），`test_hashcat.py` 需要先取得 hashcat 运行包且本机 hashcat 可用；条件不足时相关用例会跳过且不会让测试失败（退出码 0），跳过的用例不算通过。CI 的“下载 hashcat 运行包”和“安装 MinGW”是 `continue-on-error` 的可选步骤，所以 01 job 全绿只代表实际运行了的那部分用例通过。

### 02 DiskManager

```powershell
dotnet build 02-DiskManager\tests\DiskManager.Tests\DiskManager.Tests.csproj -c Release
.\02-DiskManager\tests\DiskManager.Tests\bin\Release\net8.0\DiskManager.Tests.exe
```

### 03 HLTV-AdBlocker

```powershell
node 03-HLTV-AdBlocker\tests\test_extension.mjs
node 03-HLTV-AdBlocker\tests\test_extension.mjs --static-only
node 03-HLTV-AdBlocker\tests\test_translation.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File 03-HLTV-AdBlocker\tools\build_crx.ps1
```

- 完整模式（默认）要求 Edge 存在并实际跑完浏览器用例：静态契约 12 + 翻译单元 41 + Edge 浏览器 26 = **79 项**（2026-12-22 第三轮复核修复后）。Edge 缺失、CDP 超时或浏览器用例失败都会非零退出；未执行的用例不计数为通过。
- 本地可显式 `--static-only` 或 `HLTV_TEST_STATIC_ONLY=1` 只跑静态契约与翻译单元：**53 通过、26 跳过**。跳过数会单独列出，CI 不使用静态模式。
- 只想单独跑 41 项翻译单元回归时，可执行 `node 03-HLTV-AdBlocker\tests\test_translation.mjs`（不启动 Edge，不访问真实网络）。
- CI 的 03 job 先用 PowerShell 检查 Edge 并写入 `EDGE_EXE`，再显式设置 `HLTV_TEST_REQUIRE_BROWSER=1` 运行完整模式。`EDGE_EXE` 也可手动指定 `msedge.exe`。
- 测试启动 Edge 时固定带 `--no-proxy-server`、`--host-resolver-rules=MAP hltv.org 127.0.0.1, MAP api.mymemory.translated.net 127.0.0.1`，并使用 `%TEMP%` 下的一次性 profile，不读取真实 Edge 用户资料、不改系统代理。CDP 的 `/json`、WebSocket 打开、每个请求和 fixture 等待都有超时。
- 测试不访问真实 MyMemory：翻译单元使用合成 fetch 替身、内存存储总线与本机回环 HTTP；浏览器 fixture 通过 CDP Fetch 域截获 MyMemory 请求并返回合成响应。浏览器 fixture 还会在同一隔离 profile 中打开第二个标签页，验证真实 `chrome.storage.onChanged` 下的开关/清缓存同步，第二个标签页的 MyMemory 请求也会被 CDP 拦截。

### 04 DSH-SessionKiller

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File 04-DSH-SessionKiller\tools\build-cmd.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File 04-DSH-SessionKiller\tests\run-tests.ps1
```

默认不是 dry-run：不设 `DSH_DRYRUN=1` 会实际移动会话数据并改写 `workspace.json`。测试只用 `tests\profile`、`tests\tmp` 下的假档案（含故障注入、继续/回滚与恢复冲突），不碰真实 `.dsh`。

### 05 PolessVergeBridge

使用 Node.js 24，在 `05-PolessVergeBridge` 目录、干净且尚未构建的源码树上依次执行，并逐步检查退出码：

```powershell
cd 05-PolessVergeBridge
node tools/audit.cjs --strict
node --test "tests/*.test.cjs"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools\Build.ps1
node tools/audit.cjs
```

`audit.cjs --strict` 核对源码允许清单和敏感信息，要求没有 `build\` 等未登记目录；`node --test "tests/*.test.cjs"` 运行全部 Node 测试；`Build.ps1` 只做 5 个组件的编译检查并运行 Windows 断言，输出到被忽略的 `build\check-*`，不会安装服务或修改系统代理；构建后的普通 `audit.cjs` 允许本地 `build\`。CI 的 `project05` 执行前三步；最后的构建后审计属于本地复核。最近一次离线验证的数字与限制见 `05-PolessVergeBridge/docs/VALIDATION.md`。

## CI

- 工作流：`.github/workflows/ci.yml`。
- 触发条件：`push` 仅 `main`，`pull_request`，以及 `workflow_dispatch`；完整说明见 `docs/RELEASE-PROCESS.md`。
- 五个 job：01 Python、02 .NET 8、03 Edge 预检 + 完整浏览器 fixture、04 PowerShell、05 Node 离线测试与 .NET Framework 编译检查。
- 发布前必须五个 job 全绿，状态以 GitHub Actions 为准；旧提交的绿色运行不能当作新提交的结果。
- 01 的可选依赖步骤可能失败，相关用例可能跳过；跳过的用例不计为已验证。详见 `docs/RELEASE-PROCESS.md`。

## 会话日志解码

DSH 会话日志默认位于（`DSH_HOME` 可覆盖）：

```text
%USERPROFILE%\.dsh\sessions\<工作区目录>\<session-id>\session.v4.jsonl.zstd
```

2026-12-10 交接用的旧会话日志已不在本机；2026-12-19 复核时 `.dsh\sessions` 只保留当天新会话。该旧日志的存档在交接包 `raw/` 内：压缩 9,710,541 字节，解码后 34,533,583 字节、8,719 行。

会话日志是多帧 zstd 首尾拼接，不能整文件一次解压。按魔数 `28 B5 2F FD` 切开，每帧分别调用 Node 的 `zlib.zstdDecompressSync`，再按顺序拼接。完整解码脚本见交接包 `raw/README.md`。
