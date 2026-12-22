# 无人值守测试：假档案 + 列表 / 删除 / 恢复 / 无效输入 / 真实 CMD 启动器
# + 移动/索引失败注入、继续删除、回滚、同名冲突、重复恢复、空壳登记。
# 所有用例只在 tests\profile 与 tests\tmp 下的假档案里操作，不接触真实 DSH 数据。
# 用法： powershell -NoProfile -ExecutionPolicy Bypass -File run-tests.ps1

$ErrorActionPreference = 'Stop'

$here     = Split-Path -Parent $MyInvocation.MyCommand.Path
$project  = Split-Path -Parent $here
$toolPs1  = Join-Path $project 'src\DSH-SessionCleanup.ps1'
$dist     = Join-Path $project 'dist'
$toolCmd  = Join-Path $dist 'DSH-SessionKiller.cmd'
$profile_ = Join-Path $here 'profile'
$tmpDir   = Join-Path $here 'tmp'
$failures = New-Object System.Collections.Generic.List[string]
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

if (Test-Path -LiteralPath $tmpDir) { Remove-Item -LiteralPath $tmpDir -Recurse -Force }
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

$env:DSH_SKIP_APP_CHECK = '1'
$env:DSH_NO_PAUSE = '1'
$env:DSH_PROFILE_ROOT = $profile_

function Invoke-Child {
    param([string]$Exe, [string[]]$Arguments, [string]$InputText, [string]$Name, [string]$WorkingDir, [string]$ProfileRoot)
    $inFile  = Join-Path $tmpDir ($Name + '.in.txt')
    $outFile = Join-Path $tmpDir ($Name + '.out.txt')
    $errFile = Join-Path $tmpDir ($Name + '.err.txt')
    [IO.File]::WriteAllText($inFile, $InputText, (New-Object System.Text.UTF8Encoding($false)))
    $sp = @{
        FilePath               = $Exe
        ArgumentList           = $Arguments
        RedirectStandardInput  = $inFile
        RedirectStandardOutput = $outFile
        RedirectStandardError  = $errFile
        Wait                   = $true
        PassThru               = $true
        NoNewWindow            = $true
    }
    if ($WorkingDir) { $sp['WorkingDirectory'] = $WorkingDir }
    $oldRoot = $env:DSH_PROFILE_ROOT
    if ($ProfileRoot) { $env:DSH_PROFILE_ROOT = $ProfileRoot }
    try { $p = Start-Process @sp } finally { if ($ProfileRoot) { $env:DSH_PROFILE_ROOT = $oldRoot } }
    $out = ''
    $err = ''
    if (Test-Path -LiteralPath $outFile) { $out = [IO.File]::ReadAllText($outFile, [Text.Encoding]::UTF8) }
    if (Test-Path -LiteralPath $errFile) { $err = [IO.File]::ReadAllText($errFile, [Text.Encoding]::UTF8) }
    Write-Host ''
    Write-Host ('---------- [{0}] exit={1} ----------' -f $Name, $p.ExitCode) -ForegroundColor Magenta
    Write-Host $out
    if ($err.Trim()) { Write-Host ('[stderr] ' + $err) -ForegroundColor DarkYellow }
    return [pscustomobject]@{ ExitCode = $p.ExitCode; Out = $out; Err = $err }
}

function Check {
    param([string]$Name, [scriptblock]$Test)
    try {
        if (& $Test) {
            Write-Host ('  PASS  ' + $Name) -ForegroundColor Green
        } else {
            Write-Host ('  FAIL  ' + $Name) -ForegroundColor Red
            $failures.Add($Name) | Out-Null
        }
    } catch {
        Write-Host ('  FAIL  ' + $Name + '  -> ' + $_.Exception.Message) -ForegroundColor Red
        $failures.Add($Name) | Out-Null
    }
}

function Read-Ws {
    $p = Join-Path $profile_ 'storages\workspace.json'
    return ([IO.File]::ReadAllText($p, [Text.Encoding]::UTF8) | ConvertFrom-Json)
}

function Read-WsAt {
    param([string]$Root)
    $p = Join-Path $Root 'storages\workspace.json'
    return ([IO.File]::ReadAllText($p, [Text.Encoding]::UTF8) | ConvertFrom-Json)
}

function Read-ManifestAt {
    param([string]$BatchDir)
    return ([IO.File]::ReadAllText((Join-Path $BatchDir 'manifest.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json)
}

function Get-BatchDirs {
    param([string]$Root)
    $trash = Join-Path $Root 'trash'
    if (-not (Test-Path -LiteralPath $trash)) { return @() }
    return @(Get-ChildItem -LiteralPath $trash -Directory | Sort-Object Name)
}

# 模拟“数据与索引已落盘、但清单还没收尾”的崩溃窗口：batch 仍是删除未完成。
function Set-InterruptedDeleteManifest {
    param([string]$BatchDir)
    $m = Read-ManifestAt $BatchDir
    $m.state = 'incomplete'
    $m.indexState = 'pending'
    $m.error = '模拟中断：数据与索引已落盘，清单未收尾'
    [IO.File]::WriteAllText((Join-Path $BatchDir 'manifest.json'), ($m | ConvertTo-Json -Depth 12), $utf8NoBom)
}

# 每个新场景都从 make-fixture.ps1 生成独立的假档案；不动主 profile。
function New-IsolatedProfile {
    param([string]$Name)
    $root = Join-Path $tmpDir $Name
    $fxOut = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'make-fixture.ps1') -Root $root 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Host ($fxOut | Out-String)
        throw ('隔离 fixture 生成失败：' + $Name)
    }
    # 与主流程一样固定排序时间：行号 1=ffffffff(子代理) 2=s1 3=s4 4=s2(归档) 5=s3(置顶) 6=s6 7=ghost。
    $sr = Join-Path $root 'sessions'
    Get-ChildItem $sr -Recurse -Directory | ForEach-Object { $_.LastWriteTime = (Get-Date).AddHours(-3) }
    $orph = Join-Path $sr '--D-dsh--\ffffffff-5555-5555-5555-555555555555'
    if (Test-Path -LiteralPath $orph) { (Get-Item -LiteralPath $orph).LastWriteTime = (Get-Date).AddMinutes(-5) }
    return $root
}

# ---------------------------------------------------------------- 1. 造档案
$fxOut = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'make-fixture.ps1') -Root $profile_ 2>&1
$fxRc = $LASTEXITCODE
if ($fxRc -ne 0) {
    Write-Host ('fixture 生成失败，exit={0}' -f $fxRc) -ForegroundColor Red
    Write-Host ($fxOut | Out-String)
    throw 'fixture 生成失败'
}

# 让无缓存的会话也有稳定的排序时间，避免依赖工作目录写入时刻
$sessRoot = Join-Path $profile_ 'sessions'
Get-ChildItem $sessRoot -Recurse -Directory | ForEach-Object {
    $_.LastWriteTime = (Get-Date).AddHours(-3)
}
# 单独把“子代理”目录时间设新一点（对应 now-5min）
$orphan = Join-Path $sessRoot '--D-dsh--\ffffffff-5555-5555-5555-555555555555'
if (Test-Path $orphan) { (Get-Item $orphan).LastWriteTime = (Get-Date).AddMinutes(-5) }

# ---------------------------------------------------------------- 2. 只列表
$r1 = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "q`r`n" -Name 'list-only'
Check '列表退出码为 0' { $r1.ExitCode -eq 0 }
Check '列表包含中文标题' { $r1.Out -like '*中文标题测试*' }
Check '列表显示归档标记' { $r1.Out -like '*归档*' }
Check '列表显示“共 7 个对话”' { $r1.Out -like '*共 7 个对话*' }

# ---------------------------------------------------------------- 2b. dry-run
$env:DSH_DRYRUN = '1'
$rDry = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "1`r`ny`r`n" -Name 'dry-run'
$env:DSH_DRYRUN = ''
Check 'dry-run 输出预览' { $rDry.Out -like '*dry-run*' }
Check 'dry-run 不创建回收站' { -not (Test-Path (Join-Path $profile_ 'trash')) }
Check 'dry-run 不移动会话目录' { Test-Path (Join-Path $sessRoot '--D-dsh--\session-11111111-1111-1111-1111-111111111111') }

# ---------------------------------------------------------------- 3. 删除 #2 #5
$r2 = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "2 4`r`ny`r`n" -Name 'delete-two'
Check '删除退出码为 0' { $r2.ExitCode -eq 0 }
Check '删除输出“已删除 2 个对话”' { $r2.Out -like '*已删除 2 个对话*' }

$s1 = 'session-11111111-1111-1111-1111-111111111111'
$s2 = 'session-22222222-2222-2222-2222-222222222222'
$s3 = 'session-33333333-3333-3333-3333-333333333333'
$s6 = 'session-66666666-6666-6666-6666-666666666666'
$ghost = 'session-dead-dead-dead-dead-deaddeaddead'

Check 's1 会话目录已移走' { -not (Test-Path (Join-Path $sessRoot "--D-dsh--\$s1")) }
Check 's2 会话目录已移走' { -not (Test-Path (Join-Path $sessRoot "--D-dsh--\$s2")) }
Check 's3 会话目录保留' { Test-Path (Join-Path $sessRoot "--D-dsh--\$s3") }
Check 's6 会话目录保留' { Test-Path (Join-Path $sessRoot "--D-dsh--\$s6") }
Check 's1 缓存记录已移走' { -not (Test-Path (Join-Path $profile_ "storages\session_projcache\sessions\$s1.json")) }
Check 's2 缓存记录已移走' { -not (Test-Path (Join-Path $profile_ "storages\session_projcache\sessions\$s2.json")) }
Check 's3 缓存记录保留' { Test-Path (Join-Path $profile_ "storages\session_projcache\sessions\$s3.json") }

$ws = Read-Ws
$wsA = $ws.tables.workspaces.'aaaaaaaa-1111-2222-3333-444444444444'
Check '工作区索引去掉了 s1' { @($wsA.sessionIds) -notcontains $s1 }
Check '工作区索引去掉了 s2' { @($wsA.sessionIds) -notcontains $s2 }
Check '工作区索引仍保留 s3' { @($wsA.sessionIds) -contains $s3 }
Check '工作区索引仍保留 ghost 登记' { @($wsA.sessionIds) -contains $ghost }
Check '归档列表已清空' { @($ws.global.archivedSessionIds).Count -eq 0 }
Check '置顶列表仍是 s3' { (@($ws.global.pinnedSessionIds) -join ',') -eq $s3 }
Check '第二个工作区未被破坏' { @($ws.tables.workspaces.'bbbbbbbb-1111-2222-3333-444444444444'.sessionIds).Count -eq 1 }

