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
$entry=Join-Path $out 'CompileOnly.g.cs'
$pins=Join-Path $out 'BuildPins.g.cs'
$ports=Join-Path $root 'windows\BridgePorts.cs'
# Even an accidental double-click must not start a bridge, change the proxy,
# invoke a client button or signal an existing instance.
Set-Content -LiteralPath $entry -Encoding ASCII -Value 'internal static class CompileOnly {public static int Main(){return 2;}}'
function Invoke-BridgeCompile([string]$Name,[string[]]$Options,[string]$Kind='winexe'){
    $output=Join-Path $out "$Name.exe"
    & $csc /nologo /optimize+ /platform:x64 /codepage:65001 /main:CompileOnly "/target:$Kind" "/out:$output" $entry @Options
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
Invoke-BridgeCompile 'PolessGuard' @($ports,"$root\windows\PolessGuard.cs")
Push-Location -LiteralPath $root
try{
    Invoke-BridgeCompile 'PolessSubscription' @('/resource:examples\blocked.example.yaml,ClashProfile',$ports,"$root\windows\PolessSubscription.cs")
}finally{Pop-Location}
# Pin only the companions just compiled here. Vendor hashes remain fixed.
$values=@(
    'internal static class BuildPins {'
    ('    internal const string Region="{0}";' -f (Get-FileHash -LiteralPath "$out\RegionHost.exe" -Algorithm SHA256).Hash)
    ('    internal const string Guard="{0}";' -f (Get-FileHash -LiteralPath "$out\PolessGuard.exe" -Algorithm SHA256).Hash)
    ('    internal const string Subscription="{0}";' -f (Get-FileHash -LiteralPath "$out\PolessSubscription.exe" -Algorithm SHA256).Hash)
    '}'
)
Set-Content -LiteralPath $pins -Value $values -Encoding ASCII
Invoke-BridgeCompile 'PolessVerge' @($pins,$ports,"$root\windows\PolessVerge.cs","$root\windows\UserProxyPoless.cs")
if($PSVersionTable.PSEdition -eq 'Desktop'){
    & "$root\tests\Test-Windows.ps1" -BuildDirectory $out
}else{
    Write-Warning 'To verify .NET Framework metadata, run tests\Test-Windows.ps1 in Windows PowerShell 5.1.'
}
Write-Output "Build check completed in $out"
Write-Warning 'Compile checks only. Entry points are inert and the sample rejects all traffic. Do not distribute the build directory.'
