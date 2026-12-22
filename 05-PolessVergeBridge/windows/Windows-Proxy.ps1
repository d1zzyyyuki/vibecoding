[CmdletBinding()]
param([Parameter(Mandatory=$true)][ValidateSet('Check','Connect','Restore')][string]$Action)
$ErrorActionPreference='Stop'
if([IntPtr]::Size -ne 8){throw 'Please run x64 PowerShell.'}
$root=Join-Path $env:LOCALAPPDATA 'ClashAIGuard-Poless'
$backup=Join-Path $root 'backup\windows-proxy.json'
$homeDir=Join-Path $env:APPDATA 'io.github.clash-verge-rev.clash-verge-rev'
$port=17896
if(Test-Path -LiteralPath "$homeDir\config.yaml"){
  $body=Get-Content -LiteralPath "$homeDir\config.yaml" -Raw -Encoding UTF8
  if($body -match '(?m)^mixed-port: (1789[67])\r?$'){$port=[int]$Matches[1]}
}
$server="127.0.0.1:$port"
$inet='HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
if(-not ('UserProxyPoless' -as [type])){
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.ComponentModel;

public class UserProxyPoless{
  [StructLayout(LayoutKind.Sequential)]
  struct PerConnList {
    public int size;
    public IntPtr connection;
    public int count;
    public int error;
    public IntPtr options;
  }
  [StructLayout(LayoutKind.Explicit,Size=16)]
  struct PerConnOption {
    [FieldOffset(0)]public int option;
    [FieldOffset(8)]public int flags;
    [FieldOffset(8)]public IntPtr str;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct IEConfig {
    [MarshalAs(UnmanagedType.Bool)]public bool autoDetect;
    public IntPtr configUrl,proxy,bypass;
  }
  [DllImport("wininet.dll",EntryPoint="InternetSetOptionW",SetLastError=true)]
  static extern bool Change(IntPtr handle,int option,ref PerConnList list,int size);
  [DllImport("wininet.dll",EntryPoint="InternetSetOptionW",SetLastError=true)]
  static extern bool Notify(IntPtr handle,int option,IntPtr value,int size);
  [DllImport("winhttp.dll",SetLastError=true)]
  static extern bool WinHttpGetIEProxyConfigForCurrentUser(out IEConfig config);
  [DllImport("kernel32.dll")]static extern IntPtr GlobalFree(IntPtr mem);

  public static string GetProxy() {
    IEConfig c;
    if(!WinHttpGetIEProxyConfigForCurrentUser(out c))throw new Win32Exception();
    try{return Marshal.PtrToStringUni(c.proxy)??"";}
    finally{
      if(c.proxy!=IntPtr.Zero)GlobalFree(c.proxy);
      if(c.configUrl!=IntPtr.Zero)GlobalFree(c.configUrl);
      if(c.bypass!=IntPtr.Zero)GlobalFree(c.bypass);
    }
  }

  public static void Set(int flags,string proxy) {
    if(IntPtr.Size!=8)throw new PlatformNotSupportedException();
    IntPtr name=Marshal.StringToHGlobalUni(proxy);
    IntPtr buf=Marshal.AllocHGlobal(32);
    try {
      PerConnOption a=new PerConnOption();a.option=1;a.flags=flags;
      PerConnOption b=new PerConnOption();b.option=2;b.str=name;
      Marshal.StructureToPtr(a,buf,false);
      Marshal.StructureToPtr(b,IntPtr.Add(buf,16),false);
      PerConnList data=new PerConnList();data.size=Marshal.SizeOf(typeof(PerConnList));
      data.count=2;data.options=buf;
      if(!Change(IntPtr.Zero,75,ref data,data.size))throw new Win32Exception();
      Notify(IntPtr.Zero,39,IntPtr.Zero,0);
      Notify(IntPtr.Zero,37,IntPtr.Zero,0);
    }finally{Marshal.FreeHGlobal(buf);Marshal.FreeHGlobal(name);}
  }
}
'@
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
function Test-GuardBaseline($settings) {
  if($settings.HasPac -or $settings.HasAutoDetect -or $settings.Flags -ne 1 -or $settings.Enabled -ne 0 -or $settings.Active){return $false}
  if($settings.Exceptions -ne '<local>'){return $false}
  if([string]::IsNullOrEmpty([string]$settings.Proxy)){return $true}
  if($settings.Proxy -notmatch '\A127\.0\.0\.1:([1-9][0-9]{0,4})\z'){return $false}
  return [int]$Matches[1] -le 65535
}
if($Action -eq 'Check'){
  [pscustomobject]@{Enabled=$state.Enabled;Flags=$state.Flags;Port=$port;UsingGuard=($state.Active -eq $server);HasPac=$state.HasPac;LocalBypass=($state.Exceptions -eq '<local>')}
  return
}
if($Action -eq 'Connect'){
  $owner=@(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $port -State Listen)
  if($owner.Count -ne 1 -or (Get-Process -Id $owner[0].OwningProcess).Path -ne "$root\bin\mihomo.exe"){throw 'Guard is not listening locally.'}
  if($state.Active -eq $server){Write-Output 'Guard is already the current proxy.';return}
  if(!(Test-GuardBaseline $state)){
    throw 'Internet settings changed since setup. No proxy settings modified.'
  }
  if(!(Test-Path -LiteralPath $backup)){
    $state | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $backup -Encoding utf8
  }else{
    $original=Get-Content -Raw -Encoding UTF8 -LiteralPath $backup | ConvertFrom-Json
    if(!(Test-GuardBaseline $original) -or $original.Proxy -ne $state.Proxy){throw 'Proxy baseline differs from backup. No changes made.'}
  }
  try{
    [UserProxyPoless]::Set(3,$server)
    $after=Get-GuardInternetState
    if($after.Active -ne $server -or $after.Proxy -ne $server -or $after.Enabled -ne 1 -or $after.Exceptions -ne $state.Exceptions -or $after.Flags -ne 3){throw 'Active WinINET proxy verification failed'}
    Write-Output 'Windows proxy verified. Current user only.'
  }catch{
    [UserProxyPoless]::Set([int]$state.Flags,$state.Proxy)
    throw
  }
}
if($Action -eq 'Restore'){
  if(!(Test-Path -LiteralPath $backup)){Write-Output 'No backup for system proxy. Nothing to restore.';return}
  $old=Get-Content -Raw -Encoding UTF8 -LiteralPath $backup | ConvertFrom-Json
  if(!(Test-GuardBaseline $old)){throw 'Unexpected backup values.'}
  if($state.Proxy -eq $old.Proxy -and $state.Enabled -eq $old.Enabled){Write-Output 'Original proxy is already restored.';return}
  if($state.Proxy -ne $server -or $state.Flags -notin 1,3 -or $state.HasPac -or $state.HasAutoDetect -or $state.Exceptions -ne $old.Exceptions){Write-Warning 'Other proxy settings found. No changes made.';return}
  [UserProxyPoless]::Set([int]$old.Flags,[string]$old.Proxy)
  $after=Get-GuardInternetState
  if($after.Enabled -ne $old.Enabled -or $after.Active -ne $old.Active -or $after.Proxy -ne $old.Proxy){throw 'Could not verify original settings.'}
  Write-Output 'Original proxy restored and verified.'
}
