[CmdletBinding()]
param([ValidateSet('Check','Start','Stop','EnableLogin','DisableLogin','Copy')][string]$Action='Check')
$ErrorActionPreference='Stop'
$base = Join-Path $env:LOCALAPPDATA 'ClashAIGuard-Poless\Clash-Verge'
$program = Join-Path $base 'PolessSubscription.exe'
$link = Join-Path ([Environment]::GetFolderPath('Startup')) 'Poless Subscription for Clash Verge.lnk'
$combinedLink = Join-Path ([Environment]::GetFolderPath('Startup')) 'Clash AI Guard (PolessVPN).lnk'
$bundled = (Test-Path -LiteralPath $combinedLink) -and ((New-Object -ComObject WScript.Shell).CreateShortcut($combinedLink).TargetPath -eq (Join-Path $base 'PolessVerge.exe'))
$address = 'http://127.0.0.1:17898/poless.yaml'
function Test-PolessSubscriptionShortcut {
    if (!(Test-Path -LiteralPath $link)) {return $false}
    $existing = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
    if ($existing.TargetPath -ne $program -or $existing.Arguments) {throw 'A different shortcut already uses this name. No changes made.'}
    return $true
}
function Read-PolessLocalData([string]$Uri) {
    if($Uri -notin $address,'http://127.0.0.1:17898/nodes.yaml'){throw 'Unexpected local URL.'}
    $request=[System.Net.HttpWebRequest]::Create($Uri)
    $request.Proxy=$null
    $request.AllowAutoRedirect=$false
    $request.Timeout=3500
    $request.ReadWriteTimeout=3500
    $request.KeepAlive=$false
    $response=$request.GetResponse()
    try {
        if([int]$response.StatusCode -ne 200 -or $response.ContentLength -lt 1 -or $response.ContentLength -gt 65536){throw 'Unexpected local response.'}
        $reader=New-Object System.IO.BinaryReader($response.GetResponseStream())
        try {
            $bytes=$reader.ReadBytes([int]$response.ContentLength)
            if($bytes.Length -ne $response.ContentLength){throw 'Truncated local response.'}
            return ,$bytes
        } finally {$reader.Dispose()}
    } finally {$response.Dispose()}
}
function Test-PolessSubscriptionService {
    $pids=@(Get-Process -Name PolessSubscription -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $program} | Select-Object -ExpandProperty Id)
    if(!$pids.Count){return $false}
    $listeners=@(Get-NetTCPConnection -State Listen -LocalPort 17898,17899 -ErrorAction SilentlyContinue)
    if($listeners.Count -ne 2 -or $listeners.LocalPort -notcontains 17899 -or $listeners.LocalPort -notcontains 17898){return $false}
    foreach($listener in $listeners){if($listener.LocalAddress -ne '127.0.0.1' -or $listener.OwningProcess -notin $pids){return $false}}
    try {
        $expected=[IO.File]::ReadAllBytes((Join-Path $base 'Poless-Clash.yaml'))
        $actual=Read-PolessLocalData $address
        return [Convert]::ToBase64String($actual) -ceq [Convert]::ToBase64String($expected)
    } catch {return $false}
}
function Start-PolessSubscriptionService {
    if(!(Test-PolessSubscriptionService)){
        Start-Process -FilePath $program -WorkingDirectory $base -WindowStyle Hidden
        Start-Sleep -Milliseconds 550
        if(!(Test-PolessSubscriptionService)){throw 'Could not verify the local subscription on port 17898.'}
    }
}
switch($Action) {
    'EnableLogin' {
        Start-PolessSubscriptionService
        if(!$bundled -and !(Test-PolessSubscriptionShortcut)){
            $shortcut=(New-Object -ComObject WScript.Shell).CreateShortcut($link)
            $shortcut.TargetPath=$program
            $shortcut.WorkingDirectory=$base
            $shortcut.Description='Clash Verge local subscription on 127.0.0.1 port 17898'
            $shortcut.Save()
            if(!(Test-PolessSubscriptionShortcut)){throw 'Could not verify the shortcut.'}
        }
    }
    'DisableLogin' {
        if(Test-PolessSubscriptionShortcut){Remove-Item -LiteralPath $link}
        if($bundled){Write-Output 'AI Guard starts both programs from one shortcut. Use BackToGuard.cmd to restore the previous startup.'}
    }
    'Start' {Start-PolessSubscriptionService}
    'Copy' {
        Start-PolessSubscriptionService
        Set-Clipboard -Value $address
        Write-Output 'Subscription URL copied.'
    }
    'Stop' {
        if(Get-Process -Name 'PolessVerge' -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq "$base\PolessVerge.exe"}){
            throw 'Clash Verge is using the relay. Quit Verge from its tray menu first. Offline standby will take over.'
        }
        Start-Process -FilePath $program -WorkingDirectory $base -ArgumentList '--stop' -WindowStyle Hidden -Wait
        Start-Sleep -Milliseconds 300
        if(Test-PolessSubscriptionService){throw 'The local subscription is still running.'}
    }
}
$active=Test-PolessSubscriptionService
function Test-LoginEnabled([string]$item){
    $state=Get-ItemPropertyValue -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder' -Name (Split-Path -Leaf $item) -ErrorAction SilentlyContinue
    return (!$state -or $state[0] -in 2,6)
}
$login=($bundled -and (Test-LoginEnabled $combinedLink)) -or ((Test-PolessSubscriptionShortcut) -and (Test-LoginEnabled $link))
Write-Output "Subscription running = $active"
Write-Output "Start on sign-in = $login"
if($bundled){Write-Output 'Startup owner = PolessVerge (AI Guard)'}
if ($active) {
    Write-Output $address
    $wc = New-Object Net.WebClient
    try {
        $wc.Proxy=$null
        $payload=$wc.DownloadString('http://127.0.0.1:17898/nodes.yaml')
        if($payload -match 'type: socks5'){Write-Output 'PolessVPN local SOCKS5 detected.'}
        elseif($payload -match 'type: reject'){Write-Output 'PolessVPN not detected. The published node currently rejects connections.'}
        else{throw 'Unexpected node response.'}
    } finally {$wc.Dispose()}
}