$trashDir = Join-Path $profile_ 'trash'
$batches = @()
if (Test-Path $trashDir) { $batches = @(Get-ChildItem $trashDir -Directory) }
Check '回收站有 1 个批次' { $batches.Count -eq 1 }
$batch = $batches[0]
Check '批次里有 manifest.json' { Test-Path (Join-Path $batch.FullName 'manifest.json') }
Check '批次里有 workspace.json 备份' { Test-Path (Join-Path $batch.FullName 'workspace.json.bak') }
Check '批次里有 s1 的日志目录' { Test-Path (Join-Path $batch.FullName "sessions\--D-dsh--\$s1\session.v4.jsonl.zstd") }
Check '批次里有 s2 的缓存记录' { Test-Path (Join-Path $batch.FullName "storages\session_projcache\sessions\$s2.json") }
$mf = [IO.File]::ReadAllText((Join-Path $batch.FullName 'manifest.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json
Check 'manifest 记录 2 条' { @($mf.items).Count -eq 2 }

# ---------------------------------------------------------------- 4. 恢复
$r3 = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`n" -Name 'restore'
Check '恢复退出码为 0' { $r3.ExitCode -eq 0 }
Check 's1 目录已恢复' { Test-Path (Join-Path $sessRoot "--D-dsh--\$s1\session.v4.jsonl.zstd") }
Check 's2 目录已恢复' { Test-Path (Join-Path $sessRoot "--D-dsh--\$s2\session.v4.jsonl.zstd") }
Check 's1 缓存已恢复' { Test-Path (Join-Path $profile_ "storages\session_projcache\sessions\$s1.json") }
Check 's2 缓存已恢复' { Test-Path (Join-Path $profile_ "storages\session_projcache\sessions\$s2.json") }
$ws2 = Read-Ws
$wsA2 = $ws2.tables.workspaces.'aaaaaaaa-1111-2222-3333-444444444444'
Check '侧栏登记已恢复 s1' { @($wsA2.sessionIds) -contains $s1 }
Check '侧栏登记已恢复 s2' { @($wsA2.sessionIds) -contains $s2 }
Check '归档状态已恢复 s2' { @($ws2.global.archivedSessionIds) -contains $s2 }

# ---------------------------------------------------------------- 5. 无效输入 + 删除空壳登记
$r4 = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "99`r`nq`r`n" -Name 'bad-input'
Check '越界输入被拒绝' { $r4.Out -like '*输入无法识别*' }
Check '越界输入后正常退出' { $r4.ExitCode -eq 0 }

$r5 = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "7`r`ny`r`n" -Name 'delete-ghost'
Check '空壳登记删除成功' { $r5.Out -like '*已删除 1 个对话*' }
$ws3 = Read-Ws
Check '空壳 id 已从索引移除' { @($ws3.tables.workspaces.'aaaaaaaa-1111-2222-3333-444444444444'.sessionIds) -notcontains $ghost }

# 空壳登记（没有数据文件，只有索引成员）恢复：保留原场景，并明确计为“仅索引条目”
$ghostBatches = @(Get-BatchDirs $profile_)
$ghostBatch = ''
if ($ghostBatches.Count -ge 1) { $ghostBatch = $ghostBatches[$ghostBatches.Count - 1].FullName }
$ghostManifest = $null
if ($ghostBatch -and (Test-Path -LiteralPath (Join-Path $ghostBatch 'manifest.json'))) { $ghostManifest = Read-ManifestAt $ghostBatch }
Check '空壳登记批次清单只记录 1 个 ghost 条目' { $null -ne $ghostManifest -and @($ghostManifest.items).Count -eq 1 -and @($ghostManifest.items | Where-Object { $_.sessionId -eq $ghost }).Count -eq 1 }

$rGhost = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`n" -Name 'restore-ghost'
Check '空壳登记恢复退出码为 0' { $rGhost.ExitCode -eq 0 }
Check '空壳登记恢复报告为仅索引条目' { $rGhost.Out -like '*仅索引条目 1 个*' -and $rGhost.Out -like '*恢复 1 个对话*' }
Check '空壳登记恢复报告冲突 0 个、移动 0 项' { $rGhost.Out -like '*冲突 0 个*' -and $rGhost.Out -like '*移动了 0 项数据*' -and $rGhost.Out -like '*全部恢复*' }
$ws3b = Read-Ws
Check '空壳 id 已恢复到工作区索引' { @($ws3b.tables.workspaces.'aaaaaaaa-1111-2222-3333-444444444444'.sessionIds) -contains $ghost }
Check '空壳恢复没有伪造数据目录或缓存' { -not (Test-Path -LiteralPath (Join-Path $profile_ "sessions\--D-dsh--\$ghost")) -and -not (Test-Path -LiteralPath (Join-Path $profile_ "storages\session_projcache\sessions\$ghost.json")) }

$rGhost2 = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`n" -Name 'restore-ghost-repeat'
Check '重复恢复空壳：报告恢复 0 个、已恢复过 1 个' { $rGhost2.Out -like '*恢复 0 个对话*' -and $rGhost2.Out -like '*已恢复过 1 个*' -and $rGhost2.Out -like '*移动了 0 项数据*' }
$ws3c = Read-Ws
Check '重复恢复空壳：索引里不出现重复条目' { @($ws3c.tables.workspaces.'aaaaaaaa-1111-2222-3333-444444444444'.sessionIds | Where-Object { $_ -eq $ghost }).Count -eq 1 }

# ---------------------------------------------------------------- 6. 真实 CMD 启动器
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'make-fixture.ps1') -Root $profile_ | Out-Null
$r6 = Invoke-Child -Exe 'cmd.exe' -Arguments @('/c', (Split-Path $toolCmd -Leaf)) -InputText "q`r`n" -Name 'desktop-cmd' -WorkingDir $dist
Check 'CMD 启动器存在' { Test-Path -LiteralPath $toolCmd }
Check 'CMD 启动器退出码为 0' { $r6.ExitCode -eq 0 }
Check 'CMD 启动器成功打印列表' { $r6.Out -like '*共 7 个对话*' }
Check 'CMD 启动器中文未乱码' { $r6.Out -like '*中文标题测试*' }
Check 'CMD 启动器未留下临时脚本' { @(Get-ChildItem $env:TEMP -Filter 'dsh-cleanup-*.ps1' -ErrorAction SilentlyContinue).Count -eq 0 }

# ================================================================
# 以下全部使用 tests\tmp 下各自的隔离假档案；不接触真实 DSH 数据。
# 行号约定（与主流程相同）：1=ffffffff 2=s1 3=s4 4=s2(归档) 5=s3(置顶) 6=s6 7=ghost
# ================================================================
$s4 = 'session-44444444-4444-4444-4444-444444444444'
$wsAId = 'aaaaaaaa-1111-2222-3333-444444444444'
$wsBId = 'bbbbbbbb-1111-2222-3333-444444444444'

# ---------------------------------------------------------------- 7. 第二次移动失败：清单+索引备份先落盘，逐项进度可继续删除
$rootMove = New-IsolatedProfile 'move2-resume'
$s4CacheMove = Join-Path $rootMove "storages\session_projcache\sessions\$s4.json"
$s4DirMove = Join-Path $rootMove "sessions\--D-work-proj--\$s4"
# 只读共享锁：列表还能读到缓存，但 Move-Item 无法移走它 → 模拟第二次移动失败。
$lock = [IO.File]::Open($s4CacheMove, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try {
    $rMoveFail = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "2 3`r`ny`r`n" -Name 'move2-fail' -ProfileRoot $rootMove
} finally { $lock.Close() }
Check '第二次移动失败：退出码非 0' { $rMoveFail.ExitCode -ne 0 }
Check '第二次移动失败：提示未完成且给出继续/回滚办法' { $rMoveFail.Out -like '*删除未完成*' -and $rMoveFail.Out -like '*继续*' -and $rMoveFail.Out -like '*回滚*' }
$bMove = @(Get-BatchDirs $rootMove)
$bMovePath = ''
if ($bMove.Count -eq 1) { $bMovePath = $bMove[0].FullName }
$mMove = $null
if ($bMovePath -and (Test-Path -LiteralPath (Join-Path $bMovePath 'manifest.json'))) { $mMove = Read-ManifestAt $bMovePath }
Check '第二次移动失败：移动前已持久化批次 manifest' { $null -ne $mMove }
Check '第二次移动失败：移动前已备份 workspace.json' { $bMovePath -ne '' -and (Test-Path -LiteralPath (Join-Path $bMovePath 'workspace.json.bak')) }
Check '第二次移动失败：批次状态为 incomplete' { $null -ne $mMove -and $mMove.state -eq 'incomplete' }
Check '第二次移动失败：manifest 记录 2 项' { $null -ne $mMove -and @($mMove.items).Count -eq 2 }
$miS1 = $null; $miS4 = $null
if ($null -ne $mMove) {
    $miS1 = @($mMove.items | Where-Object { $_.sessionId -eq $s1 })[0]
    $miS4 = @($mMove.items | Where-Object { $_.sessionId -eq $s4 })[0]
}
Check '第二次移动失败：首项 dir/cache 进度已落盘为 moved' { $null -ne $miS1 -and $miS1.dirState -eq 'moved' -and $miS1.cacheState -eq 'moved' }
Check '第二次移动失败：第二项 dir 已 moved、cache 仍 pending' { $null -ne $miS4 -and $miS4.dirState -eq 'moved' -and $miS4.cacheState -eq 'pending' }
Check '第二次移动失败：s1 数据已在回收站' { $bMovePath -ne '' -and (Test-Path -LiteralPath (Join-Path $bMovePath "sessions\--D-dsh--\$s1\session.v4.jsonl.zstd")) -and (Test-Path -LiteralPath (Join-Path $bMovePath "storages\session_projcache\sessions\$s1.json")) }
Check '第二次移动失败：s4 目录在回收站、缓存仍在原位' { -not (Test-Path -LiteralPath $s4DirMove) -and (Test-Path -LiteralPath $s4CacheMove) -and $bMovePath -ne '' -and (Test-Path -LiteralPath (Join-Path $bMovePath "sessions\--D-work-proj--\$s4\session.v4.jsonl.zstd")) }
$wsMove = Read-WsAt $rootMove
Check '第二次移动失败：工作区索引尚未改动' { (@($wsMove.tables.workspaces.$wsAId.sessionIds) -contains $s1) -and (@($wsMove.tables.workspaces.$wsBId.sessionIds) -contains $s4) }

$rResume = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nc`r`n" -Name 'move2-resume-continue' -ProfileRoot $rootMove
Check '继续删除：退出码为 0' { $rResume.ExitCode -eq 0 }
Check '继续删除：报告继续完成并已删除 2 个对话' { $rResume.Out -like '*继续完成删除*' -and $rResume.Out -like '*已删除 2 个对话*' }
$mMove2 = $null
if ($bMovePath -and (Test-Path -LiteralPath (Join-Path $bMovePath 'manifest.json'))) { $mMove2 = Read-ManifestAt $bMovePath }
Check '继续删除：批次状态 deleted、indexState applied' { $null -ne $mMove2 -and $mMove2.state -eq 'deleted' -and $mMove2.indexState -eq 'applied' }
Check '继续删除：s1/s4 数据均不在原位' { -not (Test-Path -LiteralPath (Join-Path $rootMove "sessions\--D-dsh--\$s1")) -and -not (Test-Path -LiteralPath $s4DirMove) -and -not (Test-Path -LiteralPath $s4CacheMove) }
$wsMoveAfter = Read-WsAt $rootMove
Check '继续删除：s1/s4 均从工作区索引移除' { (@($wsMoveAfter.tables.workspaces.$wsAId.sessionIds) -notcontains $s1) -and (@($wsMoveAfter.tables.workspaces.$wsBId.sessionIds) -notcontains $s4) }
Check '继续删除：manifest 两项状态均为 moved' { $null -ne $mMove2 -and @($mMove2.items | Where-Object { $_.dirState -eq 'moved' -and $_.cacheState -eq 'moved' }).Count -eq 2 }

# ---------------------------------------------------------------- 8. 第二次移动失败：回滚到删除前
$rootRb = New-IsolatedProfile 'move2-rollback'
$s1DirRb = Join-Path $rootRb "sessions\--D-dsh--\$s1"
$s4DirRb = Join-Path $rootRb "sessions\--D-work-proj--\$s4"
$s4CacheRb = Join-Path $rootRb "storages\session_projcache\sessions\$s4.json"
$wsRbPath = Join-Path $rootRb 'storages\workspace.json'
$wsRbBefore = [IO.File]::ReadAllText($wsRbPath, [Text.Encoding]::UTF8)
$s1HashRb = (Get-FileHash -LiteralPath (Join-Path $s1DirRb 'session.v4.jsonl.zstd') -Algorithm SHA256).Hash
$lock = [IO.File]::Open($s4CacheRb, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try {
    $rRbFail = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "2 3`r`ny`r`n" -Name 'move2-fail-rollback' -ProfileRoot $rootRb
} finally { $lock.Close() }
Check '回滚场景：第二次移动失败退出码非 0' { $rRbFail.ExitCode -ne 0 }
$bRb = @(Get-BatchDirs $rootRb)
$bRbPath = ''
if ($bRb.Count -eq 1) { $bRbPath = $bRb[0].FullName }
$rRb = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nb`r`n" -Name 'move2-rollback' -ProfileRoot $rootRb
Check '回滚：退出码为 0 且输出已回滚' { $rRb.ExitCode -eq 0 -and $rRb.Out -like '*已回滚*' -and $rRb.Out -like '*移回 3 项数据*' }
Check '回滚：s1/s4 的目录与缓存回到原位' { (Test-Path -LiteralPath (Join-Path $s1DirRb 'session.v4.jsonl.zstd')) -and (Test-Path -LiteralPath (Join-Path $rootRb "storages\session_projcache\sessions\$s1.json")) -and (Test-Path -LiteralPath (Join-Path $s4DirRb 'session.v4.jsonl.zstd')) -and (Test-Path -LiteralPath $s4CacheRb) }
Check '回滚：数据内容未变' { (Get-FileHash -LiteralPath (Join-Path $s1DirRb 'session.v4.jsonl.zstd') -Algorithm SHA256).Hash -eq $s1HashRb }
Check '回滚：工作区索引与删除前逐字节一致' { [IO.File]::ReadAllText($wsRbPath, [Text.Encoding]::UTF8) -eq $wsRbBefore }
$wsRbAfter = Read-WsAt $rootRb
Check '回滚：索引仍保留 s1/s4、归档 s2、置顶 s3' { (@($wsRbAfter.tables.workspaces.$wsAId.sessionIds) -contains $s1) -and (@($wsRbAfter.tables.workspaces.$wsBId.sessionIds) -contains $s4) -and (@($wsRbAfter.global.archivedSessionIds) -contains $s2) -and (@($wsRbAfter.global.pinnedSessionIds) -contains $s3) }
$mRb = $null
if ($bRbPath -and (Test-Path -LiteralPath (Join-Path $bRbPath 'manifest.json'))) { $mRb = Read-ManifestAt $bRbPath }
Check '回滚：批次状态 rolled_back' { $null -ne $mRb -and $mRb.state -eq 'rolled_back' }
$mRbS1 = $null; $mRbS4 = $null
if ($null -ne $mRb) {
    $mRbS1 = @($mRb.items | Where-Object { $_.sessionId -eq $s1 })[0]
    $mRbS4 = @($mRb.items | Where-Object { $_.sessionId -eq $s4 })[0]
}
Check '回滚：manifest 记录 returned 进度（未移的缓存仍 pending）' { $null -ne $mRbS1 -and $mRbS1.dirState -eq 'returned' -and $mRbS1.cacheState -eq 'returned' -and $null -ne $mRbS4 -and $mRbS4.dirState -eq 'returned' -and $mRbS4.cacheState -eq 'pending' }
Check '回滚：回收站批次不再保留会话数据文件' { $bRbPath -ne '' -and @(Get-ChildItem -LiteralPath $bRbPath -Recurse -File | Where-Object { $_.Name -ne 'manifest.json' -and $_.Name -ne 'workspace.json.bak' }).Count -eq 0 }

# ---------------------------------------------------------------- 9. 索引写入失败：数据已移走但索引未写，可继续删除
$rootIdx = New-IsolatedProfile 'index-fail-resume'
$wsIdxPath = Join-Path $rootIdx 'storages\workspace.json'
$wsIdxBefore = [IO.File]::ReadAllText($wsIdxPath, [Text.Encoding]::UTF8)
$lock = [IO.File]::Open($wsIdxPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try {
    $rIdxFail = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "4`r`ny`r`n" -Name 'index-fail' -ProfileRoot $rootIdx
} finally { $lock.Close() }
Check '索引写入失败：退出码非 0 且提示删除未完成' { $rIdxFail.ExitCode -ne 0 -and $rIdxFail.Out -like '*删除未完成*' }
$bIdx = @(Get-BatchDirs $rootIdx)
$bIdxPath = ''
if ($bIdx.Count -eq 1) { $bIdxPath = $bIdx[0].FullName }
$mIdx = $null
if ($bIdxPath -and (Test-Path -LiteralPath (Join-Path $bIdxPath 'manifest.json'))) { $mIdx = Read-ManifestAt $bIdxPath }
Check '索引写入失败：已留下 manifest 和 workspace 备份' { $null -ne $mIdx -and (Test-Path -LiteralPath (Join-Path $bIdxPath 'workspace.json.bak')) }
Check '索引写入失败：批次状态 incomplete、indexState pending' { $null -ne $mIdx -and $mIdx.state -eq 'incomplete' -and $mIdx.indexState -eq 'pending' }
Check '索引写入失败：s2 数据已全部移入回收站' { -not (Test-Path -LiteralPath (Join-Path $rootIdx "sessions\--D-dsh--\$s2")) -and -not (Test-Path -LiteralPath (Join-Path $rootIdx "storages\session_projcache\sessions\$s2.json")) -and $bIdxPath -ne '' -and (Test-Path -LiteralPath (Join-Path $bIdxPath "sessions\--D-dsh--\$s2\session.v4.jsonl.zstd")) }
Check '索引写入失败：工作区索引原样未改' { [IO.File]::ReadAllText($wsIdxPath, [Text.Encoding]::UTF8) -eq $wsIdxBefore }
Check '索引写入失败：没有遗留 workspace.json.tmp' { -not (Test-Path -LiteralPath ($wsIdxPath + '.tmp')) }
$mIdxItem = $null
if ($null -ne $mIdx) { $mIdxItem = @($mIdx.items)[0] }
Check '索引写入失败：manifest 进度为 moved/moved' { $null -ne $mIdxItem -and $mIdxItem.dirState -eq 'moved' -and $mIdxItem.cacheState -eq 'moved' }

$rIdxResume = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nc`r`n" -Name 'index-fail-continue' -ProfileRoot $rootIdx
Check '索引失败后继续：退出码为 0 且报告已删除 1 个对话' { $rIdxResume.ExitCode -eq 0 -and $rIdxResume.Out -like '*已删除 1 个对话*' }
$mIdx2 = $null
if ($bIdxPath -and (Test-Path -LiteralPath (Join-Path $bIdxPath 'manifest.json'))) { $mIdx2 = Read-ManifestAt $bIdxPath }
Check '索引失败后继续：状态 deleted、indexState applied' { $null -ne $mIdx2 -and $mIdx2.state -eq 'deleted' -and $mIdx2.indexState -eq 'applied' }
$wsIdxFinal = Read-WsAt $rootIdx
Check '索引失败后继续：s2 已从工作区与归档列表移除' { (@($wsIdxFinal.tables.workspaces.$wsAId.sessionIds) -notcontains $s2) -and (@($wsIdxFinal.global.archivedSessionIds) -notcontains $s2) }
Check '索引失败后继续：归档列表清空、置顶 s3 保留' { @($wsIdxFinal.global.archivedSessionIds).Count -eq 0 -and (@($wsIdxFinal.global.pinnedSessionIds) -join ',') -eq $s3 }

# ---------------------------------------------------------------- 10. 索引写入失败：回滚删除
$rootIdxRb = New-IsolatedProfile 'index-fail-rollback'
$wsRb2Path = Join-Path $rootIdxRb 'storages\workspace.json'
$wsRb2Before = [IO.File]::ReadAllText($wsRb2Path, [Text.Encoding]::UTF8)
$s3DirRb2 = Join-Path $rootIdxRb "sessions\--D-dsh--\$s3"
$s3CacheRb2 = Join-Path $rootIdxRb "storages\session_projcache\sessions\$s3.json"
$lock = [IO.File]::Open($wsRb2Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try {
    $rIdxRbFail = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "5`r`ny`r`n" -Name 'index-fail-rollback' -ProfileRoot $rootIdxRb
} finally { $lock.Close() }
Check '索引失败回滚：删除失败退出码非 0' { $rIdxRbFail.ExitCode -ne 0 }
$bIdxRb = @(Get-BatchDirs $rootIdxRb)
$bIdxRbPath = ''
if ($bIdxRb.Count -eq 1) { $bIdxRbPath = $bIdxRb[0].FullName }
$rIdxRb = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nb`r`n" -Name 'index-fail-do-rollback' -ProfileRoot $rootIdxRb
Check '索引失败回滚：退出码为 0 且输出已回滚' { $rIdxRb.ExitCode -eq 0 -and $rIdxRb.Out -like '*已回滚*' }
Check '索引失败回滚：s3 目录和缓存回到原位' { (Test-Path -LiteralPath (Join-Path $s3DirRb2 'session.v4.jsonl.zstd')) -and (Test-Path -LiteralPath $s3CacheRb2) }
Check '索引失败回滚：工作区索引逐字节恢复' { [IO.File]::ReadAllText($wsRb2Path, [Text.Encoding]::UTF8) -eq $wsRb2Before }
Check '索引失败回滚：置顶 s3 仍保留' { @((Read-WsAt $rootIdxRb).global.pinnedSessionIds) -contains $s3 }
$mIdxRb = $null
if ($bIdxRbPath -and (Test-Path -LiteralPath (Join-Path $bIdxRbPath 'manifest.json'))) { $mIdxRb = Read-ManifestAt $bIdxRbPath }
Check '索引失败回滚：批次状态 rolled_back' { $null -ne $mIdxRb -and $mIdxRb.state -eq 'rolled_back' }
Check '索引失败回滚：无遗留 tmp 且回收站无数据文件' { -not (Test-Path -LiteralPath ($wsRb2Path + '.tmp')) -and $bIdxRbPath -ne '' -and @(Get-ChildItem -LiteralPath $bIdxRbPath -Recurse -File | Where-Object { $_.Name -ne 'manifest.json' -and $_.Name -ne 'workspace.json.bak' }).Count -eq 0 }

# ---------------------------------------------------------------- 11. 恢复冲突 / 部分恢复 / 已恢复过 / 重复恢复
$rootRes = New-IsolatedProfile 'restore-states'
$rResDel = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "4 5`r`ny`r`n" -Name 'restore-states-delete' -ProfileRoot $rootRes
Check '恢复场景：先删除归档 s2 与置顶 s3' { $rResDel.ExitCode -eq 0 -and $rResDel.Out -like '*已删除 2 个对话*' }
$bRes = @(Get-BatchDirs $rootRes)
$bResPath = ''
if ($bRes.Count -eq 1) { $bResPath = $bRes[0].FullName }
$wsResAfterDel = Read-WsAt $rootRes
Check '恢复场景：删除后 s2/s3 不在索引、归档与置顶已清' { (@($wsResAfterDel.tables.workspaces.$wsAId.sessionIds) -notcontains $s2) -and (@($wsResAfterDel.tables.workspaces.$wsAId.sessionIds) -notcontains $s3) -and (@($wsResAfterDel.global.archivedSessionIds).Count -eq 0) -and (@($wsResAfterDel.global.pinnedSessionIds).Count -eq 0) }

# 用同名的新数据占住 s2/s3 的原位置（目录 + 缓存）
$s2DirRes = Join-Path $rootRes "sessions\--D-dsh--\$s2"
$s3DirRes = Join-Path $rootRes "sessions\--D-dsh--\$s3"
$s2CacheRes = Join-Path $rootRes "storages\session_projcache\sessions\$s2.json"
$s3CacheRes = Join-Path $rootRes "storages\session_projcache\sessions\$s3.json"
foreach ($d in @($s2DirRes, $s3DirRes)) {
    New-Item -ItemType Directory -Path $d -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $d 'same-name.txt'), 'NEW-TARGET', $utf8NoBom)
}
[IO.File]::WriteAllText($s2CacheRes, '{"sameName":"s2"}', $utf8NoBom)
[IO.File]::WriteAllText($s3CacheRes, '{"sameName":"s3"}', $utf8NoBom)

$rRes1 = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`n" -Name 'restore-all-conflict' -ProfileRoot $rootRes
Check '同名冲突：退出码为 0' { $rRes1.ExitCode -eq 0 }
Check '同名冲突：正确报告恢复 0 个对话、移动 0 项' { $rRes1.Out -like '*恢复 0 个对话*' -and $rRes1.Out -like '*移动了 0 项数据*' -and $rRes1.Out -notlike '*恢复 1 个对话*' -and $rRes1.Out -notlike '*恢复 2 个对话*' }
Check '同名冲突：报告冲突 2 个且未恢复、未改索引' { $rRes1.Out -like '*冲突 2 个*' -and $rRes1.Out -like '*未恢复*' -and $rRes1.Out -like '*未改动*索引*' }
$wsRes1 = Read-WsAt $rootRes
$wsResA1 = @($wsRes1.tables.workspaces.$wsAId.sessionIds)
Check '同名冲突：跳过的数据项没有被加回工作区索引' { ($wsResA1 -notcontains $s2) -and ($wsResA1 -notcontains $s3) }
Check '同名冲突：跳过的归档项没有被加回归档列表' { @($wsRes1.global.archivedSessionIds) -notcontains $s2 }
Check '同名冲突：跳过的置顶项没有被加回置顶列表' { @($wsRes1.global.pinnedSessionIds) -notcontains $s3 }
Check '同名冲突：已有目标内容未被覆盖' { (Get-Content -LiteralPath (Join-Path $s2DirRes 'same-name.txt') -Raw) -eq 'NEW-TARGET' -and (Get-Content -LiteralPath (Join-Path $s3DirRes 'same-name.txt') -Raw) -eq 'NEW-TARGET' -and (Get-Content -LiteralPath $s2CacheRes -Raw) -eq '{"sameName":"s2"}' -and (Get-Content -LiteralPath $s3CacheRes -Raw) -eq '{"sameName":"s3"}' }
Check '同名冲突：回收站数据仍在批次里' { $bResPath -ne '' -and (Test-Path -LiteralPath (Join-Path $bResPath "sessions\--D-dsh--\$s2\session.v4.jsonl.zstd")) -and (Test-Path -LiteralPath (Join-Path $bResPath "sessions\--D-dsh--\$s3\session.v4.jsonl.zstd")) -and (Test-Path -LiteralPath (Join-Path $bResPath "storages\session_projcache\sessions\$s3.json")) }
$mRes1 = $null
if ($bResPath -and (Test-Path -LiteralPath (Join-Path $bResPath 'manifest.json'))) { $mRes1 = Read-ManifestAt $bResPath }
Check '同名冲突：批次保持可恢复，两项 restoreState=conflict' { $null -ne $mRes1 -and $mRes1.state -eq 'deleted' -and @($mRes1.items | Where-Object { $_.restoreState -eq 'conflict' }).Count -eq 2 }

# 只解决 s3 的同名冲突，s2 仍冲突 → 本批次部分恢复
Remove-Item -LiteralPath $s3DirRes -Recurse -Force
Remove-Item -LiteralPath $s3CacheRes -Force
$rRes2 = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`n" -Name 'restore-partial' -ProfileRoot $rootRes
Check '部分恢复：退出码为 0' { $rRes2.ExitCode -eq 0 }
Check '部分恢复：报告恢复 1 个、冲突 1 个、移动 2 项且为部分恢复' { $rRes2.Out -like '*恢复 1 个对话*' -and $rRes2.Out -like '*冲突 1 个*' -and $rRes2.Out -like '*移动了 2 项数据*' -and $rRes2.Out -like '*部分恢复*' }
$wsRes2 = Read-WsAt $rootRes
$wsResA2 = @($wsRes2.tables.workspaces.$wsAId.sessionIds)
Check '部分恢复：s3 的数据、索引与置顶已恢复' { (Test-Path -LiteralPath (Join-Path $s3DirRes 'session.v4.jsonl.zstd')) -and (Test-Path -LiteralPath $s3CacheRes) -and ($wsResA2 -contains $s3) -and (@($wsRes2.global.pinnedSessionIds) -contains $s3) }
Check '部分恢复：冲突的 s2 仍未被加回索引或归档' { ($wsResA2 -notcontains $s2) -and (@($wsRes2.global.archivedSessionIds) -notcontains $s2) }
Check '部分恢复：冲突的 s2 回收站数据与占用目标仍在' { $bResPath -ne '' -and (Test-Path -LiteralPath (Join-Path $bResPath "sessions\--D-dsh--\$s2\session.v4.jsonl.zstd")) -and (Test-Path -LiteralPath $s2DirRes) -and (Test-Path -LiteralPath $s2CacheRes) }
$mRes2 = $null
if ($bResPath -and (Test-Path -LiteralPath (Join-Path $bResPath 'manifest.json'))) { $mRes2 = Read-ManifestAt $bResPath }
Check '部分恢复：批次状态 partially_restored' { $null -ne $mRes2 -and $mRes2.state -eq 'partially_restored' }

# 再解决 s2 的冲突并重试 → 全部恢复，已恢复过的 s3 不重复计数
Remove-Item -LiteralPath $s2DirRes -Recurse -Force
Remove-Item -LiteralPath $s2CacheRes -Force
$rRes3 = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`n" -Name 'restore-finish' -ProfileRoot $rootRes
Check '补全恢复：退出码为 0' { $rRes3.ExitCode -eq 0 }
Check '补全恢复：报告恢复 1 个、已恢复过 1 个、冲突 0 个、移动 2 项' { $rRes3.Out -like '*恢复 1 个对话*' -and $rRes3.Out -like '*已恢复过 1 个*' -and $rRes3.Out -like '*冲突 0 个*' -and $rRes3.Out -like '*移动了 2 项数据*' }
$wsRes3 = Read-WsAt $rootRes
$wsResA3 = @($wsRes3.tables.workspaces.$wsAId.sessionIds)
Check '补全恢复：s2/s3 索引、归档、置顶全部恢复' { ($wsResA3 -contains $s2) -and ($wsResA3 -contains $s3) -and (@($wsRes3.global.archivedSessionIds) -contains $s2) -and (@($wsRes3.global.pinnedSessionIds) -contains $s3) }
Check '补全恢复：s2/s3 数据都回到原位' { (Test-Path -LiteralPath (Join-Path $s2DirRes 'session.v4.jsonl.zstd')) -and (Test-Path -LiteralPath $s2CacheRes) -and (Test-Path -LiteralPath (Join-Path $s3DirRes 'session.v4.jsonl.zstd')) -and (Test-Path -LiteralPath $s3CacheRes) }
$mRes3 = $null
if ($bResPath -and (Test-Path -LiteralPath (Join-Path $bResPath 'manifest.json'))) { $mRes3 = Read-ManifestAt $bResPath }
Check '补全恢复：批次状态 restored' { $null -ne $mRes3 -and $mRes3.state -eq 'restored' }

# 重复恢复：不再移动、不再写索引，正确报告“已恢复过”
$wsResTextBeforeRepeat = [IO.File]::ReadAllText((Join-Path $rootRes 'storages\workspace.json'), [Text.Encoding]::UTF8)
$s2CacheHashBeforeRepeat = (Get-FileHash -LiteralPath $s2CacheRes -Algorithm SHA256).Hash
$rRes4 = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`n" -Name 'restore-repeat' -ProfileRoot $rootRes
Check '重复恢复：退出码为 0' { $rRes4.ExitCode -eq 0 }
Check '重复恢复：报告恢复 0 个、已恢复过 2 个、移动 0 项、冲突 0 个' { $rRes4.Out -like '*恢复 0 个对话*' -and $rRes4.Out -like '*已恢复过 2 个*' -and $rRes4.Out -like '*移动了 0 项数据*' -and $rRes4.Out -like '*冲突 0 个*' }
Check '重复恢复：工作区索引逐字节未改' { [IO.File]::ReadAllText((Join-Path $rootRes 'storages\workspace.json'), [Text.Encoding]::UTF8) -eq $wsResTextBeforeRepeat }
Check '重复恢复：数据未再移动或覆盖' { (Get-FileHash -LiteralPath $s2CacheRes -Algorithm SHA256).Hash -eq $s2CacheHashBeforeRepeat }
$wsRes4 = Read-WsAt $rootRes
Check '重复恢复：索引无重复条目' { @($wsRes4.tables.workspaces.$wsAId.sessionIds | Where-Object { $_ -eq $s2 }).Count -eq 1 -and @($wsRes4.global.archivedSessionIds | Where-Object { $_ -eq $s2 }).Count -eq 1 -and @($wsRes4.global.pinnedSessionIds | Where-Object { $_ -eq $s3 }).Count -eq 1 }

# ---------------------------------------------------------------- 12. 部分恢复：数据项缺失时只移回现有项，不伪造索引
$rootPart = New-IsolatedProfile 'partial-missing'
$rPartDel = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "2`r`ny`r`n" -Name 'partial-delete' -ProfileRoot $rootPart
Check '部分恢复场景：先删除 s1' { $rPartDel.ExitCode -eq 0 -and $rPartDel.Out -like '*已删除 1 个对话*' }
$bPart = @(Get-BatchDirs $rootPart)
$bPartPath = ''
if ($bPart.Count -eq 1) { $bPartPath = $bPart[0].FullName }
if ($bPartPath) { Remove-Item -LiteralPath (Join-Path $bPartPath "storages\session_projcache\sessions\$s1.json") -Force -ErrorAction SilentlyContinue }
$rPart = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`n" -Name 'partial-restore' -ProfileRoot $rootPart
Check '部分恢复：退出码为 0' { $rPart.ExitCode -eq 0 }
Check '部分恢复：报告恢复 0 个、部分恢复 1 个、移动 1 项' { $rPart.Out -like '*恢复 0 个对话*' -and $rPart.Out -like '*部分恢复 1 个*' -and $rPart.Out -like '*移动了 1 项数据*' }
Check '部分恢复：已有目录回到原位，缺失缓存未伪造' { (Test-Path -LiteralPath (Join-Path $rootPart "sessions\--D-dsh--\$s1\session.v4.jsonl.zstd")) -and -not (Test-Path -LiteralPath (Join-Path $rootPart "storages\session_projcache\sessions\$s1.json")) }
$wsPart = Read-WsAt $rootPart
Check '部分恢复：未把不完整的项加回工作区索引' { @($wsPart.tables.workspaces.$wsAId.sessionIds) -notcontains $s1 }
$mPart = $null
if ($bPartPath -and (Test-Path -LiteralPath (Join-Path $bPartPath 'manifest.json'))) { $mPart = Read-ManifestAt $bPartPath }
Check '部分恢复：批次标记 partially_restored、item 标为 partial' { $null -ne $mPart -and $mPart.state -eq 'partially_restored' -and @($mPart.items)[0].restoreState -eq 'partial' }

# ---------------------------------------------------------------- 13. 旧版 manifest（无 state/进度字段）仍可恢复
$rootLegacy = New-IsolatedProfile 'legacy-manifest'
$rLegDel = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "2`r`ny`r`n" -Name 'legacy-delete' -ProfileRoot $rootLegacy
Check '旧版 manifest 场景：先删除 s1' { $rLegDel.ExitCode -eq 0 -and $rLegDel.Out -like '*已删除 1 个对话*' }
$bLeg = @(Get-BatchDirs $rootLegacy)
$bLegPath = ''
if ($bLeg.Count -eq 1) { $bLegPath = $bLeg[0].FullName }
if ($bLegPath) {
    $legManifestPath = Join-Path $bLegPath 'manifest.json'
    $legRaw = [IO.File]::ReadAllText($legManifestPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    foreach ($k in @('schemaVersion', 'batchId', 'state', 'workspaceBackup', 'indexState', 'indexChanged', 'error', 'updatedAt', 'completedAt')) {
        $legRaw.PSObject.Properties.Remove($k)
    }
    foreach ($it in @($legRaw.items)) {
        foreach ($k in @('dirState', 'cacheState', 'restoreState')) { $it.PSObject.Properties.Remove($k) }
    }
    [IO.File]::WriteAllText($legManifestPath, ($legRaw | ConvertTo-Json -Depth 12), $utf8NoBom)
}
$rLegRes = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`n" -Name 'legacy-restore' -ProfileRoot $rootLegacy
Check '旧版 manifest：仍可恢复 s1 数据与索引' { $rLegRes.ExitCode -eq 0 -and $rLegRes.Out -like '*恢复 1 个对话*' -and (Test-Path -LiteralPath (Join-Path $rootLegacy "sessions\--D-dsh--\$s1\session.v4.jsonl.zstd")) -and (Test-Path -LiteralPath (Join-Path $rootLegacy "storages\session_projcache\sessions\$s1.json")) -and (@((Read-WsAt $rootLegacy).tables.workspaces.$wsAId.sessionIds) -contains $s1) }
$mLegAfter = $null
if ($bLegPath -and (Test-Path -LiteralPath (Join-Path $bLegPath 'manifest.json'))) { $mLegAfter = Read-ManifestAt $bLegPath }
Check '旧版 manifest：恢复后升级为 restored' { $null -ne $mLegAfter -and $mLegAfter.state -eq 'restored' }

# ================================================================
# 14. 当前列表只剩一条或清空全部：主菜单仍能进入回收站（恢复 / 继续 / 回滚）
# ================================================================

# 14a. 只剩一条（ghost）时仍可 r → 1 恢复前 6 条
$rootLast = New-IsolatedProfile 'last-one-left'
$rLastDel = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "1-6`r`ny`r`n" -Name 'last-one-delete' -ProfileRoot $rootLast
Check '只剩一条：删除前 6 条成功' { $rLastDel.ExitCode -eq 0 -and $rLastDel.Out -like '*已删除 6 个对话*' }
$rLastList = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "q`r`n" -Name 'last-one-list' -ProfileRoot $rootLast
Check '只剩一条：主菜单仍显示 1 个对话和回收站入口' { $rLastList.ExitCode -eq 0 -and $rLastList.Out -like '*共 1 个对话*' -and $rLastList.Out -like '*r = 回收站*' }
$rLastRes = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nq`r`n" -Name 'last-one-restore' -ProfileRoot $rootLast
Check '只剩一条：r → 1 恢复 6 个对话、移回 11 项数据' { $rLastRes.ExitCode -eq 0 -and $rLastRes.Out -like '*恢复 6 个对话*' -and $rLastRes.Out -like '*移动了 11 项数据*' }
$bLast = @(Get-BatchDirs $rootLast)
$mLast = $null
if ($bLast.Count -eq 1) { $mLast = Read-ManifestAt $bLast[0].FullName }
Check '只剩一条：恢复后批次 restored 且索引已落盘' { $null -ne $mLast -and $mLast.state -eq 'restored' -and $mLast.indexState -eq 'applied' }
$wsLastAfter = Read-WsAt $rootLast
Check '只剩一条：数据、归档、置顶与工作区登记恢复，ghost 仍保留' {
    (Test-Path -LiteralPath (Join-Path $rootLast "sessions\--D-dsh--\$s1\session.v4.jsonl.zstd")) -and
    (Test-Path -LiteralPath (Join-Path $rootLast "sessions\--D-work-proj--\$s4\session.v4.jsonl.zstd")) -and
    (Test-Path -LiteralPath (Join-Path $rootLast "storages\session_projcache\sessions\$s6.json")) -and
    (@($wsLastAfter.tables.workspaces.$wsAId.sessionIds) -contains $s1) -and
    (@($wsLastAfter.tables.workspaces.$wsBId.sessionIds) -contains $s4) -and
    (@($wsLastAfter.global.archivedSessionIds) -contains $s2) -and
    (@($wsLastAfter.global.pinnedSessionIds) -contains $s3) -and
    (@($wsLastAfter.tables.workspaces.$wsAId.sessionIds) -contains $ghost)
}

# 14b. 全选 7 条清空后，空列表仍可 r → 1 恢复全部（含 ghost）
$rootAll = New-IsolatedProfile 'empty-list-restore'
$rAllDel = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "1-7`r`ny`r`n" -Name 'all-delete' -ProfileRoot $rootAll
Check '清空全部：删除 7 个对话并移动 11 项数据' { $rAllDel.ExitCode -eq 0 -and $rAllDel.Out -like '*已删除 7 个对话*' -and $rAllDel.Out -like '*移动了 11 项数据*' }
$wsAllAfterDel = Read-WsAt $rootAll
Check '清空全部：数据目录与工作区索引均清空' {
    -not (Test-Path -LiteralPath (Join-Path $rootAll "sessions\--D-dsh--\$s1")) -and
    -not (Test-Path -LiteralPath (Join-Path $rootAll "sessions\--D-work-proj--\$s4")) -and
    @($wsAllAfterDel.tables.workspaces.$wsAId.sessionIds).Count -eq 0 -and
    @($wsAllAfterDel.tables.workspaces.$wsBId.sessionIds).Count -eq 0 -and
    @($wsAllAfterDel.global.archivedSessionIds).Count -eq 0 -and
    @($wsAllAfterDel.global.pinnedSessionIds).Count -eq 0
}
$bAll = @(Get-BatchDirs $rootAll)
$bAllPath = ''
if ($bAll.Count -eq 1) { $bAllPath = $bAll[0].FullName }
$rAllEmpty = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "1`r`nr`r`n1`r`nq`r`n" -Name 'empty-list-restore' -ProfileRoot $rootAll
Check '清空全部：空列表仍展示 r 入口，数字输入不再直接退出' { $rAllEmpty.ExitCode -eq 0 -and $rAllEmpty.Out -like '*没有找到任何对话*' -and $rAllEmpty.Out -like '*r = 回收站*' -and $rAllEmpty.Out -like '*当前没有可删除的对话*' }
Check '清空全部：空列表 r → 1 恢复 7 个对话（1 个仅索引、11 项数据）' { $rAllEmpty.Out -like '*恢复 7 个对话*' -and $rAllEmpty.Out -like '*仅索引条目 1 个*' -and $rAllEmpty.Out -like '*移动了 11 项数据*' }
$mAllAfter = $null
if ($bAllPath -and (Test-Path -LiteralPath (Join-Path $bAllPath 'manifest.json'))) { $mAllAfter = Read-ManifestAt $bAllPath }
Check '清空全部：恢复后批次 restored、indexState applied' { $null -ne $mAllAfter -and $mAllAfter.state -eq 'restored' -and $mAllAfter.indexState -eq 'applied' }
$wsAllAfterRes = Read-WsAt $rootAll
Check '清空全部：数据、侧栏登记、归档与置顶全部恢复，ghost 未伪造数据' {
    (Test-Path -LiteralPath (Join-Path $rootAll "sessions\--D-dsh--\$s1\session.v4.jsonl.zstd")) -and
    (Test-Path -LiteralPath (Join-Path $rootAll "storages\session_projcache\sessions\$s1.json")) -and
    (Test-Path -LiteralPath (Join-Path $rootAll "sessions\--D-dsh--\ffffffff-5555-5555-5555-555555555555\session.v4.jsonl.zstd")) -and
    (Test-Path -LiteralPath (Join-Path $rootAll "sessions\--D-work-proj--\$s4\session.v4.jsonl.zstd")) -and
    (Test-Path -LiteralPath (Join-Path $rootAll "storages\session_projcache\sessions\$s6.json")) -and
    (@($wsAllAfterRes.tables.workspaces.$wsAId.sessionIds) -contains $s1) -and
    (@($wsAllAfterRes.tables.workspaces.$wsAId.sessionIds) -contains $s2) -and
    (@($wsAllAfterRes.tables.workspaces.$wsAId.sessionIds) -contains $ghost) -and
    (@($wsAllAfterRes.tables.workspaces.$wsBId.sessionIds) -contains $s4) -and
    (@($wsAllAfterRes.global.archivedSessionIds) -contains $s2) -and
    (@($wsAllAfterRes.global.pinnedSessionIds) -contains $s3) -and
    -not (Test-Path -LiteralPath (Join-Path $rootAll "sessions\--D-dsh--\$ghost"))
}

# 14c. 空列表 + 未完成删除：r → 1 → c 继续完成删除
$rootEmptyCont = New-IsolatedProfile 'empty-list-continue'
$rEmptyContDel = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "1-7`r`ny`r`n" -Name 'empty-continue-delete' -ProfileRoot $rootEmptyCont
Check '空列表继续场景：先删除全部 7 条' { $rEmptyContDel.ExitCode -eq 0 -and $rEmptyContDel.Out -like '*已删除 7 个对话*' }
$bEmptyCont = @(Get-BatchDirs $rootEmptyCont)
$bEmptyContPath = ''
if ($bEmptyCont.Count -eq 1) { $bEmptyContPath = $bEmptyCont[0].FullName }
if ($bEmptyContPath) { Set-InterruptedDeleteManifest -BatchDir $bEmptyContPath }
$rEmptyCont = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nc`r`nq`r`n" -Name 'empty-list-continue' -ProfileRoot $rootEmptyCont
Check '空列表未完成删除：仍可 r → 1 → c 继续完成删除' { $rEmptyCont.ExitCode -eq 0 -and $rEmptyCont.Out -like '*该批次上次删除没有完成*' -and $rEmptyCont.Out -like '*继续完成删除*' -and $rEmptyCont.Out -like '*已删除 7 个对话*' }
$mEmptyContAfter = $null
if ($bEmptyContPath -and (Test-Path -LiteralPath (Join-Path $bEmptyContPath 'manifest.json'))) { $mEmptyContAfter = Read-ManifestAt $bEmptyContPath }
Check '空列表未完成删除：继续后批次 deleted、indexState applied' { $null -ne $mEmptyContAfter -and $mEmptyContAfter.state -eq 'deleted' -and $mEmptyContAfter.indexState -eq 'applied' }
$wsEmptyContAfter = Read-WsAt $rootEmptyCont
Check '空列表未完成删除：继续后数据仍在回收站、索引保持清空' {
    $bEmptyContPath -ne '' -and
    (Test-Path -LiteralPath (Join-Path $bEmptyContPath "sessions\--D-dsh--\$s1\session.v4.jsonl.zstd")) -and
    -not (Test-Path -LiteralPath (Join-Path $rootEmptyCont "sessions\--D-dsh--\$s1")) -and
    @($wsEmptyContAfter.tables.workspaces.$wsAId.sessionIds).Count -eq 0 -and
    @($wsEmptyContAfter.global.archivedSessionIds).Count -eq 0 -and
    @($wsEmptyContAfter.global.pinnedSessionIds).Count -eq 0
}

# 14d. 空列表 + 未完成删除：r → 1 → b 回滚到删除前
$rootEmptyRb = New-IsolatedProfile 'empty-list-rollback'
$wsEmptyRbPath = Join-Path $rootEmptyRb 'storages\workspace.json'
$wsEmptyRbBefore = [IO.File]::ReadAllText($wsEmptyRbPath, [Text.Encoding]::UTF8)
$rEmptyRbDel = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "1-7`r`ny`r`n" -Name 'empty-rollback-delete' -ProfileRoot $rootEmptyRb
Check '空列表回滚场景：先删除全部 7 条' { $rEmptyRbDel.ExitCode -eq 0 -and $rEmptyRbDel.Out -like '*已删除 7 个对话*' }
$bEmptyRb = @(Get-BatchDirs $rootEmptyRb)
$bEmptyRbPath = ''
if ($bEmptyRb.Count -eq 1) { $bEmptyRbPath = $bEmptyRb[0].FullName }
if ($bEmptyRbPath) { Set-InterruptedDeleteManifest -BatchDir $bEmptyRbPath }
$rEmptyRb = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nb`r`nq`r`n" -Name 'empty-list-rollback' -ProfileRoot $rootEmptyRb
Check '空列表未完成删除：仍可 r → 1 → b 回滚到删除前' { $rEmptyRb.ExitCode -eq 0 -and $rEmptyRb.Out -like '*已回滚*' -and $rEmptyRb.Out -like '*移回 11 项数据*' }
$mEmptyRbAfter = $null
if ($bEmptyRbPath -and (Test-Path -LiteralPath (Join-Path $bEmptyRbPath 'manifest.json'))) { $mEmptyRbAfter = Read-ManifestAt $bEmptyRbPath }
Check '空列表未完成删除：回滚后批次 rolled_back、indexState reverted' { $null -ne $mEmptyRbAfter -and $mEmptyRbAfter.state -eq 'rolled_back' -and $mEmptyRbAfter.indexState -eq 'reverted' }
Check '空列表未完成删除：回滚后索引逐字节恢复、数据全部回到原位' {
    ([IO.File]::ReadAllText($wsEmptyRbPath, [Text.Encoding]::UTF8) -eq $wsEmptyRbBefore) -and
    (Test-Path -LiteralPath (Join-Path $rootEmptyRb "sessions\--D-dsh--\$s1\session.v4.jsonl.zstd")) -and
    (Test-Path -LiteralPath (Join-Path $rootEmptyRb "sessions\--D-work-proj--\$s4\session.v4.jsonl.zstd")) -and
    (Test-Path -LiteralPath (Join-Path $rootEmptyRb "sessions\--D-dsh--\ffffffff-5555-5555-5555-555555555555\session.v4.jsonl.zstd")) -and
    (Test-Path -LiteralPath (Join-Path $rootEmptyRb "storages\session_projcache\sessions\$s6.json")) -and
    (@((Read-WsAt $rootEmptyRb).global.archivedSessionIds) -contains $s2) -and
    (@((Read-WsAt $rootEmptyRb).global.pinnedSessionIds) -contains $s3)
}
Check '空列表未完成删除：回滚后回收站不再保留会话数据文件' {
    $bEmptyRbPath -ne '' -and
    @(Get-ChildItem -LiteralPath $bEmptyRbPath -Recurse -File | Where-Object { $_.Name -ne 'manifest.json' -and $_.Name -ne 'workspace.json.bak' }).Count -eq 0
}

# ================================================================
# 15. 已恢复批次默认只读：保留用户之后的置顶/归档/索引修改；部分恢复只重试未完成项
# ================================================================

# 15a. 删除前 6 条 → 恢复 → 用户取消置顶、改归档、移出工作区 → 重复恢复必须只读
$rootRO = New-IsolatedProfile 'repeat-readonly'
$wsROPath = Join-Path $rootRO 'storages\workspace.json'
$rRODel = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "1-6`r`ny`r`n" -Name 'repeat-readonly-delete' -ProfileRoot $rootRO
Check '只读重复恢复场景：先删除前 6 条' { $rRODel.ExitCode -eq 0 -and $rRODel.Out -like '*已删除 6 个对话*' }
$rRO1 = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nq`r`n" -Name 'repeat-readonly-first-restore' -ProfileRoot $rootRO
Check '只读重复恢复场景：首次恢复 6 条成功' { $rRO1.ExitCode -eq 0 -and $rRO1.Out -like '*恢复 6 个对话*' -and $rRO1.Out -like '*移动了 11 项数据*' }
$wsRO = Read-WsAt $rootRO
Check '只读重复恢复场景：首次恢复后 s3 置顶、s2 归档' { (@($wsRO.global.pinnedSessionIds) -contains $s3) -and (@($wsRO.global.archivedSessionIds) -contains $s2) }
# 模拟用户在 DSH 里改设置：取消 s3 置顶、取消 s2 归档并归档 s6、把 s1 移出工作区。
$wsRO.global.pinnedSessionIds = @()
$wsRO.global.archivedSessionIds = @($s6)
$wsRO.tables.workspaces.$wsAId.sessionIds = @($wsRO.tables.workspaces.$wsAId.sessionIds | Where-Object { $_ -ne $s1 })
[IO.File]::WriteAllText($wsROPath, ($wsRO | ConvertTo-Json -Depth 20), $utf8NoBom)
$wsROTextBefore = [IO.File]::ReadAllText($wsROPath, [Text.Encoding]::UTF8)
$bRO = @(Get-BatchDirs $rootRO)
$bROPath = ''
if ($bRO.Count -eq 1) { $bROPath = $bRO[0].FullName }
$mROTextBefore = ''
if ($bROPath) { $mROTextBefore = [IO.File]::ReadAllText((Join-Path $bROPath 'manifest.json'), [Text.Encoding]::UTF8) }
$s1CacheRO = Join-Path $rootRO "storages\session_projcache\sessions\$s1.json"
$s1CacheROHash = (Get-FileHash -LiteralPath $s1CacheRO -Algorithm SHA256).Hash
$rRO2 = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nq`r`n" -Name 'repeat-readonly' -ProfileRoot $rootRO
Check '只读重复恢复：退出码 0，报告恢复 0 个、已恢复过 6 个、移动 0 项' { $rRO2.ExitCode -eq 0 -and $rRO2.Out -like '*恢复 0 个对话*' -and $rRO2.Out -like '*已恢复过 6 个*' -and $rRO2.Out -like '*移动了 0 项数据*' -and $rRO2.Out -like '*冲突 0 个*' }
Check '只读重复恢复：提示此前已经恢复过、本次没有改动，不报告恢复任何对话' { $rRO2.Out -like '*此前已经恢复过，本次没有改动*' -and $rRO2.Out -notmatch '恢复 [1-9]\d* 个对话' }
Check '只读重复恢复：工作区索引逐字节未改' { [IO.File]::ReadAllText($wsROPath, [Text.Encoding]::UTF8) -eq $wsROTextBefore }
Check '只读重复恢复：批次清单未重写（updatedAt/restoreState 未变）' { $bROPath -ne '' -and [IO.File]::ReadAllText((Join-Path $bROPath 'manifest.json'), [Text.Encoding]::UTF8) -eq $mROTextBefore }
$wsROAfter = Read-WsAt $rootRO
Check '只读重复恢复：用户取消的置顶、改动的归档和移出的工作区成员保持不动' {
    @($wsROAfter.global.pinnedSessionIds).Count -eq 0 -and
    (@($wsROAfter.global.archivedSessionIds) -contains $s6) -and
    (@($wsROAfter.global.archivedSessionIds) -notcontains $s2) -and
    (@($wsROAfter.tables.workspaces.$wsAId.sessionIds) -notcontains $s1) -and
    (@($wsROAfter.tables.workspaces.$wsAId.sessionIds) -contains $s2) -and
    (@($wsROAfter.tables.workspaces.$wsAId.sessionIds) -contains $s3) -and
    (@($wsROAfter.tables.workspaces.$wsAId.sessionIds) -contains $ghost)
}
$mROAfter = $null
if ($bROPath) { $mROAfter = Read-ManifestAt $bROPath }
Check '只读重复恢复：批次仍为 restored、indexState applied，数据未移动或覆盖' {
    $null -ne $mROAfter -and $mROAfter.state -eq 'restored' -and $mROAfter.indexState -eq 'applied' -and
    (Get-FileHash -LiteralPath $s1CacheRO -Algorithm SHA256).Hash -eq $s1CacheROHash -and
    (Test-Path -LiteralPath (Join-Path $rootRO "sessions\--D-dsh--\$s1\session.v4.jsonl.zstd"))
}

# 15b. 部分恢复重试：已恢复项保留用户后来取消置顶、归档和移出工作区的修改，只补未完成的 s2
$rootPP = New-IsolatedProfile 'partial-preserve'
$wsPPPath = Join-Path $rootPP 'storages\workspace.json'
$rPPDel = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "4 5`r`ny`r`n" -Name 'partial-preserve-delete' -ProfileRoot $rootPP
Check '部分恢复保留修改：先删除归档 s2 与置顶 s3' { $rPPDel.ExitCode -eq 0 -and $rPPDel.Out -like '*已删除 2 个对话*' }
$bPP = @(Get-BatchDirs $rootPP)
$bPPPath = ''
if ($bPP.Count -eq 1) { $bPPPath = $bPP[0].FullName }
$s2DirPP = Join-Path $rootPP "sessions\--D-dsh--\$s2"
$s2CachePP = Join-Path $rootPP "storages\session_projcache\sessions\$s2.json"
$s3DirPP = Join-Path $rootPP "sessions\--D-dsh--\$s3"
$s3CachePP = Join-Path $rootPP "storages\session_projcache\sessions\$s3.json"
# 给 s2 造同名冲突，先让批次只恢复 s3 → partially_restored
New-Item -ItemType Directory -Path $s2DirPP -Force | Out-Null
[IO.File]::WriteAllText((Join-Path $s2DirPP 'same-name.txt'), 'NEW-TARGET', $utf8NoBom)
[IO.File]::WriteAllText($s2CachePP, '{"sameName":"s2"}', $utf8NoBom)
$rPP1 = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nq`r`n" -Name 'partial-preserve-first' -ProfileRoot $rootPP
Check '部分恢复保留修改：首次只恢复 s3，s2 保持同名冲突' { $rPP1.ExitCode -eq 0 -and $rPP1.Out -like '*恢复 1 个对话*' -and $rPP1.Out -like '*冲突 1 个*' -and $rPP1.Out -like '*部分恢复*' }
$mPP1 = $null
if ($bPPPath) { $mPP1 = Read-ManifestAt $bPPPath }
Check '部分恢复保留修改：首次后批次 partially_restored、indexState applied' { $null -ne $mPP1 -and $mPP1.state -eq 'partially_restored' -and $mPP1.indexState -eq 'applied' }
# 用户随后取消 s3 置顶、把 s3 归档，并把 s3 移出工作区。
$wsPP = Read-WsAt $rootPP
$wsPP.global.pinnedSessionIds = @()
$wsPP.global.archivedSessionIds = @($s3)
$wsPP.tables.workspaces.$wsAId.sessionIds = @($wsPP.tables.workspaces.$wsAId.sessionIds | Where-Object { $_ -ne $s3 })
[IO.File]::WriteAllText($wsPPPath, ($wsPP | ConvertTo-Json -Depth 20), $utf8NoBom)
$s3CachePPHash = (Get-FileHash -LiteralPath $s3CachePP -Algorithm SHA256).Hash
# 解决 s2 冲突后重试
Remove-Item -LiteralPath $s2DirPP -Recurse -Force
Remove-Item -LiteralPath $s2CachePP -Force
$rPP2 = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nq`r`n" -Name 'partial-preserve-retry' -ProfileRoot $rootPP
Check '部分恢复保留修改：重试只处理未完成的 s2（恢复 1、已恢复过 1、移动 2 项）' { $rPP2.ExitCode -eq 0 -and $rPP2.Out -like '*恢复 1 个对话*' -and $rPP2.Out -like '*已恢复过 1 个*' -and $rPP2.Out -like '*移动了 2 项数据*' -and $rPP2.Out -like '*冲突 0 个*' }
$mPP2 = $null
if ($bPPPath) { $mPP2 = Read-ManifestAt $bPPPath }
Check '部分恢复保留修改：重试后批次 restored、indexState applied' { $null -ne $mPP2 -and $mPP2.state -eq 'restored' -and $mPP2.indexState -eq 'applied' }
$wsPPAfter = Read-WsAt $rootPP
Check '部分恢复保留修改：s3 保持用户取消置顶、归档及移出工作区后的状态' {
    @($wsPPAfter.global.pinnedSessionIds).Count -eq 0 -and
    (@($wsPPAfter.global.archivedSessionIds) -contains $s3) -and
    (@($wsPPAfter.tables.workspaces.$wsAId.sessionIds) -notcontains $s3)
}
Check '部分恢复保留修改：s2 的数据、归档与工作区登记已恢复，s3 数据未被再次移动' {
    (Test-Path -LiteralPath (Join-Path $s2DirPP 'session.v4.jsonl.zstd')) -and
    (Test-Path -LiteralPath $s2CachePP) -and
    (@($wsPPAfter.tables.workspaces.$wsAId.sessionIds) -contains $s2) -and
    (@($wsPPAfter.global.archivedSessionIds) -contains $s2) -and
    (Test-Path -LiteralPath (Join-Path $s3DirPP 'session.v4.jsonl.zstd')) -and
    (Get-FileHash -LiteralPath $s3CachePP -Algorithm SHA256).Hash -eq $s3CachePPHash
}

# ================================================================
# 16. 恢复时索引写失败 / 索引待补写：重试必须补写缺失索引，不能因 state=restored 就跳过
# ================================================================

# 16a. 数据已恢复但 workspace.json 写失败 → 批次 restoring + indexState pending → 重试补写索引
$rootC1 = New-IsolatedProfile 'restore-index-fail'
$wsC1Path = Join-Path $rootC1 'storages\workspace.json'
$rC1Del = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "4 5`r`ny`r`n" -Name 'restore-index-delete' -ProfileRoot $rootC1
Check '恢复索引失败场景：先删除归档 s2 与置顶 s3' { $rC1Del.ExitCode -eq 0 -and $rC1Del.Out -like '*已删除 2 个对话*' }
$wsC1AfterDel = [IO.File]::ReadAllText($wsC1Path, [Text.Encoding]::UTF8)
$bC1 = @(Get-BatchDirs $rootC1)
$bC1Path = ''
if ($bC1.Count -eq 1) { $bC1Path = $bC1[0].FullName }
$lock = [IO.File]::Open($wsC1Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try {
    $rC1Fail = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nq`r`n" -Name 'restore-index-fail' -ProfileRoot $rootC1
} finally { $lock.Close() }
Check '恢复索引失败：退出码 0 且提示恢复未完成' { $rC1Fail.ExitCode -eq 0 -and $rC1Fail.Out -like '*恢复未完成*' }
$mC1Fail = $null
if ($bC1Path) { $mC1Fail = Read-ManifestAt $bC1Path }
Check '恢复索引失败：数据已回到原位，批次 restoring、indexState pending、条目待补索引' {
    $null -ne $mC1Fail -and $mC1Fail.state -eq 'restoring' -and $mC1Fail.indexState -eq 'pending' -and
    @($mC1Fail.items | Where-Object { $_.restoreState -eq 'restored' -and $_.restoreIndexState -eq 'pending' }).Count -eq 2 -and
    (Test-Path -LiteralPath (Join-Path $rootC1 "sessions\--D-dsh--\$s2\session.v4.jsonl.zstd")) -and
    (Test-Path -LiteralPath (Join-Path $rootC1 "storages\session_projcache\sessions\$s3.json"))
}
Check '恢复索引失败：workspace.json 尚未被改写（仍与删除后一致）' { [IO.File]::ReadAllText($wsC1Path, [Text.Encoding]::UTF8) -eq $wsC1AfterDel }
$rC1Retry = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nq`r`n" -Name 'restore-index-repair' -ProfileRoot $rootC1
Check '恢复索引失败后重试：补写缺失索引，报告恢复 2 个、移动 0 项' { $rC1Retry.ExitCode -eq 0 -and $rC1Retry.Out -like '*恢复 2 个对话*' -and $rC1Retry.Out -like '*移动了 0 项数据*' -and $rC1Retry.Out -like '*批次结果：全部恢复*' }
$mC1After = $null
if ($bC1Path) { $mC1After = Read-ManifestAt $bC1Path }
Check '恢复索引失败后重试：批次 restored、indexState applied' { $null -ne $mC1After -and $mC1After.state -eq 'restored' -and $mC1After.indexState -eq 'applied' -and @($mC1After.items | Where-Object { $_.restoreIndexState -eq 'applied' }).Count -eq 2 }
$wsC1After = Read-WsAt $rootC1
Check '恢复索引失败后重试：s2/s3 工作区登记、归档与置顶已补齐' {
    (@($wsC1After.tables.workspaces.$wsAId.sessionIds) -contains $s2) -and
    (@($wsC1After.tables.workspaces.$wsAId.sessionIds) -contains $s3) -and
    (@($wsC1After.global.archivedSessionIds) -contains $s2) -and
    (@($wsC1After.global.pinnedSessionIds) -contains $s3)
}

# 16b. 批次 state 已是 restored 但 indexState 仍 pending（清单也可能没有逐项新字段）→ 重试不得只读跳过
$rootC2 = New-IsolatedProfile 'restore-index-pending'
$wsC2Path = Join-Path $rootC2 'storages\workspace.json'
$rC2Del = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "4 5`r`ny`r`n" -Name 'restore-index-pending-delete' -ProfileRoot $rootC2
Check '已恢复但索引待补写场景：先删除归档 s2 与置顶 s3' { $rC2Del.ExitCode -eq 0 -and $rC2Del.Out -like '*已删除 2 个对话*' }
$wsC2AfterDel = [IO.File]::ReadAllText($wsC2Path, [Text.Encoding]::UTF8)
$bC2 = @(Get-BatchDirs $rootC2)
$bC2Path = ''
if ($bC2.Count -eq 1) { $bC2Path = $bC2[0].FullName }
$lock = [IO.File]::Open($wsC2Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try {
    $rC2Fail = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nq`r`n" -Name 'restore-index-pending-fail' -ProfileRoot $rootC2
} finally { $lock.Close() }
Check '已恢复但索引待补写场景：索引写失败后数据已恢复、indexState pending' { $rC2Fail.ExitCode -eq 0 -and $bC2Path -ne '' -and (Read-ManifestAt $bC2Path).indexState -eq 'pending' -and [IO.File]::ReadAllText($wsC2Path, [Text.Encoding]::UTF8) -eq $wsC2AfterDel }
# 模拟“数据已恢复、state 被提前标成 restored，但索引仍 pending”的中断清单（不含逐项新字段）。
$mC2 = Read-ManifestAt $bC2Path
$mC2.state = 'restored'
$mC2.indexState = 'pending'
foreach ($it in @($mC2.items)) {
    if ($it.PSObject.Properties['restoreIndexState']) { $it.PSObject.Properties.Remove('restoreIndexState') }
}
[IO.File]::WriteAllText((Join-Path $bC2Path 'manifest.json'), ($mC2 | ConvertTo-Json -Depth 12), $utf8NoBom)
$rC2Retry = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nq`r`n" -Name 'restore-index-pending-retry' -ProfileRoot $rootC2
Check '已恢复但索引待补写：回收站列表把它标成“索引待补写”，不当作完全恢复' { $rC2Retry.ExitCode -eq 0 -and $rC2Retry.Out -like '*索引待补写*' }
Check '已恢复但索引待补写：重试不因 state=restored 跳过，补写索引并报告恢复 2 个、移动 0 项' { $rC2Retry.Out -like '*恢复 2 个对话*' -and $rC2Retry.Out -like '*移动了 0 项数据*' }
$mC2After = Read-ManifestAt $bC2Path
Check '已恢复但索引待补写：重试后批次 restored、indexState applied、条目索引 applied' { $mC2After.state -eq 'restored' -and $mC2After.indexState -eq 'applied' -and @($mC2After.items | Where-Object { $_.restoreIndexState -eq 'applied' }).Count -eq 2 }
$wsC2After = Read-WsAt $rootC2
Check '已恢复但索引待补写：s2/s3 工作区登记、归档与置顶已补齐' {
    (@($wsC2After.tables.workspaces.$wsAId.sessionIds) -contains $s2) -and
    (@($wsC2After.tables.workspaces.$wsAId.sessionIds) -contains $s3) -and
    (@($wsC2After.global.archivedSessionIds) -contains $s2) -and
    (@($wsC2After.global.pinnedSessionIds) -contains $s3)
}

# ================================================================
# 17. 上一版（476a9d7）恢复中断 / 部分恢复清单（没有 restoreIndexState）仍兼容
# ================================================================

# 17a. 上一版恢复中断：state=restoring、indexState 仍为 applied、条目没有 restoreIndexState → 重试必须补写索引
$rootLgI = New-IsolatedProfile 'legacy-restore-interrupted'
$wsLgIPath = Join-Path $rootLgI 'storages\workspace.json'
$rLgIDel = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "4 5`r`ny`r`n" -Name 'legacy-interrupted-delete' -ProfileRoot $rootLgI
Check '旧版恢复中断：先删除归档 s2 与置顶 s3' { $rLgIDel.ExitCode -eq 0 -and $rLgIDel.Out -like '*已删除 2 个对话*' }
$bLgI = @(Get-BatchDirs $rootLgI)
$bLgIPath = ''
if ($bLgI.Count -eq 1) { $bLgIPath = $bLgI[0].FullName }
$lock = [IO.File]::Open($wsLgIPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try {
    $rLgIFail = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nq`r`n" -Name 'legacy-interrupted-fail' -ProfileRoot $rootLgI
} finally { $lock.Close() }
Check '旧版恢复中断：先确认数据已恢复、索引写失败' { $rLgIFail.ExitCode -eq 0 -and $bLgIPath -ne '' -and (Read-ManifestAt $bLgIPath).state -eq 'restoring' }
# 还原成上一版中断后可能留下的清单形态：state=restoring、indexState 仍为 applied、没有 restoreIndexState。
$mLgI = Read-ManifestAt $bLgIPath
$mLgI.state = 'restoring'
$mLgI.indexState = 'applied'
foreach ($it in @($mLgI.items)) {
    if ($it.PSObject.Properties['restoreIndexState']) { $it.PSObject.Properties.Remove('restoreIndexState') }
}
[IO.File]::WriteAllText((Join-Path $bLgIPath 'manifest.json'), ($mLgI | ConvertTo-Json -Depth 12), $utf8NoBom)
$rLgIRetry = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nq`r`n" -Name 'legacy-interrupted-retry' -ProfileRoot $rootLgI
Check '旧版恢复中断：重试补写缺失索引（恢复 2 个、移动 0 项）' { $rLgIRetry.ExitCode -eq 0 -and $rLgIRetry.Out -like '*恢复 2 个对话*' -and $rLgIRetry.Out -like '*移动了 0 项数据*' }
$mLgIAfter = Read-ManifestAt $bLgIPath
$wsLgIAfter = Read-WsAt $rootLgI
Check '旧版恢复中断：重试后 restored、indexState applied，索引/归档/置顶补齐' {
    $mLgIAfter.state -eq 'restored' -and $mLgIAfter.indexState -eq 'applied' -and
    (@($wsLgIAfter.tables.workspaces.$wsAId.sessionIds) -contains $s2) -and
    (@($wsLgIAfter.tables.workspaces.$wsAId.sessionIds) -contains $s3) -and
    (@($wsLgIAfter.global.archivedSessionIds) -contains $s2) -and
    (@($wsLgIAfter.global.pinnedSessionIds) -contains $s3)
}

# 17b. 上一版部分恢复：partially_restored、indexState applied、没有 restoreIndexState → 已恢复项仍须保持用户修改
$rootLgP = New-IsolatedProfile 'legacy-partial-restored'
$wsLgPPath = Join-Path $rootLgP 'storages\workspace.json'
$rLgPDel = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "4 5`r`ny`r`n" -Name 'legacy-partial-delete' -ProfileRoot $rootLgP
Check '旧版部分恢复：先删除归档 s2 与置顶 s3' { $rLgPDel.ExitCode -eq 0 -and $rLgPDel.Out -like '*已删除 2 个对话*' }
$bLgP = @(Get-BatchDirs $rootLgP)
$bLgPPath = ''
if ($bLgP.Count -eq 1) { $bLgPPath = $bLgP[0].FullName }
$s2DirLgP = Join-Path $rootLgP "sessions\--D-dsh--\$s2"
$s2CacheLgP = Join-Path $rootLgP "storages\session_projcache\sessions\$s2.json"
$s3DirLgP = Join-Path $rootLgP "sessions\--D-dsh--\$s3"
$s3CacheLgP = Join-Path $rootLgP "storages\session_projcache\sessions\$s3.json"
New-Item -ItemType Directory -Path $s2DirLgP -Force | Out-Null
[IO.File]::WriteAllText((Join-Path $s2DirLgP 'same-name.txt'), 'NEW-TARGET', $utf8NoBom)
[IO.File]::WriteAllText($s2CacheLgP, '{"sameName":"s2"}', $utf8NoBom)
$rLgP1 = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nq`r`n" -Name 'legacy-partial-first' -ProfileRoot $rootLgP
Check '旧版部分恢复：先恢复 s3、s2 保持同名冲突' { $rLgP1.ExitCode -eq 0 -and $rLgP1.Out -like '*恢复 1 个对话*' -and $rLgP1.Out -like '*冲突 1 个*' -and $rLgP1.Out -like '*部分恢复*' }
# 去掉逐项新字段，改回上一版的 partially_restored 清单。
$mLgP = Read-ManifestAt $bLgPPath
foreach ($it in @($mLgP.items)) {
    if ($it.PSObject.Properties['restoreIndexState']) { $it.PSObject.Properties.Remove('restoreIndexState') }
}
[IO.File]::WriteAllText((Join-Path $bLgPPath 'manifest.json'), ($mLgP | ConvertTo-Json -Depth 12), $utf8NoBom)
Check '旧版部分恢复：清单为 partially_restored、indexState applied 且无逐项新字段' { $mLgP.state -eq 'partially_restored' -and $mLgP.indexState -eq 'applied' -and -not $mLgP.items[0].PSObject.Properties['restoreIndexState'] }
# 用户随后取消 s3 置顶、把 s3 归档，并把 s3 移出工作区；再解决 s2 冲突重试。
$wsLgP = Read-WsAt $rootLgP
$wsLgP.global.pinnedSessionIds = @()
$wsLgP.global.archivedSessionIds = @($s3)
$wsLgP.tables.workspaces.$wsAId.sessionIds = @($wsLgP.tables.workspaces.$wsAId.sessionIds | Where-Object { $_ -ne $s3 })
[IO.File]::WriteAllText($wsLgPPath, ($wsLgP | ConvertTo-Json -Depth 20), $utf8NoBom)
Remove-Item -LiteralPath $s2DirLgP -Recurse -Force
Remove-Item -LiteralPath $s2CacheLgP -Force
$rLgP2 = Invoke-Child -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $toolPs1) -InputText "r`r`n1`r`nq`r`n" -Name 'legacy-partial-retry' -ProfileRoot $rootLgP
Check '旧版部分恢复：重试只补 s2（恢复 1、已恢复过 1、移动 2 项）' { $rLgP2.ExitCode -eq 0 -and $rLgP2.Out -like '*恢复 1 个对话*' -and $rLgP2.Out -like '*已恢复过 1 个*' -and $rLgP2.Out -like '*移动了 2 项数据*' -and $rLgP2.Out -like '*冲突 0 个*' }
$mLgPAfter = Read-ManifestAt $bLgPPath
$wsLgPAfter = Read-WsAt $rootLgP
Check '旧版部分恢复：重试后 restored、indexState applied，s3 保留用户取消置顶/归档/移出工作区修改' {
    $mLgPAfter.state -eq 'restored' -and $mLgPAfter.indexState -eq 'applied' -and
    @($wsLgPAfter.global.pinnedSessionIds).Count -eq 0 -and
    (@($wsLgPAfter.global.archivedSessionIds) -contains $s3) -and
    (@($wsLgPAfter.tables.workspaces.$wsAId.sessionIds) -notcontains $s3)
}
Check '旧版部分恢复：s2 数据、归档与工作区登记恢复，s3 数据仍在原位' {
    (Test-Path -LiteralPath (Join-Path $s2DirLgP 'session.v4.jsonl.zstd')) -and
    (Test-Path -LiteralPath $s2CacheLgP) -and
    (@($wsLgPAfter.tables.workspaces.$wsAId.sessionIds) -contains $s2) -and
    (@($wsLgPAfter.global.archivedSessionIds) -contains $s2) -and
    (Test-Path -LiteralPath (Join-Path $s3DirLgP 'session.v4.jsonl.zstd')) -and
    (Test-Path -LiteralPath $s3CacheLgP)
}

# An unavailable workspace must not turn a data-only restore into a completed batch.
foreach ($missingKind in @('file','workspace')) {
    $rootGap = New-IsolatedProfile ('index-gap-' + $missingKind)
    $gapArgs = @('-NoProfile','-File',$toolPs1)
    $gapDelete = Invoke-Child -Exe 'powershell.exe' -Arguments $gapArgs -InputText "2`r`ny`r`n" -Name ('gap-delete-' + $missingKind) -ProfileRoot $rootGap
    if ($gapDelete.ExitCode -ne 0) {throw 'Fixture delete failed'}
    $batchGap = @(Get-BatchDirs $rootGap)[0].FullName
    $gapFile = Join-Path $rootGap 'storages\workspace.json'
    $gapContent = [IO.File]::ReadAllText($gapFile, [Text.Encoding]::UTF8)
    $gapWs = Read-WsAt $rootGap
    $gapEntry = (Read-ManifestAt $batchGap).items[0]
    if ($gapEntry.sessionId -ne $s1 -or @($gapEntry.workspaceIds) -notcontains $wsAId -or @($gapWs.tables.workspaces.$wsAId.sessionIds) -contains $s1) {throw 'Fixture did not remove the expected entry'}
    if ($missingKind -eq 'file') {
        Rename-Item -LiteralPath $gapFile -NewName 'workspace.held.json'
    } else {
        $gapWs.tables.workspaces.PSObject.Properties.Remove($wsAId)
        [IO.File]::WriteAllText($gapFile, ($gapWs | ConvertTo-Json -Depth 20), $utf8NoBom)
    }
    $firstGap = Invoke-Child -Exe 'powershell.exe' -Arguments $gapArgs -InputText "r`r`n1`r`nq`r`n" -Name ('gap-first-' + $missingKind) -ProfileRoot $rootGap
    $pendingGap = Read-ManifestAt $batchGap
    Write-Host ("GAP {0} first -> batch={1}, index={2}, item={3}, itemIndex={4}" -f $missingKind,$pendingGap.state,$pendingGap.indexState,$pendingGap.items[0].restoreState,$pendingGap.items[0].restoreIndexState)
    Check ("{0} unavailable: do not finalize an unregistered session" -f $missingKind) {
        $firstGap.ExitCode -eq 0 -and $pendingGap.state -ne 'restored' -and $pendingGap.indexState -eq 'pending' -and
        $pendingGap.items[0].restoreIndexState -eq 'pending'
    }
    [IO.File]::WriteAllText($gapFile,$gapContent,$utf8NoBom)
    $secondGap = Invoke-Child -Exe 'powershell.exe' -Arguments $gapArgs -InputText "r`r`n1`r`nq`r`n" -Name ('gap-retry-' + $missingKind) -ProfileRoot $rootGap
    $afterGap = Read-ManifestAt $batchGap
    $repairedIds = @((Read-WsAt $rootGap).tables.workspaces.$wsAId.sessionIds)
    Write-Host ("GAP {0} retry -> batch={1}, index={2}, registered={3}" -f $missingKind,$afterGap.state,$afterGap.indexState,($repairedIds -contains $s1))
    Check ("{0} returns: retry must register the session exactly once" -f $missingKind) {
        $secondGap.ExitCode -eq 0 -and $afterGap.state -eq 'restored' -and $afterGap.indexState -eq 'applied' -and
        @($repairedIds | Where-Object { $_ -eq $s1 }).Count -eq 1 -and
        (Test-Path -LiteralPath (Join-Path $rootGap $gapEntry.relDir)) -and (Test-Path -LiteralPath (Join-Path $rootGap $gapEntry.relCache))
    }
}

Write-Host ''
if ($failures.Count -eq 0) {
    Write-Host 'ALL PASS' -ForegroundColor Green
    exit 0
} else {
    Write-Host ('FAILED: ' + ($failures -join ' | ')) -ForegroundColor Red
    exit 1
}
