# User-installed Clash Verge startup action, confined to this profile's local companion.
$ErrorActionPreference='Stop'
$base=Split-Path -Parent $MyInvocation.MyCommand.Path
if(Test-Path -LiteralPath (Join-Path $base 'enabled') -PathType Leaf){
    Start-Process -FilePath (Join-Path $base 'RegionHost.exe') -WorkingDirectory $base -WindowStyle Hidden
}

