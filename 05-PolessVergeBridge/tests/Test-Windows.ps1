# Run with Windows PowerShell 5.1 after tools\Build.ps1.
# Exercise only pure decisions and reflection-only metadata, never a program entry point.
[CmdletBinding()]
param([string]$BuildDirectory)
$ErrorActionPreference='Stop'
if($PSVersionTable.PSEdition -ne 'Desktop'){throw 'Use Windows PowerShell 5.1 (powershell.exe).'}
$root=Split-Path -Parent $PSScriptRoot
if(!$BuildDirectory){
    $latest=Get-ChildItem -LiteralPath "$root\build" -Filter 'check-*' -Directory | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
    if(!$latest){throw 'Run tools\Build.ps1 first.'}
    $BuildDirectory=$latest.FullName
}
$script:checks=0
function Assert-BridgeCheck([bool]$Ok,[string]$Description){
    if(!$Ok){throw "Failed: $Description"}
    $script:checks++
}
function Assert-BridgeRefusal([scriptblock]$Attempt,[string]$Description){
    $refused=$false
    try{$null=& $Attempt}catch [IO.IOException]{$refused=$true}
    Assert-BridgeCheck $refused $Description
}
if(!('BridgePorts' -as [type])){Add-Type -Path (Join-Path $root 'windows\BridgePorts.cs')}
foreach($port in @(0,1053,17895,17896,17897,17898,17899,17900,65536)){
    Assert-BridgeCheck (![BridgePorts]::CanBeUpstream($port)) "reserved or invalid port $port"
}
Assert-BridgeCheck ([BridgePorts]::CanBeUpstream(49152)) 'valid ephemeral port'
Assert-BridgeCheck ([BridgePorts]::OwnNetwork('','127.0.0.1:17896',1)) 'managed proxy'
Assert-BridgeCheck ([BridgePorts]::OwnNetwork('','127.0.0.1:17896',1,0)) 'managed proxy with auto-detect off'
Assert-BridgeCheck (![BridgePorts]::OwnNetwork('','',0,1)) 'auto-detect left alone'
Assert-BridgeCheck (![BridgePorts]::OwnNetwork('http://example.invalid/','',0)) 'PAC left alone'
Assert-BridgeCheck (![BridgePorts]::OwnNetwork('','127.0.0.1:8080',1)) 'other proxy left alone'
Assert-BridgeCheck ([BridgePorts]::ShouldFallback($false,$true,$false,$false)) 'fallback on failed startup'
Assert-BridgeCheck (![BridgePorts]::ShouldFallback($false,$true,$true,$false)) 'fallback skipped while client runs'
Assert-BridgeCheck (![BridgePorts]::ShouldFallback($false,$true,$false,$true)) 'fallback skipped while core runs'
Assert-BridgeCheck ([BridgePorts]::ShouldFallback($true,$false,$true,$true)) 'fallback restores stopped guard'
foreach($current in 17896,17897){
    $alternate=if($current -eq 17896){17897}else{17896}
    Assert-BridgeCheck ([BridgePorts]::Choose($current,$true,$true,$false,$false) -eq $current) 'free port stays put'
    Assert-BridgeCheck ([BridgePorts]::Choose($current,$true,$false,$true,$true) -eq $alternate) 'known conflict uses spare port'
    Assert-BridgeRefusal {[BridgePorts]::Choose($current,$false,$true,$false,$true)} 'occupied Edge port'
    Assert-BridgeRefusal {[BridgePorts]::Choose($current,$true,$false,$false,$true)} 'unknown mixed port owner'
    Assert-BridgeRefusal {[BridgePorts]::Choose($current,$true,$false,$true,$false)} 'both ports occupied'
    $text="mixed-port: $current" + [char]13 + [char]10 + "  mixed-port: $current"
    $expected="mixed-port: $alternate" + [char]13 + [char]10 + "  mixed-port: $current"
    Assert-BridgeCheck ([BridgePorts]::Rebind($text,'mixed-port',$current,$alternate) -ceq $expected) 'preserve nested values and CRLF'
    Assert-BridgeCheck ([BridgePorts]::ReadMixed($text) -eq $current) 'read mixed port'
    Assert-BridgeCheck ([BridgePorts]::Rebind("verge_mixed_port: $current",'verge_mixed_port',$current,$alternate) -ceq "verge_mixed_port: $alternate") 'Verge port update'
}
Assert-BridgeRefusal {[BridgePorts]::ReadMixed("mixed-port: 17896" + [char]10 + "mixed-port: 17897")} 'ambiguous configuration'
Assert-BridgeRefusal {[BridgePorts]::ReadMixed('mixed-port: 17895')} 'HTTP port is never mixed'
$base=@('port: 17895','mixed-port: 17896','mode: rule','allow-lan: false','ipv6: false') -join [char]10
$template=$base + [char]10 + '    port: __POLESS_PORT__'
Assert-BridgeCheck ([BridgePorts]::RenderGuard($base,17897,0).Contains('mixed-port: 17897')) 'offline port'
Assert-BridgeCheck ([BridgePorts]::RenderGuard($template,17896,49152).Contains('port: 49152')) 'valid local template'
Assert-BridgeRefusal {[BridgePorts]::RenderGuard($template,17896,17899)} 'relay loop'
Assert-BridgeRefusal {[BridgePorts]::RenderGuard($base,17896,49152)} 'missing placeholder'
Assert-BridgeRefusal {[BridgePorts]::RenderGuard($template,17896,0)} 'offline placeholder'
Assert-BridgeRefusal {[BridgePorts]::RenderGuard($template.Replace('allow-lan: false','allow-lan: true'),17896,49152)} 'LAN enabled'
Assert-BridgeRefusal {[BridgePorts]::RenderGuard($template.Replace('port: 17895','other-port: 17895'),17896,49152)} 'wrong Edge key'
foreach($path in @('windows\Windows-Proxy.ps1','windows\Test-Bridge.ps1','regions\StartRegions.ps1','tools\Build.ps1')){
    $errors=$null
    $null=[System.Management.Automation.Language.Parser]::ParseFile((Join-Path $root $path),[ref]$null,[ref]$errors)
    Assert-BridgeCheck (!$errors) "PowerShell syntax $path"
}
$metadata=@{}
foreach($name in @('PolessPanel','RegionHost','PolessGuard','PolessSubscription','PolessVerge')){
    $asm=[Reflection.Assembly]::ReflectionOnlyLoadFrom((Join-Path $BuildDirectory "$name.exe"))
    Assert-BridgeCheck ($asm.EntryPoint.DeclaringType.Name -ceq 'CompileOnly') "inert entry $name"
    $metadata[$name]=$asm
}
$pins=$metadata.PolessVerge.GetType('BuildPins',$true)
foreach($item in @{Guard='PolessGuard';Region='RegionHost';Subscription='PolessSubscription'}.GetEnumerator()){
    $field=$pins.GetField($item.Key,[Reflection.BindingFlags]'NonPublic,Static')
    $hash=(Get-FileHash -LiteralPath (Join-Path $BuildDirectory ($item.Value+'.exe')) -Algorithm SHA256).Hash
    Assert-BridgeCheck ($field.GetRawConstantValue() -ceq $hash) "companion pin $($item.Key)"
}
$file=Join-Path $root 'examples\blocked.example.yaml'
$stream=$metadata.PolessSubscription.GetManifestResourceStream('ClashProfile')
try{
    $digest=(Get-FileHash -InputStream $stream -Algorithm SHA256).Hash
    Assert-BridgeCheck ($digest -ceq (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash) 'embedded fixture bytes'
}finally{$stream.Dispose()}
$rules=([IO.File]::ReadAllText($file) -split '(?m)^rules:\r?\n')
Assert-BridgeCheck ($rules.Count -eq 2 -and $rules[1].Trim() -ceq '- MATCH,REJECT') 'deny-only fixture'
Write-Output "Windows offline checks passed: $script:checks"
