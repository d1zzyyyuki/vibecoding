# Compile into a new output directory. Never launch, install, or replace a program.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$fx=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$csc=Join-Path $fx 'csc.exe'
if(!(Test-Path -LiteralPath $csc -PathType Leaf)){throw 'The Windows .NET Framework x64 compiler is required.'}
$out=Join-Path $root ('build\check-'+[Guid]::NewGuid().ToString('N'))
$null=New-Item -ItemType Directory -Path $out
function Invoke-BridgeCompile([string]$Name,[string[]]$Options,[string]$Kind='winexe'){
    $output=Join-Path $out "$Name.exe"
    & $csc /nologo /optimize+ /platform:x64 /codepage:65001 "/target:$Kind" "/out:$output" @Options
    if($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $output -PathType Leaf)){throw "Failed to compile $Name"}
    Write-Output "Compiled $Name"
}
Invoke-BridgeCompile 'PolessPanel' @(
    "/reference:$fx\WPF\UIAutomationClient.dll"
    "/reference:$fx\WPF\UIAutomationTypes.dll"
    "/reference:$fx\WPF\WindowsBase.dll"
    '/reference:Accessibility.dll'
    '/reference:System.Web.Extensions.dll'
    "$root\regions\PolessPanel.cs"
) 'exe'
Invoke-BridgeCompile 'RegionHost' @("$root\regions\RegionHost.cs")
Invoke-BridgeCompile 'PolessGuard' @("$root\windows\PolessGuard.cs")
Invoke-BridgeCompile 'PolessVerge' @("$root\windows\PolessVerge.cs","$root\windows\UserProxyPoless.cs")
Invoke-BridgeCompile 'PolessSubscription' @("/resource:$root\examples\blocked.example.yaml,ClashProfile","$root\windows\PolessSubscription.cs")
Write-Output "Build check completed in $out"
Write-Warning 'Test build only. The subscription resource rejects all traffic. Do not install or distribute these binaries.'
