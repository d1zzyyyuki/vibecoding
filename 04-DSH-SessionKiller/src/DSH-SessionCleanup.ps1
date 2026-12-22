# ============================================================
# DeepSeek Harness 会话清理器
#   - 列出全部对话（含侧栏里看不到的子代理会话）
#   - 选择编号后彻底删除：会话日志 + 投影缓存 + 工作区索引登记
#   - 删除前先移入 %USERPROFILE%\.dsh\trash\<时间戳>\ ，可随时恢复
#   - 关闭 DSH：外部没有优雅退出接口（点窗口关闭只会缩到托盘），确认后直接结束进程
#
# 直接运行： powershell -NoProfile -ExecutionPolicy Bypass -File DSH-SessionCleanup.ps1
# 环境变量（一般不用改）：
#   DSH_PROFILE_ROOT     覆盖 DSH 数据目录，默认 %USERPROFILE%\.dsh
#   DSH_SKIP_APP_CHECK=1 跳过"DSH 是否在运行"的检查（自动化测试用）
#   DSH_NO_PAUSE=1       结束后不等待回车
#   DSH_DRYRUN=1         只预览删除项，不关闭 DSH、不改磁盘
# ============================================================

$ErrorActionPreference = 'Stop'

$script:ProfileRoot = $env:DSH_PROFILE_ROOT
if ([string]::IsNullOrWhiteSpace($script:ProfileRoot)) {
    $script:ProfileRoot = Join-Path $env:USERPROFILE '.dsh'
}
$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$script:AppWasRunning = $false
$script:AppExe = ''
$script:AppProcessNames = @('DeepSeek Harness')
# 按名字找不到时，是否再按映像路径兜底扫一遍。生产环境开着（防改名），
# 测试/嵌入场景可关掉，否则杀掉测试进程后会误把真正的 DSH 当成"残留进程"。
$script:AppPathFallback = $true

# ------------------------------------------------------------
# 通用小工具
# ------------------------------------------------------------

# 安全地按路径取嵌套属性，任何一层缺失都返回 $null
function Get-Val {
    param($Object, [string[]]$Path)
    $cur = $Object
    foreach ($key in $Path) {
        if ($null -eq $cur) { return $null }
        if ($cur -is [System.Collections.IDictionary]) {
            if (-not $cur.Contains($key)) { return $null }
            $cur = $cur[$key]
            continue
        }
        $prop = $cur.PSObject.Properties[$key]
        if ($null -eq $prop) { return $null }
        $cur = $prop.Value
    }
    return $cur
}

# 同时给 OrderedDictionary（新建清单）和 PSCustomObject（读回的清单）赋属性
function Set-ObjectProperty {
    param($Object, [string]$Name, $Value)
    if ($null -eq $Object) { return }
    if ($Object -is [System.Collections.IDictionary]) { $Object[$Name] = $Value; return }
    $prop = $Object.PSObject.Properties[$Name]
    if ($null -eq $prop) {
        $Object | Add-Member -NotePropertyName $Name -NotePropertyValue $Value
    } else {
        $prop.Value = $Value
    }
}

# 中文字符按 2 列宽计算，用于对齐表格
function Get-DisplayWidth {
    param([string]$Text)
    $w = 0
    if ([string]::IsNullOrEmpty($Text)) { return 0 }
    foreach ($ch in $Text.ToCharArray()) {
        $code = [int]$ch
        if (($code -ge 0x1100 -and $code -le 0x115F) -or
            ($code -ge 0x2E80 -and $code -le 0xA4CF) -or
            ($code -ge 0xAC00 -and $code -le 0xD7A3) -or
            ($code -ge 0xF900 -and $code -le 0xFAFF) -or
            ($code -ge 0xFE30 -and $code -le 0xFE6F) -or
            ($code -ge 0xFF00 -and $code -le 0xFF60) -or
            ($code -ge 0xFFE0 -and $code -le 0xFFE6)) { $w += 2 } else { $w += 1 }
    }
    return $w
}

# 截断并补空格到指定显示宽度
function Format-Cell {
    param([string]$Text, [int]$Width)
    if ($null -eq $Text) { $Text = '' }
    $Text = ($Text -replace '[\r\n\t]+', ' ')
    $sb = New-Object System.Text.StringBuilder
    $w = 0
    foreach ($ch in $Text.ToCharArray()) {
        $cw = Get-DisplayWidth -Text ([string]$ch)
        if ($w + $cw -gt $Width) { break }
        [void]$sb.Append($ch)
        $w += $cw
    }
    return ($sb.ToString() + (' ' * ($Width - $w)))
}

function Format-Size {
    param([double]$Bytes)
    if ($Bytes -le 0) { return '—' }
    if ($Bytes -ge 1MB) { return ('{0:N1} MB' -f ($Bytes / 1MB)) }
    if ($Bytes -ge 1KB) { return ('{0:N0} KB' -f ($Bytes / 1KB)) }
    return ('{0:N0} B' -f $Bytes)
}

function Read-JsonFile {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    $raw = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
    if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
    return ($raw | ConvertFrom-Json)
}

function Write-JsonFile {
    param([string]$Path, $Value, [int]$Depth = 20)
    $json = $Value | ConvertTo-Json -Depth $Depth
    [System.IO.File]::WriteAllText($Path, $json, $script:Utf8NoBom)
}

function Get-ConsoleWidth {
    try {
        $w = $Host.UI.RawUI.WindowSize.Width
        if ($w -ge 60) { return $w }
    } catch { }
    return 110
}

function Wait-Exit {
    if ($env:DSH_NO_PAUSE -eq '1') { return }
    Write-Host ''
    try { Read-Host '按回车键关闭窗口' | Out-Null } catch { }
}

# ------------------------------------------------------------
# DSH 进程处理
# ------------------------------------------------------------
# 为什么不能"温和关闭"：DSH 桌面端在 Electron 主进程里把窗口 close 事件拦掉了
# （window.on('close') -> event.preventDefault() -> 隐藏到托盘），所以从外部发
# WM_CLOSE（Process.CloseMainWindow、点窗口的 X）永远只是把窗口缩到托盘，进程照旧跑。
# 官方能让进程退出的入口只有托盘菜单的"退出"（还要过一道确认框），外部没有 IPC 或
# 命令行退出开关。因此本工具在用户确认后直接结束进程（等同任务管理器"结束任务"）。

function Find-DshAppExe {
    # 不写死用户名/安装路径；先看当前进程的映像路径，再查常见安装位置。
    foreach ($p in @(Get-DshProcesses)) {
        try {
            if ($p.Path) { return $p.Path }
        } catch { }
    }
    $candidates = @()
    if ($env:LOCALAPPDATA) {
        $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\DeepSeek Harness.exe')
    }
    if ($env:ProgramFiles) {
        $candidates += (Join-Path $env:ProgramFiles 'DeepSeek Harness\DeepSeek Harness.exe')
    }
    if (${env:ProgramFiles(x86)}) {
        $candidates += (Join-Path ${env:ProgramFiles(x86)} 'DeepSeek Harness\DeepSeek Harness.exe')
    }
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate) { return $candidate }
    }
    return ''
}

