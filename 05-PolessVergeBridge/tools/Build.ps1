# Windows x64. Build into a fresh directory. Do not install or start the bridge.
[CmdletBinding()]
param([string]$TemplateDirectory)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$fx = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$csc = Join-Path $fx 'csc.exe'
if (!(Test-Path -LiteralPath $csc -PathType Leaf)) {throw 'Install the x64 .NET Framework 4.x compiler and WPF assemblies.'}
$local = ![string]::IsNullOrWhiteSpace($TemplateDirectory)
$kind = if ($local) {'local'} else {'check'}
$parent = Join-Path $root 'build'
if (!(Test-Path -LiteralPath $parent)) {New-Item -ItemType Directory -Path $parent | Out-Null}
$item = Get-Item -LiteralPath $parent -Force
if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'Unexpected build directory.'}
$out = Join-Path $parent ($kind+'-'+[Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $out | Out-Null
$fixture = Join-Path $root 'examples\blocked.example.yaml'
$profile = $fixture
$utf8 = New-Object System.Text.UTF8Encoding($false)
function Get-BridgeDigest([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
}
$standby = $safe = 'UNAVAILABLE'
if ($local) {
    $templates = (Resolve-Path -LiteralPath $TemplateDirectory).Path
    & node.exe "$PSScriptRoot\prepare-profiles.cjs" $templates "$out\profiles"
    if ($LASTEXITCODE -ne 0) {throw 'Profile generation failed.'}
    $profile = "$out\profiles\Poless-Clash.yaml"
    $standby = Get-BridgeDigest "$out\profiles\safe-direct.yaml"
    $safe = Get-BridgeDigest "$out\profiles\LSafeLocal.yaml"
}
$profileConstants = @"
internal static class BridgeProfiles {
    internal const string Standby = "$standby";
    internal const string SafeProfile = "$safe";
}
"@
[IO.File]::WriteAllText("$out\BridgeProfiles.g.cs",$profileConstants,$utf8)
function Invoke-BridgeCompile([string]$Name,[string[]]$Sources,[string]$Target='winexe',[switch]$IsTest) {
    $output = Join-Path $out "$Name.exe"
    $extra = @()
    if ($IsTest) {
        $extra = @('/main:BridgeTests')
    } elseif (!$local) {
        # A check build cannot touch a desktop, registry or real subscription,
        # even when someone double-clicks the output.
        $extra = @('/main:CheckOnly',"$root\tests\CheckOnly.cs")
    }
    & $csc /nologo /optimize+ /platform:x64 /codepage:65001 /warnaserror+ "/target:$Target" "/out:$output" @Sources @extra
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $output -PathType Leaf)) {throw "Failed to compile $Name"}
    Write-Output "Compiled $Name"
    if (!$local -and !$IsTest) {
        $check = Start-Process -FilePath $output -WindowStyle Hidden -WorkingDirectory $out -Wait -PassThru
        if ($check.ExitCode -ne 64) {throw "Check build of $Name is not inert."}
    }
}
$win = "$root\windows"
$policy = "$win\BridgePolicy.cs"
$probe = "$win\BridgeProbe.cs"
$subscription = "$win\PolessSubscription.cs"
$profiles = "$out\BridgeProfiles.g.cs"
Invoke-BridgeCompile 'PolessPanel' @(
    "/reference:$fx\WPF\UIAutomationClient.dll"
    "/reference:$fx\WPF\UIAutomationTypes.dll"
    "/reference:$fx\WPF\WindowsBase.dll"
    '/reference:Accessibility.dll'
    '/reference:System.Web.Extensions.dll'
    "$root\regions\PolessPanel.cs"
) 'exe'
Invoke-BridgeCompile 'RegionHost' @("$root\regions\RegionHost.cs")
Invoke-BridgeCompile 'PolessGuard' @($policy,$probe,$profiles,"$win\PolessGuard.cs")
Invoke-BridgeCompile 'PolessSubscription' @("/resource:$profile,ClashProfile",$policy,$subscription)
$pins = @"
internal static class BridgePins {
    internal const string Subscription = "$(Get-BridgeDigest "$out\PolessSubscription.exe")";
    internal const string RegionHost = "$(Get-BridgeDigest "$out\RegionHost.exe")";
    internal const string Guard = "$(Get-BridgeDigest "$out\PolessGuard.exe")";
}
"@
[IO.File]::WriteAllText("$out\BridgePins.g.cs",$pins,$utf8)
Invoke-BridgeCompile 'PolessVerge' @($policy,$probe,$profiles,"$out\BridgePins.g.cs","$win\BridgeHandover.cs","$win\PolessVerge.cs","$win\UserProxyPoless.cs")
Invoke-BridgeCompile 'BridgeTests' @($policy,$probe,$subscription,"$win\BridgeHandover.cs","$root\tests\BridgeTests.cs") 'exe' -IsTest
if ($local) {
    & "$out\BridgeTests.exe" "$out\profiles\safe-direct.yaml" "$out\profiles\LSafeLocal.yaml"
} else {
    & "$out\BridgeTests.exe"
}
if ($LASTEXITCODE -ne 0) {throw 'Offline checks failed.'}
Write-Output "Build completed in $out"
if ($local) {Write-Warning 'Local maintenance build. No application data or system settings changed. Keep outputs private.'}
else {Write-Output 'All five check binaries returned 64. No installation performed.'}
