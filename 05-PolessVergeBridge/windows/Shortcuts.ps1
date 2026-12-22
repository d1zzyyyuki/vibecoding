# Existing bridge only. Preview by default. Never overwrite an unrelated shortcut.
[CmdletBinding()]
param([switch]$CreateMissing)
$ErrorActionPreference='Stop'
$base=Join-Path $env:LOCALAPPDATA 'ClashAIGuard-Poless\Clash-Verge'
$launcher=Join-Path $base 'PolessVerge.exe'
$icon=Join-Path $base 'Verge-2.5.10\clash-verge.exe'
$startup=[Environment]::GetFolderPath('Startup')
$desktop=[Environment]::GetFolderPath('Desktop')
$items=@(
    @{Location=$startup;Name='Clash AI Guard (PolessVPN).lnk';Args='';Description='Start Clash Verge and the local subscription quietly'}
    @{Location=$desktop;Name='Clash Verge - PolessVPN.lnk';Args='--open';Description='Open Clash Verge with PolessVPN and AI Guard'}
)
if(!$desktop -or !$startup -or !(Test-Path -LiteralPath $launcher -PathType Leaf) -or !(Test-Path -LiteralPath $icon -PathType Leaf)){
    throw 'Existing bridge installation required.'
}
if(Test-Path -LiteralPath (Join-Path $startup 'Poless Subscription for Clash Verge.lnk')){
    throw 'Check for a legacy standalone login entry before installing the combined one.'
}
$auto=Get-ItemPropertyValue -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder' -Name $items[0].Name -ErrorAction SilentlyContinue
if($auto -and $auto[0] -notin 2,6){throw 'Windows has disabled the login entry. Approval state was not changed.'}
$shell=New-Object -ComObject WScript.Shell
function Test-BridgeShortcut($item) {
    $path=Join-Path $item.Location $item.Name
    if(!(Test-Path -LiteralPath $path)){return $false}
    $link=$shell.CreateShortcut($path)
    if($link.TargetPath -ne $launcher -or $link.WorkingDirectory -ne $base -or $link.Arguments -cne $item.Args){
        throw "Unexpected shortcut target or arguments: $($item.Name)"
    }
    return $true
}
$missing=foreach($item in $items){
    if(Test-BridgeShortcut $item){Write-Host "Verified $($item.Name)"}
    else {Write-Host "Missing $($item.Name)";$item}
}
if(!$CreateMissing -or !$missing){return}
$check=Start-Process -FilePath $launcher -ArgumentList '--validate' -WindowStyle Hidden -WorkingDirectory $base -Wait -PassThru
if($check.ExitCode -ne 0){throw 'Launcher preflight failed.'}
foreach($item in $missing){
    $path=Join-Path $item.Location $item.Name
    if(Test-BridgeShortcut $item){continue}
    $tmp=Join-Path $item.Location ('bridge-'+[Guid]::NewGuid().ToString('N')+'.lnk')
    try{
        $link=$shell.CreateShortcut($tmp)
        $link.TargetPath=$launcher
        $link.WorkingDirectory=$base
        $link.Arguments=$item.Args
        $link.IconLocation=$icon+',0'
        $link.Description=$item.Description
        $link.Save()
        [IO.File]::Move($tmp,$path)
        if(!(Test-BridgeShortcut $item)){throw 'Shortcut verification failed.'}
        Write-Host "Created $($item.Name)"
    }finally{
        if(Test-Path -LiteralPath $tmp){Remove-Item -LiteralPath $tmp}
    }
}