function Get-SafeChildPath {
    # 只允许把操作限制在 Root 下面；拒绝 .. 或绝对路径逃逸。
    param([string]$Root, [string]$Relative)
    if ([string]::IsNullOrWhiteSpace($Relative)) { throw '空路径' }
    $rootFull = [IO.Path]::GetFullPath($Root).TrimEnd('\')
    $candidate = [IO.Path]::GetFullPath((Join-Path $rootFull $Relative))
    if (-not ($candidate -eq $rootFull -or
              $candidate.StartsWith($rootFull + '\', [StringComparison]::OrdinalIgnoreCase))) {
        throw ('路径越界：' + $Relative)
    }
    return $candidate
}

function Get-DshProcesses {
    # 按进程名取 + 按映像路径兜底：DSH 主进程和它的 Electron 子进程同名，
    # 将来若改名，路径匹配还能找到。任何异常都当"没找到"，不打断主流程。
    $found = @{}
    try {
        foreach ($procName in $script:AppProcessNames) {
            foreach ($p in @(Get-Process -Name $procName -ErrorAction SilentlyContinue)) {
                $found[$p.Id] = $p
            }
        }
    } catch { }
    if ($script:AppPathFallback -and $found.Count -eq 0) {
        try {
            foreach ($p in @(Get-Process -ErrorAction SilentlyContinue)) {
                try {
                    $path = $p.Path
                    if ($path -and ($path -eq $script:AppExe -or $path -like '*\DeepSeek Harness*.exe')) { $found[$p.Id] = $p }
                } catch { }
            }
        } catch { }
    }
    return @($found.Values)
}

function Write-CloseLog {
    param([string]$Text)
    if (-not $script:CloseLogPath) { return }
    try {
        [System.IO.File]::AppendAllText($script:CloseLogPath,
            ('[{0}] {1}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss.fff'), $Text) + "`n",
            $script:Utf8NoBom)
    } catch { }
}

# Get-Process 会把"正在退出"的进程也列出来，所以连续两次都为空才认为真的退干净
function Wait-DshProcessesGone {
    param([int]$TimeoutSeconds = 20)
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    $emptySeen = 0
    while ((Get-Date) -lt $deadline) {
        if ((Get-DshProcesses).Count -eq 0) {
            $emptySeen++
            if ($emptySeen -ge 2) { return $true }
        } else {
            $emptySeen = 0
        }
        Start-Sleep -Milliseconds 250
    }
    return ((Get-DshProcesses).Count -eq 0)
}

# 结束 DSH 全部进程：只对枚举到的精确 PID 用 Stop-Process -Force，
# 不杀"进程树"（taskkill /T），避免误伤 DSH 自己的子进程和正在运行本工具的宿主进程。
function Stop-DshProcesses {
    param($Procs, [switch]$DryRun)

    $script:CloseLogPath = Join-Path $env:TEMP 'dsh-cleanup-closeapp.log'
    $dry = $DryRun -or ($env:DSH_APP_CLOSE_DRYRUN -eq '1')
    $ids = @($Procs | ForEach-Object { $_.Id })
    Write-CloseLog (('需要结束 DSH，PID：' + ($ids -join ', ')) + $(if ($dry) { '（dry-run）' } else { '' }))

    if ($dry) {
        Write-Host ''
        Write-Host ('  [dry-run] 将结束这些 PID（未实际执行）：{0}' -f ($ids -join ', ')) -ForegroundColor Yellow
        return $true
    }

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    Write-Host ''
    Write-Host ('  正在结束 DSH 进程（{0} 个）：{1}' -f $Procs.Count, ($ids -join ', ')) -ForegroundColor Gray

    for ($round = 1; $round -le 3; $round++) {
        # 先杀有窗口的主进程（Electron 主进程），它会带走自己的子进程；
        # 反过来先杀宿主会让桌面壳以为后端挂了而尝试重启。
        $alive = @(Get-DshProcesses | Sort-Object @{ Expression = { if ($_.MainWindowHandle -ne 0) { 0 } else { 1 } } })
        if ($alive.Count -eq 0) { break }

        foreach ($p in $alive) {
            try { Stop-Process -Id $p.Id -Force -ErrorAction Stop } catch { }
        }
        Write-CloseLog ('第 {0} 轮 Stop-Process，目标 {1} 个进程' -f $round, $alive.Count)
        if (Wait-DshProcessesGone -TimeoutSeconds 5) {
            Write-Host ('  已结束 DSH（用时 {0:N1} 秒）。' -f $sw.Elapsed.TotalSeconds) -ForegroundColor Green
            Write-CloseLog ('Stop-Process 成功，用时 {0:N1}s' -f $sw.Elapsed.TotalSeconds)
            return $true
        }

        # 兜底：taskkill /F /PID（刻意不带 /T，只结束这一个进程）
        foreach ($p in @(Get-DshProcesses)) {
            try { & cmd.exe /c "taskkill /F /PID $($p.Id) >nul 2>&1" | Out-Null } catch { }
        }
        Write-CloseLog ('第 {0} 轮 taskkill 兜底' -f $round)
        if (Wait-DshProcessesGone -TimeoutSeconds 4) {
            Write-Host ('  已结束 DSH（用时 {0:N1} 秒）。' -f $sw.Elapsed.TotalSeconds) -ForegroundColor Green
            Write-CloseLog ('taskkill 成功，用时 {0:N1}s' -f $sw.Elapsed.TotalSeconds)
            return $true
        }
    }

    $left = @(Get-DshProcesses)
    if ($left.Count -eq 0) {
        Write-Host ('  已结束 DSH（用时 {0:N1} 秒）。' -f $sw.Elapsed.TotalSeconds) -ForegroundColor Green
        return $true
    }

    Write-Host ('  仍有 {0} 个进程没退出：{1}' -f $left.Count, (($left | ForEach-Object { $_.Id }) -join ', ')) -ForegroundColor Red
    Write-CloseLog ('失败，剩余 PID：' + (($left | ForEach-Object { $_.Id }) -join ', '))
    if ($script:CloseLogPath) {
        Write-Host ('  详细日志：{0}' -f $script:CloseLogPath) -ForegroundColor DarkGray
    }
    return $false
}

# 走第二方案：用户自己在托盘里点"退出"，工具等它退干净
function Wait-DshManualExit {
    Write-Host ''
    Write-Host '  请右键任务栏托盘里的 DSH 图标 → 退出（如果弹确认框，点"退出"）。' -ForegroundColor Cyan
    Write-Host '  工具在等它退出，最多 90 秒（可随时 Ctrl+C 放弃）。' -ForegroundColor DarkGray
    $deadline = (Get-Date).AddSeconds(90)
    $lastNote = -1
    while ((Get-Date) -lt $deadline) {
        if ((Get-DshProcesses).Count -eq 0) {
            Write-Host '  DSH 已退出。' -ForegroundColor Green
            return $true
        }
        $leftSec = [int]($deadline - (Get-Date)).TotalSeconds
        if ($lastNote -lt 0 -or ($lastNote - $leftSec) -ge 10) {
            Write-Host ('    等待中… 还剩 {0} 秒' -f $leftSec) -ForegroundColor DarkGray
            $lastNote = $leftSec
        }
        Start-Sleep -Milliseconds 500
    }
    Write-Host '  等待超时，DSH 仍在运行。' -ForegroundColor Red
    return $false
}

# 数据文件能否独占打开：能打开说明 DSH 不再占着它
function Test-DataUnlocked {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $true }
    try {
        $fs = [System.IO.File]::Open($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        $fs.Close()
        return $true
    } catch {
        return $false
    }
}

# 返回 $true 表示可以安全修改磁盘数据
function Confirm-AppClosed {
    if ($env:DSH_SKIP_APP_CHECK -eq '1') { return $true }

    $procs = @(Get-DshProcesses)
    if ($procs.Count -eq 0) { return $true }

    $script:AppWasRunning = $true
    foreach ($p in $procs) {
        try {
            if ($p.Path) { $script:AppExe = $p.Path; break }
        } catch { }
    }
    if (-not $script:AppExe) { $script:AppExe = Find-DshAppExe }

    Write-Host ''
    Write-Host ('  注意：DeepSeek Harness 正在运行（{0} 个进程，PID: {1}）。' -f $procs.Count, (($procs | ForEach-Object { $_.Id }) -join ', ')) -ForegroundColor Yellow
    Write-Host '  它的窗口点"关闭"只是缩到托盘，进程不会退出，所以本工具要让它彻底结束。' -ForegroundColor Yellow
    Write-Host '  正在生成的回答会丢失 —— 请先等本轮跑完再用本工具。' -ForegroundColor DarkYellow
    Write-Host ''
    $ans = Read-Host '  y = 由本工具结束 DSH 进程并继续（推荐）    m = 我自己从托盘退出（工具等你）    其他键 = 退出本工具'

    $closed = $false
    if ($ans -match '^\s*[yY]') {
        $closed = Stop-DshProcesses -Procs $procs
        if (-not $closed) {
            Write-Host ''
            Write-Host '  自动结束没成功，你可以从托盘手动退出 DSH 后重跑本工具。' -ForegroundColor Red
            return $false
        }
    } elseif ($ans -match '^\s*[mM]') {
        $closed = Wait-DshManualExit
        if (-not $closed) { return $false }
    } else {
        return $false
    }

    # 进程退出后还要确认它没被自动拉起、数据文件也没被占着
    Start-Sleep -Milliseconds 600
    $again = @(Get-DshProcesses)
    if ($again.Count -gt 0) {
        Write-Host ('  警告：DSH 又启动了（PID: {0}），已中止操作，磁盘没有被改动。' -f (($again | ForEach-Object { $_.Id }) -join ', ')) -ForegroundColor Red
        return $false
    }
    $wsPath = Join-Path $script:ProfileRoot 'storages\workspace.json'
    $wait = (Get-Date).AddSeconds(10)
    while ((Get-Date) -lt $wait -and -not (Test-DataUnlocked -Path $wsPath)) {
        Start-Sleep -Milliseconds 250
    }
    if (-not (Test-DataUnlocked -Path $wsPath)) {
        Write-Host '  警告：workspace.json 仍被占用，已中止操作，磁盘没有被改动。' -ForegroundColor Red
        return $false
    }

    Write-Host '  DSH 已完全退出，可以安全修改数据。' -ForegroundColor Green
    return $true
}

# ------------------------------------------------------------
# 会话目录扫描
# ------------------------------------------------------------
function New-SessionRow {
    param([string]$Id)
    return [pscustomobject]@{
        Id           = $Id
        Title        = ''
        WorkspaceIds = New-Object System.Collections.ArrayList
        Workspace    = ''
        Dir          = ''
        RelDir       = ''
        CacheFile    = ''
        RelCache     = ''
        SizeBytes    = [double]0
        LastAt       = $null
        Archived     = $false
        Pinned       = $false
        InWorkspace  = $false
    }
}

function Get-SessionCatalog {
    param([string]$Root, $WorkspaceState)

    $sessionRoot = Join-Path $Root 'sessions'
    $cacheDir    = Join-Path $Root 'storages\session_projcache\sessions'
    $catalog     = @{}
    $wsByKey     = @{}

    if ($WorkspaceState) {
        foreach ($wpProp in $WorkspaceState.tables.workspaces.PSObject.Properties) {
            $wsByKey[$wpProp.Name] = $wpProp.Value
            $ids = @(Get-Val $wpProp.Value @('sessionIds'))
            foreach ($sid in $ids) {
                if ([string]::IsNullOrWhiteSpace($sid)) { continue }
                if (-not $catalog.ContainsKey($sid)) { $catalog[$sid] = New-SessionRow -Id $sid }
                [void]$catalog[$sid].WorkspaceIds.Add($wpProp.Name)
            }
        }
    }

    if (Test-Path -LiteralPath $sessionRoot) {
        foreach ($wsDir in Get-ChildItem -LiteralPath $sessionRoot -Directory -ErrorAction SilentlyContinue) {
            foreach ($sDir in Get-ChildItem -LiteralPath $wsDir.FullName -Directory -ErrorAction SilentlyContinue) {
                $sid = $sDir.Name
                if (-not $catalog.ContainsKey($sid)) { $catalog[$sid] = New-SessionRow -Id $sid }
                $catalog[$sid].Dir = $sDir.FullName
                $catalog[$sid].RelDir = 'sessions\' + $wsDir.Name + '\' + $sid
            }
        }
    }

    if (Test-Path -LiteralPath $cacheDir) {
        foreach ($f in Get-ChildItem -LiteralPath $cacheDir -Filter '*.json' -File -ErrorAction SilentlyContinue) {
            $sid = [System.IO.Path]::GetFileNameWithoutExtension($f.Name)
            if (-not $catalog.ContainsKey($sid)) { $catalog[$sid] = New-SessionRow -Id $sid }
            $catalog[$sid].CacheFile = $f.FullName
            $catalog[$sid].RelCache = 'storages\session_projcache\sessions\' + $f.Name
        }
    }

    $archived = @()
    $pinned   = @()
    if ($WorkspaceState) {
        $archived = @(Get-Val $WorkspaceState @('global', 'archivedSessionIds'))
        $pinned   = @(Get-Val $WorkspaceState @('global', 'pinnedSessionIds'))
    }

    foreach ($row in $catalog.Values) {
        $row.InWorkspace = ($row.WorkspaceIds.Count -gt 0)
        $row.Archived = ($archived -contains $row.Id)
        $row.Pinned   = ($pinned -contains $row.Id)

        if ($row.CacheFile) {
            $rec = $null
            try { $rec = Read-JsonFile -Path $row.CacheFile } catch { $rec = $null }
            if ($rec) {
                $title = Get-Val $rec @('record', 'rows', 'title', 'val')
                if (-not $title) {
                    $turns = @(Get-Val $rec @('record', 'rows', 'turnOutline', 'val', 'turns'))
                    if ($turns.Count -gt 0) { $title = $turns[0].prompt }
                }
                if ($title) { $row.Title = (([string]$title) -replace '\s+', ' ').Trim() }

                $lastMs = Get-Val $rec @('record', 'rows', 'sessionListMetadata', 'val', 'lastPromptAt')
                if (-not $lastMs) { $lastMs = Get-Val $rec @('record', 'identity', 'createdAt') }
                if ($lastMs) {
                    try {
                        # 统一存成本地 DateTime，避免 DateTimeOffset 与 DateTime 混排时比较报错
                        $row.LastAt = [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$lastMs).LocalDateTime
                    } catch { }
                }
            }
        }

        if ($row.Dir -and (Test-Path -LiteralPath $row.Dir)) {
            $sum = Get-ChildItem -LiteralPath $row.Dir -Recurse -File -ErrorAction SilentlyContinue |
                Measure-Object -Property Length -Sum
            if ($sum.Sum) { $row.SizeBytes = [double]$sum.Sum }
            if (-not $row.LastAt) {
                try { $row.LastAt = (Get-Item -LiteralPath $row.Dir).LastWriteTime } catch { }
            }
        }

        if ($row.WorkspaceIds.Count -gt 0) {
            $names = @()
            foreach ($wid in $row.WorkspaceIds) {
                $wt = Get-Val $wsByKey[$wid] @('title')
                $wp = Get-Val $wsByKey[$wid] @('path')
                if ($wt) { $names += [string]$wt }
                elseif ($wp) { $names += [string]$wp }
                else { $names += '工作区' }
            }
            $row.Workspace = ($names -join '+')
        }

        if (-not $row.Title) {
            if (-not $row.Dir -and -not $row.CacheFile) { $row.Title = '(空壳登记，无数据文件)' }
            else { $row.Title = '(无标题对话)' }
        }
    }

    $list = @($catalog.Values)
    $sorted = $list | Sort-Object -Property @{
        Expression = { if ($_.LastAt) { $_.LastAt } else { [datetime]::MinValue } }
        Descending = $true
    }, @{ Expression = { $_.Title }; Descending = $false }
    return @($sorted)
}

function Get-RowStatus {
    param($Row)
    $tags = @()
    if ($Row.Archived) { $tags += '归档' }
    if ($Row.Pinned) { $tags += '置顶' }
    if (-not $Row.InWorkspace) { $tags += '隐藏' }
    return ($tags -join '/')
}

function Show-SessionCatalog {
    param($Rows, [int]$TotalWidth)

    $idxW = 4; $timeW = 15; $sizeW = 8; $wsW = 13; $stW = 7; $gap = 1
    $titleW = $TotalWidth - ($idxW + $timeW + $sizeW + $wsW + $stW + 6 + ($gap * 5))
    if ($titleW -lt 20) { $titleW = 20 }

    $sep = ' ' * $gap
    $head = ('{0}{1}{2}{3}{4}{5}{6}{7}{8}{9}{10}' -f
        (Format-Cell '编号' $idxW), $sep,
        (Format-Cell '最近活动' $timeW), $sep,
        (Format-Cell '大小' $sizeW), $sep,
        (Format-Cell '工作区' $wsW), $sep,
        (Format-Cell '状态' $stW), $sep,
        (Format-Cell '对话标题' $titleW))
    Write-Host '  ' -NoNewline
    Write-Host $head -ForegroundColor Cyan
    Write-Host ('  ' + ('-' * ($TotalWidth - 2))) -ForegroundColor DarkGray

    $i = 0
    foreach ($row in $Rows) {
        $i++
        $when = '—'
        if ($row.LastAt) {
            $lt = $row.LastAt
            if ($lt -is [System.DateTimeOffset]) { $lt = $lt.LocalDateTime }
            if ($lt.Year -eq (Get-Date).Year) { $when = $lt.ToString('MM-dd HH:mm') }
            else { $when = $lt.ToString('yyyy-MM-dd') }
        }
        $line = '{0}{1}{2}{3}{4}{5}{6}{7}{8}{9}{10}' -f
            (Format-Cell ($i.ToString().PadLeft($idxW - 2)) $idxW), $sep,
            (Format-Cell $when $timeW), $sep,
            (Format-Cell (Format-Size $row.SizeBytes) $sizeW), $sep,
            (Format-Cell $row.Workspace $wsW), $sep,
            (Format-Cell (Get-RowStatus $row) $stW), $sep,
            (Format-Cell $row.Title $titleW)
        Write-Host '  ' -NoNewline
        if ($row.Archived) { Write-Host $line -ForegroundColor DarkGray }
        elseif (-not $row.InWorkspace) { Write-Host $line -ForegroundColor DarkGray }
        else { Write-Host $line }
    }
}

# ------------------------------------------------------------
# 选择解析
# ------------------------------------------------------------
function ConvertTo-Selection {
    param([string]$Text, [int]$Max)
    if ([string]::IsNullOrWhiteSpace($Text)) { return $null }
    $norm = $Text -replace '，', ',' -replace '、', ',' -replace '；', ',' -replace ';', ','
    $norm = $norm -replace '\s+', ','
    $picked = New-Object System.Collections.Generic.List[int]
    foreach ($tok in $norm.Split(',', [System.StringSplitOptions]::RemoveEmptyEntries)) {
        if ($tok -match '^(\d+)-(\d+)$') {
            $a = [int]$Matches[1]; $b = [int]$Matches[2]
            if ($a -gt $b) { $t = $a; $a = $b; $b = $t }
            if ($a -lt 1 -or $b -gt $Max) { return $null }
            for ($k = $a; $k -le $b; $k++) { if (-not $picked.Contains($k)) { $picked.Add($k) } }
        } elseif ($tok -match '^\d+$') {
            $n = [int]$tok
            if ($n -lt 1 -or $n -gt $Max) { return $null }
            if (-not $picked.Contains($n)) { $picked.Add($n) }
        } else {
            return $null
        }
    }
    if ($picked.Count -eq 0) { return $null }
    return @($picked | Sort-Object)
}

# ------------------------------------------------------------
# 批次清单 / 工作区索引的小工具
# ------------------------------------------------------------

# 原子写批次清单：写 .tmp → 重新解析校验 → 替换 manifest.json。
function Save-BatchManifest {
    param([string]$Path, $Manifest)
    Set-ObjectProperty $Manifest 'updatedAt' ((Get-Date).ToString('o'))
    $tmp = $Path + '.tmp'
    try {
        Write-JsonFile -Path $tmp -Value $Manifest -Depth 12
        $check = Read-JsonFile -Path $tmp
        if (-not $check -or @($check.items).Count -ne @($Manifest.items).Count) {
            throw '批次清单写回校验失败'
        }
        Move-Item -LiteralPath $tmp -Destination $Path -Force
    } finally {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
    }
}

# 原子写工作区索引（先写 .tmp、解析校验，再替换）。
function Save-WorkspaceState {
    param([string]$Path, $State)
    $tmp = $Path + '.tmp'
    try {
        Write-JsonFile -Path $tmp -Value $State -Depth 20
        $check = Read-JsonFile -Path $tmp
        if (-not $check) { throw '工作区索引写回校验失败，已中止（原文件未改动）' }
        Move-Item -LiteralPath $tmp -Destination $Path -Force
    } finally {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
    }
}

# 回滚时按备份原样恢复工作区索引（保留原字节，先校验备份可解析）。
function Restore-WorkspaceBackup {
    param([string]$BackupPath, [string]$WsPath)
    $bak = Read-JsonFile -Path $BackupPath
    if (-not $bak) { throw '工作区索引备份无法解析，未能回滚索引' }
    $tmp = $WsPath + '.tmp'
    try {
        Copy-Item -LiteralPath $BackupPath -Destination $tmp -Force
        $check = Read-JsonFile -Path $tmp
        if (-not $check) { throw '工作区索引备份写回校验失败' }
        Move-Item -LiteralPath $tmp -Destination $WsPath -Force
    } finally {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
    }
}

function Get-BatchState {
    param($Manifest)
    $state = [string](Get-Val $Manifest @('state'))
    if ([string]::IsNullOrWhiteSpace($state)) { return 'deleted' }   # 旧版 manifest 没有 state
    return $state
}

function Get-BatchStateLabel {
    param([string]$State)
    switch ($State) {
        'deleting'           { return '删除未完成' }
        'incomplete'         { return '删除未完成' }
        'restoring'          { return '恢复中断' }
        'deleted'            { return '可恢复' }
        'partially_restored' { return '部分恢复' }
        'restored'           { return '已恢复' }
        'rolled_back'        { return '已回滚' }
        default              { return $State }
    }
}

# ------------------------------------------------------------
# 删除（移入回收站 + 清理索引）
# ------------------------------------------------------------
# 删除分三步，任一步失败都能从 manifest 的进度继续或回滚：
#   1) 建批次目录，先把完整 manifest 和 workspace.json 备份落盘（此时还没移动任何数据）；
#   2) 逐项移动目录/缓存，每移动一项立刻把该项 dirState/cacheState 写回 manifest；
#   3) 全部移动完成后再清理工作区索引，最后把批次标成 deleted。
# manifest.state: deleting → deleted / incomplete；回滚后为 rolled_back。
# 每项 dirState/cacheState: pending（待移）→ moved（已移）；原本不存在为 absent；回滚后为 returned。

function Move-DeleteArtifact {
    param([string]$Root, [string]$BatchDir, $Item, [string]$Kind, [string]$ManifestPath, $Manifest)

    $relProp   = if ($Kind -eq 'dir') { 'relDir' } else { 'relCache' }
    $stateProp = if ($Kind -eq 'dir') { 'dirState' } else { 'cacheState' }
    $rel = [string](Get-Val $Item @($relProp))
    if ([string]::IsNullOrWhiteSpace($rel)) {
        Set-ObjectProperty $Item $stateProp 'absent'
        return $false
    }
    $src = Get-SafeChildPath -Root $Root -Relative $rel
    $dst = Get-SafeChildPath -Root $BatchDir -Relative $rel
    $srcExists = Test-Path -LiteralPath $src
    $dstExists = Test-Path -LiteralPath $dst
    $state = [string](Get-Val $Item @($stateProp))

    # 回收站已有、原位没有：上次已经移完，只补记进度（崩溃可能发生在移动之后、写清单之前）。
    if ($dstExists -and -not $srcExists) {
        if ($state -ne 'moved') {
            Set-ObjectProperty $Item $stateProp 'moved'
            Save-BatchManifest -Path $ManifestPath -Manifest $Manifest
        }
        return $false
    }
    # 两边都没有：文件在扫描后消失，或原本就是 absent。
    if (-not $dstExists -and -not $srcExists) {
        if ($state -ne 'absent') {
            Set-ObjectProperty $Item $stateProp 'absent'
            Save-BatchManifest -Path $ManifestPath -Manifest $Manifest
        }
        return $false
    }
    # 两边都有：不覆盖，交给用户决定先处理冲突还是回滚。
    if ($dstExists -and $srcExists) {
        throw ('删除冲突：原位和回收站里同时存在 {0}，未覆盖任何文件' -f $rel)
    }

    $parent = Split-Path -Parent $dst
    if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    Move-Item -LiteralPath $src -Destination $dst -Force
    Set-ObjectProperty $Item $stateProp 'moved'
    Save-BatchManifest -Path $ManifestPath -Manifest $Manifest
    return $true
}

# 从清单和磁盘现状继续一次删除：首次删除、中断后续删都走这里。
function Complete-DeleteBatch {
    param([string]$Root, [string]$BatchDir, $Manifest, [switch]$Resumed)

    $manifestPath = Join-Path $BatchDir 'manifest.json'
    $wsPath = Join-Path $Root 'storages\workspace.json'
    $backupName = 'workspace.json.bak'
    $backupPath = Join-Path $BatchDir $backupName

    Set-ObjectProperty $Manifest 'state' 'deleting'
    Set-ObjectProperty $Manifest 'error' ''
    Save-BatchManifest -Path $manifestPath -Manifest $Manifest

    # 不变量：移动第一项之前，批次清单和 workspace.json 备份都必须已经落盘。
    if ((Test-Path -LiteralPath $wsPath) -and -not (Test-Path -LiteralPath $backupPath)) {
        Copy-Item -LiteralPath $wsPath -Destination $backupPath -Force
        Set-ObjectProperty $Manifest 'workspaceBackup' $backupName
        Save-BatchManifest -Path $manifestPath -Manifest $Manifest
    }

    foreach ($it in @($Manifest.items)) {
        [void](Move-DeleteArtifact -Root $Root -BatchDir $BatchDir -Item $it -Kind 'dir' -ManifestPath $manifestPath -Manifest $Manifest)
        [void](Move-DeleteArtifact -Root $Root -BatchDir $BatchDir -Item $it -Kind 'cache' -ManifestPath $manifestPath -Manifest $Manifest)
    }

    # 数据全部进回收站后，才清理工作区索引与归档/置顶列表。
    $indexChanged = $false
    if (Test-Path -LiteralPath $wsPath) {
        $ws = Read-JsonFile -Path $wsPath
        if (-not $ws) { throw '工作区索引无法解析，未改动索引；可继续或回滚该批次' }
        $ids = @($Manifest.items | ForEach-Object { [string]$_.sessionId })
        $workspaces = Get-Val $ws @('tables', 'workspaces')
        if ($workspaces) {
            foreach ($wpProp in $workspaces.PSObject.Properties) {
                $cur = @(Get-Val $wpProp.Value @('sessionIds'))
                $kept = @($cur | Where-Object { $ids -notcontains $_ })
                if ($kept.Count -ne $cur.Count) {
                    $wpProp.Value.sessionIds = $kept
                    $indexChanged = $true
                }
            }
        }
        foreach ($propName in @('archivedSessionIds', 'pinnedSessionIds')) {
            $cur = @(Get-Val $ws.global @($propName))
            $kept = @($cur | Where-Object { $ids -notcontains $_ })
            if ($kept.Count -ne $cur.Count) {
                $ws.global.$propName = $kept
                $indexChanged = $true
            }
        }
        if ($indexChanged) { Save-WorkspaceState -Path $wsPath -State $ws }
    }

    Set-ObjectProperty $Manifest 'indexChanged' ([bool]$indexChanged)
    Set-ObjectProperty $Manifest 'indexState' 'applied'
    Set-ObjectProperty $Manifest 'state' 'deleted'
    Set-ObjectProperty $Manifest 'error' ''
    Set-ObjectProperty $Manifest 'completedAt' ((Get-Date).ToString('o'))
    Save-BatchManifest -Path $manifestPath -Manifest $Manifest
}

function Show-DeleteBatchSummary {
    param([string]$BatchDir, $Manifest, [switch]$Resumed)
    $moved = 0
    foreach ($it in @($Manifest.items)) {
        if ([string](Get-Val $it @('dirState')) -eq 'moved') { $moved++ }
        if ([string](Get-Val $it @('cacheState')) -eq 'moved') { $moved++ }
    }
    $count = @($Manifest.items).Count
    Write-Host ''
    if ($Resumed) {
        Write-Host ('  已继续完成删除：已删除 {0} 个对话（累计移动 {1} 项数据）。' -f $count, $moved) -ForegroundColor Green
    } else {
        Write-Host ('  已删除 {0} 个对话（移动了 {1} 项数据）。' -f $count, $moved) -ForegroundColor Green
    }
    Write-Host ('  回收站目录：{0}' -f $BatchDir) -ForegroundColor DarkGray
    Write-Host '  后悔药：重新打开本工具选 r，可把这一批原样恢复（含侧栏登记）。' -ForegroundColor DarkGray
}

function Invoke-DeleteSessions {
    param([string]$Root, $Rows, $PickedRows, [switch]$DryRun)

    if ($DryRun) {
        Write-Host ''
        Write-Host '  [dry-run] 以下对话将被移入回收站（磁盘不会改动）：' -ForegroundColor Yellow
        foreach ($row in $PickedRows) {
            Write-Host ('    - [{0}] {1}' -f $row.Id, $row.Title) -ForegroundColor Yellow
        }
        return
    }

    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $trashRoot = Join-Path $Root ('trash\' + $stamp)
    $suffix = 1
    while (Test-Path -LiteralPath $trashRoot) {
        $trashRoot = Join-Path $Root ('trash\' + $stamp + '-' + $suffix)
        $suffix++
    }
    New-Item -ItemType Directory -Path $trashRoot -Force | Out-Null

    # 先把所有条目的初始状态写进清单：pending = 盘上确实有，等会儿要移；absent = 没有文件（空壳）。
    $manifestItems = @()
    foreach ($row in $PickedRows) {
        $dirState = 'absent'
        if ($row.RelDir) {
            $srcDir = Get-SafeChildPath -Root $Root -Relative $row.RelDir
            if (Test-Path -LiteralPath $srcDir) { $dirState = 'pending' }
        }
        $cacheState = 'absent'
        if ($row.RelCache) {
            $srcCache = Get-SafeChildPath -Root $Root -Relative $row.RelCache
            if (Test-Path -LiteralPath $srcCache) { $cacheState = 'pending' }
        }
        $manifestItems += [ordered]@{
            sessionId    = [string]$row.Id
            title        = $row.Title
            relDir       = $row.RelDir
            relCache     = $row.RelCache
            workspaceIds = @($row.WorkspaceIds)
            archived     = [bool]$row.Archived
            pinned       = [bool]$row.Pinned
            dirState     = $dirState
            cacheState   = $cacheState
            restoreState = ''
        }
    }

    $manifest = [ordered]@{
        schemaVersion   = 2
        batchId         = Split-Path -Leaf $trashRoot
        createdAt       = (Get-Date).ToString('o')
        profileRoot     = $Root
        state           = 'deleting'
        workspaceBackup = $null
        indexState      = 'pending'
        indexChanged    = $false
        error           = ''
        items           = $manifestItems
    }

    $manifestPath = Join-Path $trashRoot 'manifest.json'
    $written = $false
    try {
        Save-BatchManifest -Path $manifestPath -Manifest $manifest
        $written = $true
        Complete-DeleteBatch -Root $Root -BatchDir $trashRoot -Manifest $manifest
    } catch {
        $reason = $_.Exception.Message
        if (-not $written) {
            try { Remove-Item -LiteralPath $trashRoot -Recurse -Force -ErrorAction SilentlyContinue } catch { }
            Write-Host ''
            Write-Host ('  删除未开始：无法写入批次清单（{0}），没有移动任何数据。' -f $reason) -ForegroundColor Red
            throw
        }
        try {
            Set-ObjectProperty $manifest 'state' 'incomplete'
            Set-ObjectProperty $manifest 'error' $reason
            Save-BatchManifest -Path $manifestPath -Manifest $manifest
        } catch { }
        Write-Host ''
        Write-Host ('  删除未完成：{0}' -f $reason) -ForegroundColor Red
        Write-Host ('  批次清单和已移动的数据保留在：{0}' -f $trashRoot) -ForegroundColor Yellow
        Write-Host '  重新运行本工具选 r，再选择这个批次：c = 继续完成删除，b = 回滚到删除前。' -ForegroundColor Yellow
        throw
    }

    Show-DeleteBatchSummary -BatchDir $trashRoot -Manifest $manifest
}

# ------------------------------------------------------------
# 从回收站恢复 / 继续未完成删除 / 回滚
# ------------------------------------------------------------
# 每项恢复结果：
#   restored  — 本次恢复了数据（或补齐了中断的索引）
#   index_only— 空壳登记，没有数据文件，只恢复索引/归档/置顶
#   conflict  — 有同名目标占着原位置：不移动、不改该对话的索引/归档/置顶
#   already   — 之前已经恢复过（数据/索引都在原位），本次无操作
#   partial   — 数据不完整（回收站和原位都缺了某件），只移回现有项，不改索引
#
# 每项另有 restoreIndexState：pending（数据已恢复、索引尚未确认落盘）→ applied（索引已落盘）。
# 已恢复批次仅当 state=restored 且批次 indexState=applied 时才只读；只要索引仍 pending，
# 重试就只补写缺失的索引，不重新移动数据（也不会因 state=restored 直接跳过）。

# 旧版 manifest 没有 dirState/cacheState；按 rel 是否存在判断该项当时有没有数据。
function Test-BatchArtifactExpected {
    param($Item, [string]$StateProp, [string]$RelProp)
    $rel = [string](Get-Val $Item @($RelProp))
    if ([string]::IsNullOrWhiteSpace($rel)) { return $false }
    if ([string](Get-Val $Item @($StateProp)) -eq 'absent') { return $false }
    return $true
}

function Invoke-RollbackBatch {
    param([string]$Root, [string]$BatchDir, $Manifest)

    $manifestPath = Join-Path $BatchDir 'manifest.json'
    $wsPath = Join-Path $Root 'storages\workspace.json'
    $backupPath = Join-Path $BatchDir 'workspace.json.bak'
    $items = @($Manifest.items)

    # 回滚前先检查：删除前的位置若已有同名数据就不动任何文件，避免覆盖。
    $conflicts = @()
    foreach ($it in $items) {
        foreach ($rel in @([string](Get-Val $it @('relDir')), [string](Get-Val $it @('relCache')))) {
            if ([string]::IsNullOrWhiteSpace($rel)) { continue }
            $dst = Get-SafeChildPath -Root $BatchDir -Relative $rel
            $src = Get-SafeChildPath -Root $Root -Relative $rel
            if ((Test-Path -LiteralPath $dst) -and (Test-Path -LiteralPath $src)) { $conflicts += $rel }
        }
    }
    if ($conflicts.Count -gt 0) {
        Write-Host ''
        Write-Host ('  无法回滚：删除前的位置已有同名数据，未覆盖任何文件：{0}' -f (($conflicts | Select-Object -Unique) -join '; ')) -ForegroundColor Red
        return $false
    }

    $returned = 0
    $missing = @()
    for ($n = $items.Count - 1; $n -ge 0; $n--) {
        $it = $items[$n]
        foreach ($pair in @(@('dirState', 'relDir'), @('cacheState', 'relCache'))) {
            $stateProp = $pair[0]; $relProp = $pair[1]
            $rel = [string](Get-Val $it @($relProp))
            if ([string]::IsNullOrWhiteSpace($rel)) { continue }
            $dst = Get-SafeChildPath -Root $BatchDir -Relative $rel
            $src = Get-SafeChildPath -Root $Root -Relative $rel
            if (-not (Test-Path -LiteralPath $dst)) {
                $st = [string](Get-Val $it @($stateProp))
                if ($st -eq 'moved' -and -not (Test-Path -LiteralPath $src)) { $missing += $rel }
                continue
            }
            $parent = Split-Path -Parent $src
            if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
            Move-Item -LiteralPath $dst -Destination $src -Force
            $returned++
            Set-ObjectProperty $it $stateProp 'returned'
        }
    }

    # 清掉批次里空掉的目录，只留 manifest 和索引备份
    Get-ChildItem -LiteralPath $BatchDir -Directory -Recurse -ErrorAction SilentlyContinue |
        Sort-Object -Property @{ Expression = { $_.FullName.Length }; Descending = $true } |
        ForEach-Object {
            if (@(Get-ChildItem -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue).Count -eq 0) {
                Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
            }
        }

    # 索引：备份与当前不同才恢复；逐字节拷回备份，避免重新序列化带来的无谓改动。
    $indexReverted = $false
    if (Test-Path -LiteralPath $backupPath) {
        $needsIndex = $true
        if (Test-Path -LiteralPath $wsPath) {
            $curText = [System.IO.File]::ReadAllText($wsPath, [System.Text.Encoding]::UTF8)
            $bakText = [System.IO.File]::ReadAllText($backupPath, [System.Text.Encoding]::UTF8)
            if ($curText -eq $bakText) { $needsIndex = $false }
        }
        if ($needsIndex) {
            Restore-WorkspaceBackup -BackupPath $backupPath -WsPath $wsPath
            $indexReverted = $true
        }
    }

    if ($missing.Count -gt 0) {
        Set-ObjectProperty $Manifest 'state' 'incomplete'
        Set-ObjectProperty $Manifest 'error' ('回滚时回收站缺少：' + (($missing | Select-Object -Unique) -join '; '))
        Set-ObjectProperty $Manifest 'indexState' $(if ($indexReverted) { 'reverted' } else { 'unchanged' })
        Save-BatchManifest -Path $manifestPath -Manifest $Manifest
        Write-Host ''
        Write-Host ('  回滚未完全成功：回收站里缺少 {0}，其余已移回原位。' -f (($missing | Select-Object -Unique) -join '; ')) -ForegroundColor Red
        return $false
    }

    Set-ObjectProperty $Manifest 'state' 'rolled_back'
    Set-ObjectProperty $Manifest 'error' ''
    Set-ObjectProperty $Manifest 'indexState' $(if ($indexReverted) { 'reverted' } else { 'unchanged' })
    Set-ObjectProperty $Manifest 'rolledBackAt' ((Get-Date).ToString('o'))
    Save-BatchManifest -Path $manifestPath -Manifest $Manifest

    Write-Host ''
    Write-Host ('  已回滚删除批次：移回 {0} 项数据，{1}。' -f $returned, $(if ($indexReverted) { '工作区索引已恢复到删除前' } else { '工作区索引无需改动' })) -ForegroundColor Green
    Write-Host ('  批次目录保留在 {0}（状态：已回滚）。' -f $BatchDir) -ForegroundColor DarkGray
    return $true
}

function Show-RestoreBatchReport {
    param([string]$BatchDir, $Counts, [int]$PendingCount, [string[]]$ConflictPaths, [string[]]$PartialPaths, [bool]$HasWorkspace)
    $batchName = Split-Path -Leaf $BatchDir
    $restoredTotal = $Counts.restored + $Counts.index_only
    Write-Host ''
    if ($restoredTotal -gt 0) {
        Write-Host ('  已从批次 {0} 恢复 {1} 个对话（其中仅索引条目 {2} 个，移动了 {3} 项数据）。' -f $batchName, $restoredTotal, $Counts.index_only, $Counts.moved) -ForegroundColor Green
    } else {
        Write-Host ('  本次从批次 {0} 恢复 0 个对话（移动了 {1} 项数据）。' -f $batchName, $Counts.moved) -ForegroundColor Yellow
    }
    Write-Host ('  冲突 {0} 个，已恢复过 {1} 个，部分恢复 {2} 个。' -f $Counts.conflict, $Counts.already, $Counts.partial) -ForegroundColor DarkGray
    if ($PendingCount -eq 0) {
        if ($restoredTotal -eq 0 -and $Counts.already -gt 0) {
            Write-Host '  批次结果：全部恢复（此前已经恢复过，本次没有改动）。' -ForegroundColor Gray
        } else {
            Write-Host '  批次结果：全部恢复。' -ForegroundColor Green
        }
    } elseif (($restoredTotal + $Counts.already + $Counts.partial) -gt 0) {
        Write-Host ('  本批次还有 {0} 个对话仅部分恢复或存在冲突。请核对上方明细。' -f $PendingCount) -ForegroundColor Yellow
    } else {
        Write-Host ('  批次结果：未恢复（冲突 {0} 个、部分恢复 {1} 个；未改动这些项的索引/归档/置顶状态）。' -f $Counts.conflict, $Counts.partial) -ForegroundColor Yellow
    }
    if (-not $HasWorkspace) {
        Write-Host '  注意：没有找到可用的 workspace.json，未恢复侧栏登记。' -ForegroundColor Yellow
    }
    if ($ConflictPaths.Count -gt 0) {
        Write-Host ('  冲突项仍在回收站；处理同名目标后重新选 r → 该批次即可继续恢复：{0}' -f (($ConflictPaths | Select-Object -Unique) -join '; ')) -ForegroundColor DarkGray
    }
    if ($PartialPaths.Count -gt 0) {
        Write-Host ('  部分恢复/缺失项：{0}' -f (($PartialPaths | Select-Object -Unique) -join '; ')) -ForegroundColor DarkGray
    }
    if ($PendingCount -eq 0 -and $HasWorkspace) { Write-Host '  重新打开 DSH 后可查看已登记的对话。' -ForegroundColor DarkGray }
}

# 已恢复批次默认只读：全部条目都已在本批次恢复过、没有未完成项，且索引确认落盘时，
# 不再移动/写索引/写清单。state=restored 但 indexState 仍 pending 的批次要走补写流程。
function Test-RestoreBatchReadOnly {
    param($Manifest)
    if ((Get-BatchState -Manifest $Manifest) -ne 'restored') { return $false }
    if ([string](Get-Val $Manifest @('indexState')) -ne 'applied') { return $false }
    foreach ($it in @($Manifest.items)) {
        $rs = [string](Get-Val $it @('restoreState'))
        if (@('restored', 'index_only', 'already') -notcontains $rs) { return $false }
        if (@('restored', 'index_only') -contains $rs -and [string](Get-Val $it @('restoreIndexState')) -eq 'pending') { return $false }
    }
    return $true
}

function Invoke-RestoreBatch {
    param([string]$Root, [string]$BatchDir, $Manifest)

    $manifestPath = Join-Path $BatchDir 'manifest.json'
    $wsPath = Join-Path $Root 'storages\workspace.json'
    $items = @($Manifest.items)

    # 已恢复批次默认只读：重复恢复只报告「已恢复过 / 恢复 0 个」，不重写索引或清单。
    if (Test-RestoreBatchReadOnly -Manifest $Manifest) {
        $readOnlyCounts = @{ restored = 0; index_only = 0; conflict = 0; already = $items.Count; partial = 0; moved = 0 }
        Show-RestoreBatchReport -BatchDir $BatchDir -Counts $readOnlyCounts -PendingCount 0 -ConflictPaths @() -PartialPaths @() -HasWorkspace (Test-Path -LiteralPath $wsPath)
        return
    }

    $stateAtStart = Get-BatchState -Manifest $Manifest
    $indexStateAtStart = [string](Get-Val $Manifest @('indexState'))
    # 旧版清单没有逐项 restoreIndexState：只有上次恢复已完整收尾（restored / partially_restored
    # 且 indexState=applied）时，才把缺失的逐项字段视为索引已落盘。
    $legacyIndexConfirmed = ($indexStateAtStart -eq 'applied' -and @('restored', 'partially_restored') -contains $stateAtStart)

    $ws = $null
    if (Test-Path -LiteralPath $wsPath) {
        $ws = Read-JsonFile -Path $wsPath
        if (-not $ws) { throw '工作区索引无法解析，未改动任何数据；请先修复 workspace.json' }
    }

    Set-ObjectProperty $Manifest 'state' 'restoring'
    Set-ObjectProperty $Manifest 'error' ''
    Set-ObjectProperty $Manifest 'indexState' 'pending'
    Save-BatchManifest -Path $manifestPath -Manifest $Manifest

    $counts = @{ restored = 0; index_only = 0; conflict = 0; already = 0; partial = 0; moved = 0 }
    $wsChanged = $false
    $waitingForIndex = $false
    $conflictPaths = @()
    $partialPaths = @()

    try {
        foreach ($it in $items) {
            $sid = [string]$it.sessionId
            $title = [string]$it.title
            $dirRel = [string](Get-Val $it @('relDir'))
            $cacheRel = [string](Get-Val $it @('relCache'))

            # 之前已经恢复完成的项不再重复处理：保留用户之后在 DSH 里改过的置顶/归档/索引。
            # 但“数据已恢复、索引尚未确认落盘”的项不能跳过，要补写缺失的索引。
            $priorRestoreState = [string](Get-Val $it @('restoreState'))
            if (@('restored', 'index_only', 'already') -contains $priorRestoreState) {
                $priorRestoreIndexState = [string](Get-Val $it @('restoreIndexState'))
                $indexSettled = $false
                if ($priorRestoreState -eq 'already') {
                    $indexSettled = $true
                } elseif ($priorRestoreIndexState -eq 'applied') {
                    $indexSettled = $true
                } elseif ([string]::IsNullOrWhiteSpace($priorRestoreIndexState) -and $legacyIndexConfirmed) {
                    # 旧版清单已完整收尾：补记逐项索引状态，后续重复恢复按只读处理。
                    $indexSettled = $true
                    Set-ObjectProperty $it 'restoreIndexState' 'applied'
                    Save-BatchManifest -Path $manifestPath -Manifest $Manifest
                }
                if ($indexSettled) {
                    $counts.already++
                    Write-Host ('  [已恢复过] {0} {1}：此前已恢复，本次保持不动' -f $sid, $title) -ForegroundColor DarkGray
                    continue
                }
                # 索引待补写：数据不重移，继续往下按清单快照补齐缺失的索引/归档/置顶。
            }

            # 这次该期待的回收站数据项（旧版 manifest 没有状态字段，有 rel 就期待）。
            $arts = @()
            if (Test-BatchArtifactExpected -Item $it -StateProp 'dirState' -RelProp 'relDir') {
                $arts += [pscustomobject]@{
                    Kind = 'dir'; Rel = $dirRel
                    Src = (Get-SafeChildPath -Root $BatchDir -Relative $dirRel)
                    Dst = (Get-SafeChildPath -Root $Root -Relative $dirRel)
                    SrcExists = $false; DstExists = $false
                }
            }
            if (Test-BatchArtifactExpected -Item $it -StateProp 'cacheState' -RelProp 'relCache') {
                $arts += [pscustomobject]@{
                    Kind = 'cache'; Rel = $cacheRel
                    Src = (Get-SafeChildPath -Root $BatchDir -Relative $cacheRel)
                    Dst = (Get-SafeChildPath -Root $Root -Relative $cacheRel)
                    SrcExists = $false; DstExists = $false
                }
            }
            foreach ($a in $arts) {
                $a.SrcExists = Test-Path -LiteralPath $a.Src
                $a.DstExists = Test-Path -LiteralPath $a.Dst
            }
            $isGhost = ($arts.Count -eq 0)

            # 同名目标冲突：整项跳过——不移动任何数据，不改索引、归档、置顶。
            $conflicts = @($arts | Where-Object { $_.SrcExists -and $_.DstExists })
            if ($conflicts.Count -gt 0) {
                $counts.conflict++
                $conflictPaths += @($conflicts | ForEach-Object { $_.Rel })
                foreach ($a in $conflicts) {
                    Write-Host ('  冲突，跳过（目标已存在）：{0}' -f $a.Rel) -ForegroundColor DarkYellow
                }
                Write-Host ('  [冲突] {0} {1}：未移动数据，也未改动索引/归档/置顶状态' -f $sid, $title) -ForegroundColor Yellow
                Set-ObjectProperty $it 'restoreState' 'conflict'
                Set-ObjectProperty $it 'restoreIndexState' ''
                Save-BatchManifest -Path $manifestPath -Manifest $Manifest
                continue
            }

            $toMove = @($arts | Where-Object { $_.SrcExists -and -not $_.DstExists })
            $missing = @($arts | Where-Object { (-not $_.SrcExists) -and (-not $_.DstExists) })

            foreach ($a in $toMove) {
                $parent = Split-Path -Parent $a.Dst
                if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
                Move-Item -LiteralPath $a.Src -Destination $a.Dst -Force
                $counts.moved++
            }

            $allInPlace = $true
            foreach ($a in $arts) { if (-not (Test-Path -LiteralPath $a.Dst)) { $allInPlace = $false } }

            if ((-not $isGhost) -and (-not $allInPlace)) {
                # 数据不完整：只把现有项移回原位，不把不完整项塞回索引。
                $counts.partial++
                $missingRels = @($missing | ForEach-Object { $_.Rel })
                if ($missingRels.Count -eq 0) { $missingRels = @('数据不完整') }
                $partialPaths += $missingRels
                Write-Host ('  [部分恢复] {0} {1}：数据不完整（缺失：{2}），未改动索引/归档/置顶状态' -f $sid, $title, ($missingRels -join '; ')) -ForegroundColor Yellow
                Set-ObjectProperty $it 'restoreState' 'partial'
                Set-ObjectProperty $it 'restoreIndexState' ''
                Save-BatchManifest -Path $manifestPath -Manifest $Manifest
                continue
            }

            # 数据可以先归位，但仅在目标工作区全部可用时才恢复该项索引。
            $workspaceIds = @(Get-Val $it @('workspaceIds') | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
            $needsGlobal = [bool](Get-Val $it @('archived')) -or [bool](Get-Val $it @('pinned'))
            $indexMissing = ($needsGlobal -and -not $ws.global) -or ($isGhost -and -not $ws)
            foreach ($wid in $workspaceIds) {
                if (-not (Get-Val $ws.tables.workspaces @([string]$wid))) { $indexMissing = $true; break }
            }
            if ($indexMissing) {
                $counts.partial++
                $waitingForIndex = $true
                Write-Host ('  [索引待补写] {0} {1}。请先恢复对应工作区，再重试本批次。' -f $sid, $title) -ForegroundColor Yellow
                Set-ObjectProperty $it 'restoreState' 'partial'
                Set-ObjectProperty $it 'restoreIndexState' 'pending'
                Save-BatchManifest -Path $manifestPath -Manifest $Manifest
                continue
            }

            $itemChanged = $false
            if ($ws) {
                foreach ($wid in $workspaceIds) {
                    $wp = Get-Val $ws.tables.workspaces @([string]$wid)
                    $cur = @(Get-Val $wp @('sessionIds'))
                    if ($cur -notcontains $sid) {
                        $wp.sessionIds = @($cur + $sid)
                        $wsChanged = $true; $itemChanged = $true
                    }
                }
                if ([bool](Get-Val $it @('archived'))) {
                    $cur = @(Get-Val $ws.global @('archivedSessionIds'))
                    if ($cur -notcontains $sid) { $ws.global.archivedSessionIds = @($cur + $sid); $wsChanged = $true; $itemChanged = $true }
                }
                if ([bool](Get-Val $it @('pinned'))) {
                    $cur = @(Get-Val $ws.global @('pinnedSessionIds'))
                    if ($cur -notcontains $sid) { $ws.global.pinnedSessionIds = @($cur + $sid); $wsChanged = $true; $itemChanged = $true }
                }
            }

            if ($isGhost) {
                if ($itemChanged) {
                    $counts.index_only++
                    Write-Host ('  [仅索引条目] {0} {1}：空壳登记已恢复（无数据文件）' -f $sid, $title) -ForegroundColor Green
                    Set-ObjectProperty $it 'restoreState' 'index_only'
                    Set-ObjectProperty $it 'restoreIndexState' 'pending'
                } else {
                    $counts.already++
                    Write-Host ('  [已恢复过] {0} {1}：空壳登记已在索引中' -f $sid, $title) -ForegroundColor DarkGray
                    Set-ObjectProperty $it 'restoreState' 'already'
                    Set-ObjectProperty $it 'restoreIndexState' ''
                }
            } else {
                if ($toMove.Count -gt 0 -or $itemChanged) {
                    $counts.restored++
                    Write-Host ('  [已恢复] {0} {1}' -f $sid, $title) -ForegroundColor Green
                    Set-ObjectProperty $it 'restoreState' 'restored'
                    Set-ObjectProperty $it 'restoreIndexState' $(if ($itemChanged) { 'pending' } else { 'applied' })
                } else {
                    $counts.already++
                    Write-Host ('  [已恢复过] {0} {1}：数据与索引都已在原位' -f $sid, $title) -ForegroundColor DarkGray
                    Set-ObjectProperty $it 'restoreState' 'already'
                    Set-ObjectProperty $it 'restoreIndexState' ''
                }
            }
            Save-BatchManifest -Path $manifestPath -Manifest $Manifest
        }

        if ($ws -and $wsChanged) { Save-WorkspaceState -Path $wsPath -State $ws }
        # 工作区索引已落盘：把本次待补写的逐项状态确认为 applied。
        # 上面任何一步抛错都不会走到这里，条目保持 pending，重试时继续补写。
        foreach ($it in $items) {
            if ([string](Get-Val $it @('restoreIndexState')) -eq 'pending' -and
                [string](Get-Val $it @('restoreState')) -ne 'partial') {
                Set-ObjectProperty $it 'restoreIndexState' 'applied'
            }
        }
    } catch {
        $reason = $_.Exception.Message
        try {
            Set-ObjectProperty $Manifest 'state' 'restoring'
            Set-ObjectProperty $Manifest 'error' $reason
            Set-ObjectProperty $Manifest 'indexState' 'pending'
            Save-BatchManifest -Path $manifestPath -Manifest $Manifest
        } catch { }
        throw
    }

    $restoredTotal = $counts.restored + $counts.index_only
    $pendingCount = $counts.conflict + $counts.partial
    if ($pendingCount -eq 0) {
        Set-ObjectProperty $Manifest 'state' 'restored'
        Set-ObjectProperty $Manifest 'error' ''
        Set-ObjectProperty $Manifest 'restoreCompletedAt' ((Get-Date).ToString('o'))
    } elseif (($restoredTotal + $counts.already + $counts.partial) -gt 0) {
        Set-ObjectProperty $Manifest 'state' 'partially_restored'
        Set-ObjectProperty $Manifest 'error' ('未恢复 {0} 个（冲突 {1}，部分 {2}）' -f $pendingCount, $counts.conflict, $counts.partial)
    } else {
        Set-ObjectProperty $Manifest 'state' 'deleted'
        Set-ObjectProperty $Manifest 'error' ('未恢复（冲突 {0}，部分 {1}）' -f $counts.conflict, $counts.partial)
    }
    Set-ObjectProperty $Manifest 'indexState' $(if ($waitingForIndex) { 'pending' } else { 'applied' })
    Save-BatchManifest -Path $manifestPath -Manifest $Manifest

    Show-RestoreBatchReport -BatchDir $BatchDir -Counts $counts -PendingCount $pendingCount -ConflictPaths $conflictPaths -PartialPaths $partialPaths -HasWorkspace ([bool]$ws)
}

function Invoke-RestoreSessions {
    param([string]$Root)

    $trashDir = Join-Path $Root 'trash'
    if (-not (Test-Path -LiteralPath $trashDir)) {
        Write-Host '  回收站是空的，没有可恢复的批次。' -ForegroundColor Yellow
        return
    }
    $batches = @(Get-ChildItem -LiteralPath $trashDir -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending)
    if ($batches.Count -eq 0) {
        Write-Host '  回收站是空的，没有可恢复的批次。' -ForegroundColor Yellow
        return
    }

    Write-Host ''
    Write-Host '  回收站里的删除批次（新 → 旧）：' -ForegroundColor Cyan
    $i = 0
    $info = @()
    foreach ($b in $batches) {
        $i++
        $m = $null
        try { $m = Read-JsonFile -Path (Join-Path $b.FullName 'manifest.json') } catch { $m = $null }
        $count = 0
        $titles = @()
        $state = 'missing'
        if ($m -and $m.items) {
            $items = @($m.items); $count = $items.Count
            foreach ($it in $items) { $titles += [string]$it.title }
            $state = Get-BatchState -Manifest $m
        }
        $label = if ($state -eq 'missing') { '缺少清单' } else { Get-BatchStateLabel -State $state }
        if ($state -eq 'restored' -and [string](Get-Val $m @('indexState')) -ne 'applied') { $label = '已恢复（索引待补写）' }
        $info += [pscustomobject]@{ Index = $i; Dir = $b.FullName; Count = $count; Titles = $titles; State = $state }
        $short = ($titles | Select-Object -First 3) -join '、'
        if ($titles.Count -gt 3) { $short += ' …' }
        Write-Host ('   {0,2}) {1}  [{2}]  {3} 个对话  {4}' -f $i, $b.Name, $label, $count, $short)
    }

    $pick = Read-Host '  输入要恢复的批次编号（直接回车取消）'
    if ([string]::IsNullOrWhiteSpace($pick)) { return }
    if ($pick -notmatch '^\s*\d+\s*$') { Write-Host '  输入无效。' -ForegroundColor Yellow; return }
    $n = [int]$pick
    if ($n -lt 1 -or $n -gt $info.Count) { Write-Host '  编号超出范围。' -ForegroundColor Yellow; return }
    $chosen = $info[$n - 1]

    $m = Read-JsonFile -Path (Join-Path $chosen.Dir 'manifest.json')
    if (-not $m -or -not $m.items) { Write-Host '  这个批次缺少清单文件，无法恢复。' -ForegroundColor Red; return }
    $state = Get-BatchState -Manifest $m

    # 上次删除中途失败/中断：让用户选继续完成删除或回滚到删除前。
    if (@('deleting', 'incomplete') -contains $state) {
        Write-Host ''
        Write-Host ('  该批次上次删除没有完成（{0}）；当前 {1} 个对话。' -f (Get-BatchStateLabel -State $state), @($m.items).Count) -ForegroundColor Yellow
        $op = Read-Host '  输入 c 继续完成删除，b 回滚到删除前，其他键取消'
        if ($op -match '^\s*[cC]') {
            try {
                Complete-DeleteBatch -Root $Root -BatchDir $chosen.Dir -Manifest $m -Resumed
            } catch {
                $reason = $_.Exception.Message
                try {
                    Set-ObjectProperty $m 'state' 'incomplete'
                    Set-ObjectProperty $m 'error' $reason
                    Save-BatchManifest -Path (Join-Path $chosen.Dir 'manifest.json') -Manifest $m
                } catch { }
                Write-Host ''
                Write-Host ('  继续删除仍未完成：{0}' -f $reason) -ForegroundColor Red
                Write-Host '  可稍后重试，或再次选 r → 该批次 → b 回滚到删除前。' -ForegroundColor Yellow
                return
            }
            Show-DeleteBatchSummary -BatchDir $chosen.Dir -Manifest $m -Resumed
            return
        }
        if ($op -match '^\s*[bB]') {
            try { [void](Invoke-RollbackBatch -Root $Root -BatchDir $chosen.Dir -Manifest $m) }
            catch {
                Write-Host ('  回滚失败：{0}' -f $_.Exception.Message) -ForegroundColor Red
                Write-Host '  批次仍在回收站，可重试回滚或继续删除。' -ForegroundColor Yellow
            }
            return
        }
        Write-Host '  已取消。' -ForegroundColor DarkGray
        return
    }

    if ($state -eq 'rolled_back') {
        Write-Host '  该批次已经回滚，数据已回到删除前的位置，没有可恢复的内容。' -ForegroundColor Yellow
        return
    }

    try {
        Invoke-RestoreBatch -Root $Root -BatchDir $chosen.Dir -Manifest $m
    } catch {
        Write-Host ''
        Write-Host ('  恢复未完成：{0}' -f $_.Exception.Message) -ForegroundColor Red
        Write-Host '  批次清单仍在回收站；重新选 r → 该批次可继续恢复（按数据实际存在情况逐项对账）。' -ForegroundColor Yellow
    }
}

# ------------------------------------------------------------
# 主流程
# ------------------------------------------------------------
function Start-CleanupTool {
    $root = $script:ProfileRoot
    $dryRun = ($env:DSH_DRYRUN -eq '1')
    try { Clear-Host } catch { }

    Write-Host ''
    Write-Host '  ============================================================' -ForegroundColor DarkCyan
    Write-Host '   DeepSeek Harness 会话清理器' -ForegroundColor Cyan
    Write-Host ('   数据目录：{0}' -f $root) -ForegroundColor DarkGray
    if ($dryRun) {
        Write-Host '   模式：dry-run（只预览，不会关闭 DSH，也不会改动磁盘）' -ForegroundColor Yellow
    }
    Write-Host '  ============================================================' -ForegroundColor DarkCyan

    if (-not (Test-Path -LiteralPath $root)) {
        Write-Host ''
        Write-Host ('  找不到 DSH 数据目录：{0}' -f $root) -ForegroundColor Red
        Write-Host '  请确认 DeepSeek Harness 已至少启动过一次。' -ForegroundColor Yellow
        Wait-Exit
        return
    }
    if (-not $script:AppExe) { $script:AppExe = Find-DshAppExe }

    while ($true) {
        $wsPath = Join-Path $root 'storages\workspace.json'
        $wsState = $null
        if (Test-Path -LiteralPath $wsPath) {
            try { $wsState = Read-JsonFile -Path $wsPath } catch { $wsState = $null }
        }

        $rows = @(Get-SessionCatalog -Root $root -WorkspaceState $wsState)

        if ($rows.Count -eq 0) {
            # 列表为空也要保留菜单：删除全部会话后，用户仍须能输入 r 进入回收站
            # 恢复批次、继续未完成的删除或回滚。
            Write-Host ''
            Write-Host '  没有找到任何对话，当前没有可删除的对话。' -ForegroundColor Yellow
            Write-Host '  仍可输入 r 进入回收站：恢复已删除的批次，或继续/回滚未完成的删除。' -ForegroundColor DarkGray
            Write-Host ''
            Write-Host '  q = 退出    r = 回收站（恢复 / 继续未完成删除 / 回滚）    0 = 刷新列表' -ForegroundColor DarkGray
            Write-Host ''
            $answer = Read-Host '  输入 r 进入回收站，0 刷新列表，q 退出'
        } else {
            $totalBytes = [double]0
            foreach ($r in $rows) { $totalBytes += $r.SizeBytes }

            Write-Host ''
            Write-Host ('  共 {0} 个对话，占用 {1}。' -f $rows.Count, (Format-Size $totalBytes)) -ForegroundColor Gray
            Write-Host ''

            $width = Get-ConsoleWidth
            if ($width -gt 130) { $width = 130 }
            Show-SessionCatalog -Rows $rows -TotalWidth $width

            Write-Host ''
            Write-Host '  状态：归档 = 侧栏已隐藏但文件仍在磁盘；置顶 = 顶栏固定；隐藏 = 不在任何工作区（多为子代理会话，侧栏看不到）' -ForegroundColor DarkGray
            Write-Host '  多选写法：1 3 5   或   1-3   或   1,3,5' -ForegroundColor DarkGray
            Write-Host '  q = 退出    r = 回收站（恢复 / 继续未完成删除 / 回滚）    0 = 刷新列表' -ForegroundColor DarkGray
            Write-Host ''

            $answer = Read-Host '  请输入要删除的对话编号'
        }
        if ($null -eq $answer) { return }
        $answer = $answer.Trim()
        if ($answer -eq '') { continue }
        if ($answer -match '^[qQ]') { return }
        if ($answer -match '^[rR]') {
            if ($dryRun) { Write-Host '  dry-run 模式只预览删除，不执行恢复。' -ForegroundColor Yellow; continue }
            if (Confirm-AppClosed) { Invoke-RestoreSessions -Root $root }
            continue
        }
        if ($answer -eq '0') { continue }

        $picked = ConvertTo-Selection -Text $answer -Max $rows.Count
        if ($null -eq $picked) {
            if ($rows.Count -eq 0) {
                Write-Host '  当前没有可删除的对话；输入 r 进入回收站，或 q 退出。' -ForegroundColor Yellow
            } else {
                Write-Host '  输入无法识别，请按上面的格式重输。' -ForegroundColor Yellow
                Start-Sleep -Milliseconds 600
            }
            continue
        }

        $pickedRows = @()
        foreach ($n in $picked) { $pickedRows += $rows[$n - 1] }

        Write-Host ''
        Write-Host '  将要彻底删除以下对话：' -ForegroundColor Yellow
        foreach ($r in $pickedRows) {
            Write-Host ('    - [{0}] {1}' -f $r.Id, $r.Title) -ForegroundColor Yellow
        }
        Write-Host ('  会移入 {0}\trash ，删除后可用 r 恢复。' -f $root) -ForegroundColor DarkGray
        $ok = Read-Host '  确认删除？输入 y 确认，其他键取消'
        if ($ok -notmatch '^\s*[yY]') {
            Write-Host '  已取消。' -ForegroundColor DarkGray
            Start-Sleep -Milliseconds 500
            continue
        }

        if (-not $dryRun) {
            if (-not (Confirm-AppClosed)) { return }
        }
        Invoke-DeleteSessions -Root $root -Rows $rows -PickedRows $pickedRows -DryRun:$dryRun
        break
    }

    if ($script:AppWasRunning -and -not $dryRun) {
        $ans = Read-Host '  是否重新打开 DeepSeek Harness？(y/n)'
        if ($ans -match '^\s*[yY]') {
            try {
                if (Test-Path -LiteralPath $script:AppExe) {
                    Start-Process -FilePath $script:AppExe
                    Write-Host '  已启动 DSH。' -ForegroundColor Green
                } else {
                    Write-Host '  找不到 DSH 可执行文件，请手动从桌面图标打开。' -ForegroundColor Yellow
                }
            } catch {
                Write-Host '  启动失败，请手动从桌面图标打开。' -ForegroundColor Yellow
            }
        }
    }

    Wait-Exit
}

# 测试/库模式：只加载函数，不启动交互界面（app-close-test.ps1 用）
if ($env:DSH_TOOL_LIB_ONLY -eq '1') { return }

try {
    Start-CleanupTool
} catch {
    Write-Host ''
    Write-Host ('  出错：{0}' -f $_.Exception.Message) -ForegroundColor Red
    Write-Host ('  位置：{0}' -f $_.InvocationInfo.ScriptName) -ForegroundColor DarkGray
    Write-Host ('  行号：{0}' -f $_.InvocationInfo.ScriptLineNumber) -ForegroundColor DarkGray
    Wait-Exit
    exit 1
}
