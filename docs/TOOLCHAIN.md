# 工具链与环境

最后核对：2026-12-22，本机 Windows。

## 基础环境

| 组件 | 版本 / 路径 | 用途 |
|---|---|---|
| Windows | NT 10.0.26300.0 | 本机开发环境 |
| Windows PowerShell | 5.1.26100.10248 | 本地 `.ps1`、CMD 载荷、04 工具 |
| Git | 2.56.1.windows.2，`C:\Program Files\Git\cmd\git.exe` | 提交、标签、推送 |
| Node.js | v24.21.0 | 03 扩展测试、05 离线测试、会话日志解码 |
| Python | 3.12.14，`D:\dsh\work\arc-venv\Scripts\python.exe` | 01 测试与构建 |
| .NET SDK | 8.0.428，`D:\dsh\work\dotnet\dotnet.exe` | 02 构建 |
| .NET Framework x64 csc | `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe` | 05 编译检查 |
| Microsoft Edge | 159.0.4402.72 | 03 CRX 打包与无头测试 |

## 仓库与工作目录

- 仓库：`D:\dsh\work\ArchivePassFinder`
- 远端：`https://github.com/d1zzyyyuki/vibecoding`
- 当前工作目录：`D:\dsh`
- DSH 数据目录：`C:\Users\22700\.dsh`
- 桌面交付目录：`C:\Users\22700\Desktop`
- 归档目录：`D:\Github`

## 各项目命令

### 01 ArchivePasswordFinder

```powershell
cd D:\dsh\work\ArchivePassFinder\01-ArchivePasswordFinder
& D:\dsh\work\arc-venv\Scripts\python.exe tests\test_smoke.py
& D:\dsh\work\arc-venv\Scripts\python.exe tests\test_capability.py
& D:\dsh\work\arc-venv\Scripts\python.exe tests\test_cuda.py
& D:\dsh\work\arc-venv\Scripts\python.exe tests\test_hashcat.py
```

依赖固定见 `requirements.txt`；hashcat 运行包由 `tools/get_hashcat.py` 下载并校验 SHA256。

### 02 DiskManager

```powershell
& D:\dsh\work\dotnet\dotnet.exe build 02-DiskManager\tests\DiskManager.Tests\DiskManager.Tests.csproj -c Release
& .\02-DiskManager\tests\DiskManager.Tests\bin\Release\net8.0\DiskManager.Tests.exe
```

### 03 HLTV-AdBlocker

```powershell
node 03-HLTV-AdBlocker\tests\test_extension.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File 03-HLTV-AdBlocker\tools\build_crx.ps1
```

测试启动 Edge 时固定带 `--no-proxy-server`，避免本机系统代理截获 fixture 请求。

### 04 DSH-SessionKiller

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File 04-DSH-SessionKiller\tools\build-cmd.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File 04-DSH-SessionKiller\tests\run-tests.ps1
```

### 05 PolessVergeBridge

```powershell
cd D:\dsh\work\ArchivePassFinder\05-PolessVergeBridge
node --test tests\regions.test.cjs
powershell -NoProfile -ExecutionPolicy Bypass -File tools\Build.ps1
```

`Build.ps1` 只做 5 个组件的编译检查，输出到被忽略的 `build\`；不要分发测试构建。

## CI

- `.github/workflows/ci.yml`
- 五个 job：01 Python、02 .NET 8、03 Edge/CDP、04 PowerShell、05 Node 离线测试与 .NET Framework 编译检查
- 发布前必须全绿；工作流状态以 GitHub Actions 为准。

## 会话日志解码

DSH 会话日志位于：

```text
C:\Users\22700\.dsh\sessions\<工作区目录>\<session-id>\session.v4.jsonl.zstd
```

2026-12-10 交接用的旧会话（`--D-dsh--\session-e5863773-696a-4df2-9be3-2855614f91a0`）日志已不在本机；2026-12-19 复核时 `.dsh\sessions` 只保留当天新会话。该旧日志的存档在交接包 `raw/` 内：压缩 9,710,541 字节，解码后 34,533,583 字节、8,719 行。

会话日志是多帧 zstd 首尾拼接，不能整文件一次解压。按魔数 `28 B5 2F FD` 切开，每帧分别调用 Node 的 `zlib.zstdDecompressSync`，再按顺序拼接。完整解码脚本见交接包 `raw/README.md`。
