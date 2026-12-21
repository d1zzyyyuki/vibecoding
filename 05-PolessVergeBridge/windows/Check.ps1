[CmdletBinding()]
param([switch]$Network)
$ErrorActionPreference='Stop'
$root=Join-Path $env:LOCALAPPDATA 'ClashAIGuard-Poless'
$base=Join-Path $root 'Clash-Verge'
$node=Join-Path $env:ProgramFiles 'nodejs\node.exe'
$state=& "$root\Windows-Proxy.ps1" -Action Check
$guard=@(Get-Process -Name PolessGuard -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq "$root\PolessGuard.exe"})
$port=[int]$state.Port
$tcp=@(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
$edge=@(Get-NetTCPConnection -State Listen -LocalPort 17895 -ErrorAction SilentlyContinue)
$pair=($tcp.Count -eq 1 -and $edge.Count -eq 1 -and $edge[0].LocalAddress -eq '127.0.0.1' -and $edge[0].OwningProcess -eq $tcp[0].OwningProcess)
$ok=($tcp.Count -eq 1 -and $tcp[0].LocalAddress -eq '127.0.0.1' -and (Get-Process -Id $tcp[0].OwningProcess -ErrorAction SilentlyContinue).Path -eq "$root\bin\mihomo.exe")
$verge=($tcp.Count -eq 1 -and $tcp[0].LocalAddress -eq '127.0.0.1' -and (Get-Process -Id $tcp[0].OwningProcess -ErrorAction SilentlyContinue).Path -eq "$base\Verge-2.5.10\verge-mihomo.exe")
$startup=Join-Path ([Environment]::GetFolderPath('Startup')) 'Clash AI Guard (PolessVPN).lnk'
$shell=New-Object -ComObject WScript.Shell
$login=if(Test-Path -LiteralPath $startup){$shell.CreateShortcut($startup)}else{$null}
$target=[string]$login.TargetPath
$deskPath=Join-Path ([Environment]::GetFolderPath('Desktop')) 'Clash Verge - PolessVPN.lnk'
$desk=if(Test-Path -LiteralPath $deskPath){$shell.CreateShortcut($deskPath)}else{$null}
$approved=Get-ItemPropertyValue -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder' -Name (Split-Path -Leaf $startup) -ErrorAction SilentlyContinue
$auto=($target -eq "$base\PolessVerge.exe" -and $login.WorkingDirectory -eq $base -and !$login.Arguments) -and (!$approved -or $approved[0] -in 2,6)
$status=[string](Get-Content -LiteralPath "$root\status.txt" -Raw -Encoding UTF8 -ErrorAction SilentlyContinue)
$combined=$status -match 'Profile: Combined'
$offline=$status -match 'Profile: Safe Direct'
$upstream=$false
if($status -match 'SOCKS5 127\.0\.0\.1:(\d+)'){
 $upstreamPort=[int]$Matches[1]
 $listeners=@(Get-NetTCPConnection -State Listen -LocalPort $upstreamPort -LocalAddress '127.0.0.1' -ErrorAction SilentlyContinue)
 if($listeners.Count -eq 1){$upstream=(Get-Process -Id $listeners[0].OwningProcess -ErrorAction SilentlyContinue).ProcessName -eq 'poless_core'}
}
function Print-GuardLine([string]$title,[bool]$success,[string]$detail) {
  if($success){Write-Host ("[正常] "+$title+"  "+$detail) -ForegroundColor Green}
  else{Write-Host ("[检查] "+$title+"  "+$detail) -ForegroundColor Yellow}
}
Write-Host "Clash AI Guard · PolessVPN" -ForegroundColor Cyan
Print-GuardLine '登录时启动' $auto ([IO.Path]::GetFileName([string]$target))
Print-GuardLine '桌面联合入口' ($desk -and $desk.TargetPath -eq "$base\PolessVerge.exe" -and $desk.Arguments -eq '--open' -and $desk.WorkingDirectory -eq $base) 'Clash Verge - PolessVPN'
Print-GuardLine 'Windows 当前用户代理' ($state.UsingGuard -and $state.Enabled -eq 1 -and !$state.HasPac -and $state.Flags -eq 3 -and $state.LocalBypass -and ($verge -or $ok)) "127.0.0.1:$port"
Print-GuardLine 'Edge 入口与系统代理使用同一内核' ($pair -and ($verge -or $ok)) '127.0.0.1:17895'
$dt=@(Get-NetTCPConnection -State Listen -LocalPort 17953 -ErrorAction SilentlyContinue)
$du=@(Get-NetUDPEndpoint -LocalPort 17953 -ErrorAction SilentlyContinue)
$localDns=($pair -and $dt.Count -eq 1 -and $du.Count -eq 1 -and $dt[0].LocalAddress -eq '127.0.0.1' -and $du[0].LocalAddress -eq '127.0.0.1' -and $dt[0].OwningProcess -eq $tcp[0].OwningProcess -and $du[0].OwningProcess -eq $tcp[0].OwningProcess)
Print-GuardLine 'DNS 端口归属' $localDns '127.0.0.1:17953 TCP + UDP'
if($verge){
 Print-GuardLine 'Clash Verge Rev 主入口' $true "127.0.0.1:$port"
 $manager=@(Get-Process PolessVerge -ErrorAction SilentlyContinue | Where-Object Path -eq "$base\PolessVerge.exe")
 Print-GuardLine '退出 Verge 时自动回退' ($manager.Count -eq 1) 'PolessVerge'
 $check=& $node "$base\verify-verge.cjs" --quiet
 $passed=$LASTEXITCODE -eq 0
 $combined=$false
 if($check){
   $r=$check -join [Environment]::NewLine|ConvertFrom-Json
   $combined=$passed -and $r.active -and $r.managedProvider -and $localDns -and $pair
   $loaded=@($r.providers.PSObject.Properties|Where-Object Value -gt 0).Count
   if($r.safe){
     Write-Host '[安全直连] 当前使用备用配置，AI 和 Google 已拦截。' -ForegroundColor Cyan
   }else{
   Print-GuardLine '模式与规则' ($r.mode -eq 'rule' -and $r.ruleCount -eq 41 -and $r.sameProfile -and $r.active -and $loaded -eq 8 -and $r.protectedRules -and $r.protectedGroups -and $r.managedProvider) ("{0}，{1} 条，在线规则集 {2}/8" -f $r.mode,$r.ruleCount,$loaded)
   Print-GuardLine '受保护域名的内核 DoH' ([bool]$r.protectedDns) 'Google、AI、Claude 和验证域名经 AI 组'
   Print-GuardLine '静默启动' ([bool]$r.quiet) 'Verge 软件更新改为手动检查'
   $selectedOK=($r.groups.Poless -eq 'PolessVPN' -or ($r.regions -and $r.regions.ready))
   if($r.upstream -eq 'Reject' -and $r.groups.Poless -eq 'PolessVPN'){
     Write-Host '[等待] 本机节点正拒绝连接。手动连接 PolessVPN 后会自动刷新。' -ForegroundColor Cyan
     $combined=$false
   }else{
     Print-GuardLine '上游' ($r.groups.AI -eq 'Poless' -and $selectedOK -and $r.upstream -eq 'Socks5') ("AI → {0} → {1} ({2})" -f $r.groups.AI,$r.groups.Poless,$r.upstream)
   }
   if($r.regions){
     $rg=$r.regions
     Print-GuardLine 'Poless 地区切换' ($rg.complete -and $rg.ready -and $rg.startup -and $rg.extended) ("{0}/20，选择 {1}，状态 {2} {3}" -f $rg.count,$rg.selected,$rg.phase,$rg.reason)
     if(!$rg.ready){Write-Host '切换期间新连接会等待或拒绝。若一直无法确认，请在 Poless 组选择 PolessVPN，检查客户端连接。' -ForegroundColor Yellow}
   }
   Print-GuardLine '本机 DNS 响应' ([bool]$r.aiDNS -and $localDns) ("TCP {0}，UDP {1}" -f $r.dns.tcp,$r.dns.udp)
   }
   Print-GuardLine '入口限制' (!$r.allowLan -and !$r.tun -and $r.tcpControllerDisabled) '局域网共享、第二个 TUN 和 TCP 控制端口均关闭'
 }
 if(!$passed -and (!$check -or (!$r.safe -and $r.upstream -ne 'Reject'))){Write-Host '[检查] 请核对 PolessVPN 连接和 Verge 订阅。使用安全直连或主动选 REJECT 时，AI 会被拦截。' -ForegroundColor Yellow}
 try {& "$base\Manage.ps1" -Action Check} catch {Write-Host '[检查] 本机订阅不可用，双击 Clash-Verge\Start.cmd。' -ForegroundColor Yellow}
}else{
Print-GuardLine '备用入口' ($guard.Count -eq 1) 'PolessGuard'
Print-GuardLine '备用 Mihomo 的本机入口' $ok "127.0.0.1:$port"
if($ok -and $combined){Print-GuardLine '组合配置' $upstream 'AI → PolessVPN'}
elseif($ok -and $offline){Write-Host '[安全直连] AI 和 Google 已拦截，其他流量按安全直连规则处理。' -ForegroundColor Cyan}
else{Write-Host '[检查] 本机代理正在启动或已停止。' -ForegroundColor Yellow}
}
if(Test-Path -LiteralPath "$root\edge.pending"){
 Write-Host '[等待] 请保存工作并正常退出所有 Edge 窗口。等约 5 秒后重新打开，再运行本检查。' -ForegroundColor Yellow
}else{
 $node=Join-Path $env:ProgramFiles 'nodejs\node.exe'
 $check=& $node "$root\edge-settings.cjs" check
 if($LASTEXITCODE -le 2 -and $check){
  foreach($item in ($check|ConvertFrom-Json)){
    foreach($field in $item.fields){
     Print-GuardLine $item.file ([bool]$field.applied) $field.key
    }
  }
 }else{Write-Host '[检查] 暂时不能读取 Edge 配置。' -ForegroundColor Yellow}
}
$v6=@(Get-NetRoute -DestinationPrefix '::/0' -ErrorAction SilentlyContinue | Where-Object {$_.InterfaceAlias -ne 'PolessVPN'})
if($v6.Count){Write-Host '[注意] 发现 PolessVPN 以外的 IPv6 默认路由。请留意绕过系统代理的应用。' -ForegroundColor Yellow}
function Test-GuardWebsite([string]$url,[int]$proxyPort,[string]$label){
 $curl=Join-Path $env:SystemRoot 'System32\curl.exe'
 $trace=([uri]$url).AbsolutePath -eq '/cdn-cgi/trace'
 $opts=@('-q','-s','--connect-timeout','8','--max-time','15','--noproxy','localhost,127.0.0.1','-x',"http://127.0.0.1:$proxyPort",'-w','\nstatus=%{http_code}')
 if($trace){$opts+=@('--max-filesize','4096')}else{$opts+=@('-o','NUL')}
 $failures=@()
 foreach($attempt in 1,2){
  $lines=@(& $curl @opts $url)
  $rc=$LASTEXITCODE
  $meta=($lines | Where-Object {$_ -match '^(loc=[A-Z]{2}|status=\d{3})$'}) -join ' '
  $success=$rc -eq 0 -and [bool]($lines -match '^status=2\d\d$') -and (!$trace -or [bool]($lines -match '^loc=[A-Z]{2}$'))
  if($success){break}
  $reason=switch($rc){
    0 {'响应不符合预期'} 5 {'代理解析失败'} 6 {'域名解析失败'} 7 {'连接失败'}
    28 {'请求超时'} 35 {'TLS 握手失败'} 52 {'空响应'} 56 {'接收失败'} 60 {'证书校验失败'}
    default {'传输失败'}
  }
  $failures+="curl=$rc $reason"
  if($attempt -ne 1 -or $rc -notin 7,28,35,52,56){break}
  Start-Sleep -Milliseconds 750
 }
 $detail="$meta 尝试 $attempt 次"
 if($failures.Count){$detail+='，'+($failures -join '，')}
 Print-GuardLine $label $success $detail
}
if($Network -and $combined -and ($verge -or ($ok -and $upstream)) -and $state.UsingGuard -and $pair -and $localDns){
 foreach($target in 'https://chatgpt.com/cdn-cgi/trace','https://claude.ai/cdn-cgi/trace','https://www.google.com/','https://www.gstatic.com/generate_204'){
  Test-GuardWebsite $target $port ([uri]$target).Host
 }
 if($pair){
   Test-GuardWebsite 'https://www.google.com/' 17895 'Edge 代理入口访问 Google 首页'
 }
}
Write-Host '此检查读取本机配置。网页实际看到的出口取决于 PolessVPN 节点。'
