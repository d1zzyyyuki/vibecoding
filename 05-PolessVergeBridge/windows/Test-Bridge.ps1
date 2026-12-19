# Read-only diagnostics for the original per-user Windows deployment.
[CmdletBinding()]
param([switch]$AsJson)
$ErrorActionPreference='Stop'
if([IntPtr]::Size -ne 8){throw 'Use x64 PowerShell.'}
$root=Join-Path $env:LOCALAPPDATA 'ClashAIGuard-Poless'
$bridge=Join-Path $root 'Clash-Verge'
$homeDir=Join-Path $env:APPDATA 'io.github.clash-verge-rev.clash-verge-rev'
$name='Clash AI Guard (PolessVPN).lnk'
$link=Join-Path ([Environment]::GetFolderPath('Startup')) $name
$launcher=Join-Path $bridge 'PolessVerge.exe'
$approved='HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder'
$login='missing'
if(Test-Path -LiteralPath $link -PathType Leaf){
    $shortcut=(New-Object -ComObject WScript.Shell).CreateShortcut($link)
    $values=Get-ItemProperty -LiteralPath $approved -ErrorAction SilentlyContinue
    $entry=$values.$name
    if($shortcut.TargetPath -ne $launcher -or $shortcut.Arguments -or !(Test-Path -LiteralPath $launcher -PathType Leaf)){$login='different'}
    elseif($null -eq $entry){$login='default'}
    elseif($entry -is [byte[]] -and $entry.Length -ge 1 -and $entry[0] -in 2,6){$login='enabled'}
    elseif($entry -is [byte[]] -and $entry.Length -ge 1 -and $entry[0] -in 3,7){$login='disabled'}
    else{$login='unknown'}
}
$port=0
if(Test-Path -LiteralPath "$homeDir\config.yaml" -PathType Leaf){
    $raw=Get-Content -LiteralPath "$homeDir\config.yaml" -Encoding UTF8 -Raw
    if([regex]::Matches($raw,'(?m)^mixed-port:').Count -eq 1 -and $raw -cmatch '(?m)^mixed-port: (1789[67])\r?$'){$port=[int]$Matches[1]}
}
$rows=@(Get-NetTCPConnection -State Listen | Where-Object {$_.LocalPort -ge 17895 -and $_.LocalPort -le 17900})
function Get-BridgeOwner([int]$PortNumber){
    $found=@($rows | Where-Object {$_.LocalPort -eq $PortNumber})
    if($found.Count -ne 1 -or $found[0].LocalAddress -ne '127.0.0.1'){return 0}
    return [int]$found[0].OwningProcess
}
function Test-BridgeProcess([int]$IdValue,[string]$Expected){
    if($IdValue -le 0){return $false}
    try{return (Get-Process -Id $IdValue).Path -eq $Expected}catch{return $false}
}
$edge=Get-BridgeOwner 17895
$pair=$edge -gt 0 -and $edge -eq (Get-BridgeOwner $port)
$sub=Get-BridgeOwner 17898
$region=Get-BridgeOwner 17900
$regionReady=$false
if(Test-BridgeProcess $region "$env:ProgramFiles\nodejs\node.exe"){
    try{
        $state=Get-Content -Raw -Encoding UTF8 -LiteralPath "$bridge\Regions\status.json" | ConvertFrom-Json
        $node=Get-CimInstance Win32_Process -Filter "ProcessId = $region"
        $regionReady=$state.pid -eq $region -and $state.local -eq 17900 -and
          ([DateTimeOffset]::Parse($state.at).UtcDateTime -ge (Get-Process -Id $region).StartTime.ToUniversalTime()) -and
          (Test-BridgeProcess $node.ParentProcessId "$bridge\Regions\RegionHost.exe")
    }catch{$regionReady=$false}
}
$inet=Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$result=[pscustomobject]@{
    Login=$login
    Launcher=[bool]@(Get-Process -Name PolessVerge -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $launcher}).Count
    MixedPort=$port
    SystemProxy=($port -ne 0 -and $inet.ProxyEnable -eq 1 -and !$inet.AutoConfigURL -and $inet.ProxyServer -eq "127.0.0.1:$port")
    VergePair=($pair -and (Test-BridgeProcess $edge "$bridge\Verge-2.5.10\verge-mihomo.exe"))
    GuardPair=($pair -and (Test-BridgeProcess $edge "$root\bin\mihomo.exe"))
    Subscription=($sub -gt 0 -and $sub -eq (Get-BridgeOwner 17899) -and (Test-BridgeProcess $sub "$bridge\PolessSubscription.exe"))
    RegionOwner=$regionReady
}
if($AsJson){$result | ConvertTo-Json -Compress}else{$result}
