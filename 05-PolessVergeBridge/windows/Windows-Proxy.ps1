[CmdletBinding()]
param([Parameter(Mandatory=$true)][ValidateSet('Check','Connect','Restore')][string]$Action)
$ErrorActionPreference='Stop'
if([IntPtr]::Size -ne 8){throw 'Please run x64 PowerShell.'}
$root=Join-Path $env:LOCALAPPDATA 'ClashAIGuard-Poless'
$backup=Join-Path $root 'backup\windows-proxy.json'
$homeDir=Join-Path $env:APPDATA 'io.github.clash-verge-rev.clash-verge-rev'
if(-not ('BridgePorts' -as [type])){Add-Type -Path (Join-Path $PSScriptRoot 'BridgePorts.cs')}
if(-not ('UserProxyPoless' -as [type])){Add-Type -Path (Join-Path $PSScriptRoot 'UserProxyPoless.cs')}
$port=[BridgePorts]::ReadMixed([IO.File]::ReadAllText("$homeDir\config.yaml"))
$server="127.0.0.1:$port"
$inet='HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
function Test-BridgeOriginal($Value){
  if($null -eq $Value -or $Value.Enabled -ne 0 -or $Value.Flags -ne 1 -or $Value.Active -or $Value.HasPac -or $Value.HasAutoDetect){return $false}
  if($Value.Exceptions -notin '','<local>' -or $Value.Proxy -isnot [string]){return $false}
  if(!$Value.Proxy){return $true}
  if($Value.Proxy -notmatch '\A127\.0\.0\.1:([1-9][0-9]{0,4})\z'){return $false}
  return [BridgePorts]::CanBeUpstream([int]$Matches[1])
}
function Get-GuardInternetState {
  $v=Get-ItemProperty -LiteralPath $inet
  $settings=(Get-ItemProperty -LiteralPath "$inet\Connections").DefaultConnectionSettings
  if(!$settings -or $settings.Length -lt 12){throw 'Cannot verify current user connection settings.'}
  [pscustomobject]@{
    Flags=[BitConverter]::ToUInt32($settings,8)
    Enabled=[int]$v.ProxyEnable
    Proxy=[string]$v.ProxyServer
    HasPac=[bool]$v.AutoConfigURL
    HasAutoDetect=[bool]$v.AutoDetect
    Exceptions=[string]$v.ProxyOverride
    Active=[UserProxyPoless]::GetProxy()
  }
}
$state=Get-GuardInternetState
if($Action -eq 'Check'){
  [pscustomobject]@{Enabled=$state.Enabled;Flags=$state.Flags;Port=$port;UsingBridgePort=($state.Active -eq $server);HasPac=$state.HasPac;LocalBypass=($state.Exceptions -eq '<local>')}
  return
}
if($Action -eq 'Connect'){
  $owners=@(Get-NetTCPConnection -LocalPort $port,17895 -State Listen)
  if($owners.Count -ne 2 -or $owners[0].OwningProcess -ne $owners[1].OwningProcess -or
     $owners[0].LocalPort -eq $owners[1].LocalPort -or @($owners | Where-Object {$_.LocalAddress -ne '127.0.0.1'}).Count -or
     (Get-Process -Id $owners[0].OwningProcess).Path -ne "$root\bin\mihomo.exe"){throw 'Both Guard listeners must belong to the local backup core.'}
  if($state.Active -eq $server){Write-Output 'This proxy is already active.';return}
  if(!(Test-BridgeOriginal $state)){throw 'Unexpected proxy, PAC, auto-detection or exceptions. No changes made.'}
  if(Test-Path -LiteralPath $backup){
    $saved=Get-Content -Raw -Encoding UTF8 -LiteralPath $backup | ConvertFrom-Json
    if(!(Test-BridgeOriginal $saved) -or $saved.Proxy -ne $state.Proxy -or $saved.Exceptions -ne $state.Exceptions){
      throw 'An existing backup does not match the original state. No changes made.'
    }
  }else{
    $null=[IO.Directory]::CreateDirectory((Split-Path -Parent $backup))
    $bytes=[Text.Encoding]::UTF8.GetBytes(($state | ConvertTo-Json -Depth 4))
    $stream=[IO.File]::Open($backup,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try{$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose()}
  }
  $latest=Get-GuardInternetState
  if(!(Test-BridgeOriginal $latest) -or $latest.Proxy -ne $state.Proxy -or $latest.Exceptions -ne $state.Exceptions){throw 'Settings changed before apply.'}
  try{
    [UserProxyPoless]::Set(3,$server)
    $after=Get-GuardInternetState
    if($after.Active -ne $server -or $after.Proxy -ne $server -or $after.Enabled -ne 1 -or $after.Exceptions -ne $state.Exceptions -or $after.Flags -ne 3){throw 'Active WinINET proxy verification failed'}
    Write-Output 'Windows proxy verified. Current user only.'
  }catch{
    $latest=Get-GuardInternetState
    if($latest.Proxy -eq $server -and !$latest.HasPac -and !$latest.HasAutoDetect -and $latest.Exceptions -eq $state.Exceptions){
      [UserProxyPoless]::Set([int]$state.Flags,$state.Proxy)
    }
    throw
  }
}
if($Action -eq 'Restore'){
  if(!(Test-Path -LiteralPath $backup)){Write-Output 'No backup for system proxy. Nothing to restore.';return}
  $old=Get-Content -Raw -Encoding UTF8 -LiteralPath $backup | ConvertFrom-Json
  if(!(Test-BridgeOriginal $old)){throw 'Unexpected backup values.'}
  if($state.Proxy -eq $old.Proxy -and $state.Enabled -eq $old.Enabled){Write-Output 'Original proxy is already restored.';return}
  if($state.Proxy -ne $server -or $state.Flags -notin 1,3 -or $state.HasPac -or $state.HasAutoDetect -or $state.Exceptions -ne $old.Exceptions){Write-Warning 'Other proxy settings found. No changes made.';return}
  [UserProxyPoless]::Set([int]$old.Flags,[string]$old.Proxy)
  $after=Get-GuardInternetState
  if($after.Enabled -ne $old.Enabled -or $after.Active -ne $old.Active -or $after.Proxy -ne $old.Proxy){throw 'Could not verify original settings.'}
  Write-Output 'Original proxy restored and verified.'
}
