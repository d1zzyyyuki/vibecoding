[CmdletBinding()]
param([switch]$ServerOnly)
$ErrorActionPreference='Stop'
$root=Join-Path $env:LOCALAPPDATA 'ClashAIGuard-Poless'
$tests=Join-Path $root 'tests'
$node=Join-Path $env:ProgramFiles 'nodejs\node.exe'
$runId=[Guid]::NewGuid().ToString('N')
$log=Join-Path $tests ("webrtc-"+$runId+".tmp")
$errors=Join-Path $tests ("webrtc-"+$runId+".err")
$ice=Start-Process -FilePath $node -ArgumentList @('ice-test.cjs','--once') -WorkingDirectory $tests -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError $errors -PassThru
try{
  for($i=0;$i -lt 55;$i++){
    Start-Sleep -Milliseconds 100
    $url=Get-Content -LiteralPath $log -First 1
    if($url -match '^http://127\.0\.0\.1:\d{1,5}/[0-9a-f]{24}$'){break}
    if($ice.HasExited){break}
  }
  if($url -notmatch '^http://127\.0\.0\.1:\d{1,5}/[0-9a-f]{24}$'){throw 'Local test server did not start.'}
  Write-Host '测试使用本机模拟 STUN 服务，页面不会申请摄像头或麦克风权限。' -ForegroundColor Cyan
  Write-Host '检测结果只反映打开该页面的个人资料。测试完成后可关闭检测页。'
  if($ServerOnly){
    Write-Host '已确认本机检测服务可启动。'
    return
  }
  $edge=Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Microsoft\Edge\Application\msedge.exe'
  if(!(Test-Path -LiteralPath $edge)){throw 'Microsoft Edge could not be found.'}
  # A double click on WebRTC-Check.cmd explicitly requests this local interactive page.
  Start-Process -FilePath $edge -ArgumentList @($url)
  if(!$ice.WaitForExit(75000)){throw 'The browser did not finish the test in 75 seconds.'}
  $line=Get-Content -LiteralPath $log | Where-Object {$_ -match '^\{'} | Select-Object -Last 1
  if(!$line){throw 'No test report. Please check the local browser page.'}
  $x=$line | ConvertFrom-Json
  Write-Host ('UDP 候选 {0}    数字 IP 候选 {1}    本机 STUN 数据包 {2}' -f $x.udp,$x.numeric,$x.stunDatagrams)
  if(!$x.errors -and !$x.udp -and !$x.numeric -and !$x.stunDatagrams -and ($x.available -eq 1 -and $x.completed -eq 1)){
    Write-Host '本轮未发现未代理的 WebRTC UDP 或数字 IP 候选。' -ForegroundColor Green
  }else{
    Write-Host '检测未完成或发现候选。请运行 Check.cmd 并核对 Edge 设置和扩展。' -ForegroundColor Yellow
    exit 2
  }
}finally{
 if(!$ice.HasExited){$ice.Kill();$ice.WaitForExit(2000) | Out-Null}
 foreach($item in @($log,$errors)){
   if((Split-Path -Parent $item) -eq $tests -and (Split-Path -Leaf $item) -match '^webrtc-[a-f0-9]{32}\.(tmp|err)$' -and (Test-Path -LiteralPath $item -PathType Leaf)){Remove-Item -LiteralPath $item -ErrorAction SilentlyContinue}
 }
}
