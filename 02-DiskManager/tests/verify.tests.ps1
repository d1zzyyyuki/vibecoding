#requires -Version 5.1
# Regression self-checks for 02-DiskManager/tools/verify.ps1.
# Uses only a temp directory and a compiled mock child process: no elevation, no real selftest,
# no access to real disks. Covers: child exit code, this run's unique fresh report (a stale
# passed=true report must not bypass it), strictly boolean passed, a non-empty JSON object root,
# and rejection of duplicate top-level keys (including duplicate passed).
# Keep this file ASCII-only: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$verify = Join-Path $root 'tools\verify.ps1'
if (-not (Test-Path -LiteralPath $verify -PathType Leaf)) { throw "missing verify script: $verify" }
$hostExe = (Get-Process -Id $PID).Path

$tempRoot = Join-Path ([IO.Path]::GetTempPath()) ('DiskManager-verify-tests-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$script:checkCount = 0
$script:failedCount = 0
$script:failures = New-Object System.Collections.Generic.List[string]

function Add-Result {
    param([bool]$Ok, [string]$Name, [string]$Detail = '')
    $script:checkCount++
    $suffix = ''
    if ($Detail) { $suffix = '  ' + $Detail }
    if ($Ok) {
        Write-Host ("PASS {0}{1}" -f $Name, $suffix)
    } else {
        $script:failedCount++
        $script:failures.Add($Name + $suffix)
        Write-Host ("FAIL {0}{1}" -f $Name, $suffix)
    }
}

function New-Fixture {
    param([string]$Name, [string]$Content)
    $path = Join-Path $fixtureDir $Name
    [IO.File]::WriteAllText($path, $Content, (New-Object System.Text.UTF8Encoding($false)))
    return $path
}

function Invoke-VerifyCase {
    param(
        [string]$Out,
        [int]$MockExit = 0,
        [string]$Template = '',
        [string]$ArgsLog = ''
    )
    $env:DM_MOCK_EXIT = [string]$MockExit
    if ($Template) {
        $env:DM_MOCK_TEMPLATE = $Template
    } else {
        Remove-Item Env:\DM_MOCK_TEMPLATE -ErrorAction SilentlyContinue
    }
    if ($ArgsLog) {
        Remove-Item -LiteralPath $ArgsLog -ErrorAction SilentlyContinue
        $env:DM_MOCK_ARGS = $ArgsLog
    } else {
        Remove-Item Env:\DM_MOCK_ARGS -ErrorAction SilentlyContinue
    }

    # Windows PowerShell 5.1 turns native stderr into a terminating error when EAP=Stop and stderr
    # is merged; relax it here so the test reads verify.ps1 exit code and diagnostics instead.
    $previousEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $raw = & $hostExe -NoProfile -ExecutionPolicy Bypass -File $verify -Out $Out -ExePath $mockExe -NoElevate 2>&1
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousEap
    }
    $text = ($raw | Out-String)
    return [pscustomobject]@{ ExitCode = $code; Output = $text; ArgsLog = $ArgsLog }
}

function Get-MockArgs {
    param([string]$Path)
    $map = @{}
    if ($Path -and (Test-Path -LiteralPath $Path)) {
        foreach ($line in @(Get-Content -LiteralPath $Path)) {
            $eq = $line.IndexOf('=')
            if ($eq -gt 0) { $map[$line.Substring(0, $eq)] = $line.Substring($eq + 1) }
        }
    }
    return $map
}

if (Test-Path -LiteralPath $tempRoot) { Remove-Item -LiteralPath $tempRoot -Recurse -Force }
New-Item -ItemType Directory -Force -Path $tempRoot | Out-Null
$fixtureDir = Join-Path $tempRoot 'fixtures'
$caseRoot = Join-Path $tempRoot 'cases'
New-Item -ItemType Directory -Force -Path $fixtureDir, $caseRoot | Out-Null

try {
    # ---- Compile the minimal mock child (.NET Framework csc); it only writes the --out temp JSON. ----
    $mockSource = @'
using System;
using System.IO;
using System.Text;

internal static class Program
{
    private static int Main(string[] args)
    {
        string output = null;
        for (int i = 0; i + 1 < args.Length; i++)
        {
            if (args[i] == "--out") output = args[i + 1];
        }

        string log = Environment.GetEnvironmentVariable("DM_MOCK_ARGS");
        if (!String.IsNullOrEmpty(log))
        {
            string existed = (output != null && File.Exists(output)) ? "1" : "0";
            File.AppendAllText(log, "OUT_EXISTED=" + existed + "\r\nOUT=" + output + "\r\n", new UTF8Encoding(false));
        }

        string template = Environment.GetEnvironmentVariable("DM_MOCK_TEMPLATE");
        if (!String.IsNullOrEmpty(template) && output != null)
        {
            // No File.Copy: Windows copies keep the template's old write time; a real selftest writes fresh.
            File.WriteAllBytes(output, File.ReadAllBytes(template));
        }

        int exitCode = 0;
        Int32.TryParse(Environment.GetEnvironmentVariable("DM_MOCK_EXIT"), out exitCode);
        return exitCode;
    }
}
'@
    $mockCs = Join-Path $tempRoot 'Mock.cs'
    [IO.File]::WriteAllText($mockCs, $mockSource, (New-Object System.Text.UTF8Encoding($false)))
    $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    if (-not (Test-Path -LiteralPath $csc)) {
        $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
    }
    if (-not (Test-Path -LiteralPath $csc)) { throw 'csc.exe (.NET Framework 4.x) not found; cannot build the mock selftest child' }
    $mockExe = Join-Path $tempRoot 'DiskManager.Mock.exe'
    & $csc /nologo /target:exe /out:$mockExe /optimize+ $mockCs | Out-Host
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $mockExe -PathType Leaf)) { throw 'failed to compile mock selftest child' }

    $validTemplate = New-Fixture 'valid.json' '{"tool":"DiskManager","version":"1.0.0","passed":true,"elevated":true,"durationMs":1,"disks":[],"checks":[{"name":"mock","passed":true,"detail":"stub"}],"warnings":[],"errors":[]}'
    $falseTemplate = New-Fixture 'false.json' '{"tool":"DiskManager","passed":false,"checks":[{"name":"mock","passed":false}]}'
    $stringTrueTemplate = New-Fixture 'string-true.json' '{"tool":"DiskManager","passed":"true"}'
    $oneTemplate = New-Fixture 'one.json' '{"tool":"DiskManager","passed":1}'
    $missingTemplate = New-Fixture 'missing.json' '{"tool":"DiskManager"}'
    $capitalTemplate = New-Fixture 'capital-passed.json' '{"tool":"DiskManager","Passed":true}'
    $invalidTemplate = New-Fixture 'invalid.json' 'not-json{'
    $nullTemplate = New-Fixture 'null.json' '{"tool":"DiskManager","passed":null}'
    $staleContent = '{"tool":"DiskManager","passed":true,"note":"stale report from an earlier run"}'

    # ---- 1. Happy path: exit 0 + a fresh passed=true report written by this run ----
    $caseDir = Join-Path $caseRoot 'fresh-pass'
    New-Item -ItemType Directory -Force -Path $caseDir | Out-Null
    $out = Join-Path $caseDir 'latest.json'
    $argsLog = Join-Path $caseDir 'args.txt'
    $r = Invoke-VerifyCase -Out $out -MockExit 0 -Template $validTemplate -ArgsLog $argsLog
    $args = Get-MockArgs -Path $argsLog
    $unique = $args['OUT']
    Add-Result ($r.ExitCode -eq 0) 'fresh-report-accepted' ("exit=$($r.ExitCode)")
    Add-Result ($r.Output -match 'VERIFY OK') 'fresh-report-marks-ok' 'stdout contains VERIFY OK'
    Add-Result ($args['OUT_EXISTED'] -eq '0') 'fresh-report-path-did-not-exist-before-child' ("OUT_EXISTED=$($args['OUT_EXISTED'])")
    Add-Result ([bool]$unique -and ($unique -ne $out)) 'fresh-report-path-is-unique-not-out' ("OUT=$unique")
    Add-Result ([bool]$unique -and (Test-Path -LiteralPath $unique -PathType Leaf) -and (Test-Path -LiteralPath $out -PathType Leaf)) 'fresh-report-and-out-copy-exist' ("out=$out")
    if ([bool]$unique -and (Test-Path -LiteralPath $unique) -and (Test-Path -LiteralPath $out)) {
        $same = ([IO.File]::ReadAllText($unique) -eq [IO.File]::ReadAllText($out))
        Add-Result $same 'out-is-copy-of-this-run-report' 'identical content'
    } else {
        Add-Result $false 'out-is-copy-of-this-run-report' 'report or out missing'
    }

    # ---- 2. Non-zero exit 23 + fresh passed=true report: exit code wins, must fail ----
    $caseDir = Join-Path $caseRoot 'exit23-fresh-pass'
    New-Item -ItemType Directory -Force -Path $caseDir | Out-Null
    $out = Join-Path $caseDir 'latest.json'
    $argsLog = Join-Path $caseDir 'args.txt'
    $r = Invoke-VerifyCase -Out $out -MockExit 23 -Template $validTemplate -ArgsLog $argsLog
    Add-Result ($r.ExitCode -eq 1) 'nonzero-exit-with-passing-report-fails' ("exit=$($r.ExitCode)")
    Add-Result ($r.Output -match 'VERIFY FAILED') 'nonzero-exit-prints-verify-failed' 'stdout contains VERIFY FAILED'
    Add-Result ($r.Output -match 'non-zero code 23') 'nonzero-exit-reports-code-23' 'stdout mentions exit code 23'
    Add-Result ($r.Output -notmatch 'VERIFY OK') 'nonzero-exit-never-marks-ok' 'stdout has no VERIFY OK'

    # ---- 3. Only a pre-existing passed=true report and the child writes no fresh report: fail and remove -Out ----
    $caseDir = Join-Path $caseRoot 'stale-out-exit0'
    New-Item -ItemType Directory -Force -Path $caseDir | Out-Null
    $out = Join-Path $caseDir 'latest.json'
    $argsLog = Join-Path $caseDir 'args.txt'
    [IO.File]::WriteAllText($out, $staleContent, (New-Object System.Text.UTF8Encoding($false)))
    $r = Invoke-VerifyCase -Out $out -MockExit 0 -ArgsLog $argsLog
    $args = Get-MockArgs -Path $argsLog
    Add-Result ($r.ExitCode -eq 1) 'stale-out-alone-does-not-pass' ("exit=$($r.ExitCode)")
    Add-Result ($r.Output -match 'was not written') 'missing-fresh-report-is-named' 'stdout says this run report was not written'
    Add-Result (-not (Test-Path -LiteralPath $out)) 'stale-out-is-removed' ("out exists=$(Test-Path -LiteralPath $out)")
    Add-Result ($args['OUT_EXISTED'] -eq '0') 'unique-report-path-not-preexisting' ("OUT_EXISTED=$($args['OUT_EXISTED'])")

    # ---- 4. Review headline case: stale passed=true report + mock child exit code 23 ----
    $caseDir = Join-Path $caseRoot 'stale-out-exit23'
    New-Item -ItemType Directory -Force -Path $caseDir | Out-Null
    $out = Join-Path $caseDir 'latest.json'
    $argsLog = Join-Path $caseDir 'args.txt'
    [IO.File]::WriteAllText($out, $staleContent, (New-Object System.Text.UTF8Encoding($false)))
    $r = Invoke-VerifyCase -Out $out -MockExit 23 -ArgsLog $argsLog
    Add-Result ($r.ExitCode -eq 1) 'stale-out-plus-exit23-fails' ("exit=$($r.ExitCode)")
    Add-Result ($r.Output -match 'VERIFY FAILED') 'stale-out-plus-exit23-prints-verify-failed' 'stdout contains VERIFY FAILED'
    Add-Result (($r.Output -match 'non-zero code 23') -and ($r.Output -match 'was not written')) 'stale-out-plus-exit23-reports-both-problems' 'mentions exit 23 and missing fresh report'
    Add-Result (-not (Test-Path -LiteralPath $out)) 'stale-out-plus-exit23-removes-stale-out' 'old passed=true file no longer exists'

    # ---- 5. passed type/value must be strictly boolean true ----
    $strictCases = @(
        @{ Name = 'string-true'; Template = $stringTrueTemplate; Pattern = 'must be a JSON boolean'; Label = 'passed="true" (string) rejected' },
        @{ Name = 'numeric-one'; Template = $oneTemplate; Pattern = 'must be a JSON boolean'; Label = 'passed=1 (number) rejected' },
        @{ Name = 'null'; Template = $nullTemplate; Pattern = 'must be a JSON boolean'; Label = 'passed=null rejected' },
        @{ Name = 'missing'; Template = $missingTemplate; Pattern = 'lowercase "passed"'; Label = 'missing passed rejected' },
        @{ Name = 'capital-passed'; Template = $capitalTemplate; Pattern = 'lowercase "passed"'; Label = 'Passed casing not accepted' },
        @{ Name = 'false'; Template = $falseTemplate; Pattern = 'is false'; Label = 'passed=false rejected' },
        @{ Name = 'invalid-json'; Template = $invalidTemplate; Pattern = 'not valid JSON'; Label = 'invalid JSON rejected' }
    )
    foreach ($sc in $strictCases) {
        $caseDir = Join-Path $caseRoot ('strict-' + $sc.Name)
        New-Item -ItemType Directory -Force -Path $caseDir | Out-Null
        $out = Join-Path $caseDir 'latest.json'
        $r = Invoke-VerifyCase -Out $out -MockExit 0 -Template $sc.Template
        Add-Result (($r.ExitCode -eq 1) -and ($r.Output -match 'VERIFY FAILED') -and ($r.Output -match $sc.Pattern)) ("strict-passed-$($sc.Name)") $sc.Label
    }

    # ---- 6. A failed fresh report replaces a stale passed=true -Out ----
    $caseDir = Join-Path $caseRoot 'failed-report-copy'
    New-Item -ItemType Directory -Force -Path $caseDir | Out-Null
    $out = Join-Path $caseDir 'latest.json'
    [IO.File]::WriteAllText($out, $staleContent, (New-Object System.Text.UTF8Encoding($false)))
    $r = Invoke-VerifyCase -Out $out -MockExit 0 -Template $falseTemplate
    $outText = ''
    if (Test-Path -LiteralPath $out) { $outText = [IO.File]::ReadAllText($out) }
    Add-Result (($r.ExitCode -eq 1) -and ($r.Output -match 'is false')) 'failed-fresh-report-is-rejected' ("exit=$($r.ExitCode)")
    Add-Result (($outText -match '"passed":false') -and ($outText -notmatch '"passed":true')) 'failed-report-replaces-stale-out' 'out now holds this run report (passed=false)'

    # ---- 7. Every run uses a new report path, never the previous run's file ----
    $caseDir = Join-Path $caseRoot 'unique-per-run'
    New-Item -ItemType Directory -Force -Path $caseDir | Out-Null
    $out = Join-Path $caseDir 'latest.json'
    $log1 = Join-Path $caseDir 'args1.txt'
    $log2 = Join-Path $caseDir 'args2.txt'
    $r1 = Invoke-VerifyCase -Out $out -MockExit 0 -Template $validTemplate -ArgsLog $log1
    $r2 = Invoke-VerifyCase -Out $out -MockExit 0 -Template $validTemplate -ArgsLog $log2
    $a1 = Get-MockArgs -Path $log1
    $a2 = Get-MockArgs -Path $log2
    Add-Result (($r1.ExitCode -eq 0) -and ($r2.ExitCode -eq 0)) 'two-consecutive-runs-succeed' ("exit=$($r1.ExitCode),$($r2.ExitCode)")
    Add-Result ([bool]$a1['OUT'] -and [bool]$a2['OUT'] -and ($a1['OUT'] -ne $a2['OUT'])) 'consecutive-runs-use-different-report-paths' ("$($a1['OUT']) vs $($a2['OUT'])")
    Add-Result (($a1['OUT_EXISTED'] -eq '0') -and ($a2['OUT_EXISTED'] -eq '0')) 'neither-run-reuses-existing-report' ("OUT_EXISTED=$($a1['OUT_EXISTED']),$($a2['OUT_EXISTED'])")

    # ---- 8. Explicit positive contract: non-empty JSON object, unique top-level keys, passed=true ----
    $minimalTrueTemplate = New-Fixture 'minimal-true.json' '{"passed":true}'
    $minimalFalseTemplate = New-Fixture 'minimal-false.json' '{"passed":false}'
    $rootNullTemplate = New-Fixture 'root-null.json' 'null'
    $whitespaceTemplate = New-Fixture 'whitespace.json' '   '
    $rootArrayTemplate = New-Fixture 'root-array.json' '[{"passed":true}]'
    $rootScalarTemplate = New-Fixture 'root-scalar.json' 'true'
    $emptyTemplate = New-Fixture 'empty-report.json' ''
    $duplicatePassedTemplate = New-Fixture 'duplicate-passed.json' '{"passed":false,"passed":true}'
    $duplicatePassedReversedTemplate = New-Fixture 'duplicate-passed-reversed.json' '{"passed":true,"passed":false}'
    $duplicateOtherTemplate = New-Fixture 'duplicate-other.json' '{"tool":"first","passed":true,"tool":"second"}'
    $duplicateEscapedTemplate = New-Fixture 'duplicate-passed-escaped.json' '{"passed":true,"\u0070assed":false}'
    $nestedPassedTemplate = New-Fixture 'nested-passed.json' '{"passed":true,"checks":[{"name":"a","passed":true},{"name":"b","passed":true}],"details":{"passed":true}}'

    # 8a. Minimal positive control: {"passed":true} is a valid report.
    $caseDir = Join-Path $caseRoot 'minimal-true'
    New-Item -ItemType Directory -Force -Path $caseDir | Out-Null
    $out = Join-Path $caseDir 'latest.json'
    $r = Invoke-VerifyCase -Out $out -MockExit 0 -Template $minimalTrueTemplate
    Add-Result (($r.ExitCode -eq 0) -and ($r.Output -match 'VERIFY OK') -and ($r.Output -notmatch 'VERIFY FAILED')) 'minimal-true-report-accepted' ("exit=$($r.ExitCode)")

    # 8b. Minimal negative control: {"passed":false} is rejected.
    $caseDir = Join-Path $caseRoot 'minimal-false'
    New-Item -ItemType Directory -Force -Path $caseDir | Out-Null
    $out = Join-Path $caseDir 'latest.json'
    $r = Invoke-VerifyCase -Out $out -MockExit 0 -Template $minimalFalseTemplate
    Add-Result (($r.ExitCode -eq 1) -and ($r.Output -match 'VERIFY FAILED') -and ($r.Output -match 'is false') -and ($r.Output -notmatch 'VERIFY OK')) 'minimal-false-report-rejected' ("exit=$($r.ExitCode)")

    # 8c. Root null, whitespace, arrays, scalars and zero-byte reports fail even when the mock exits 0.
    $rootCases = @(
        @{ Name = 'root-null'; Template = $rootNullTemplate; Pattern = 'root must be a JSON object'; Label = 'JSON null root rejected' },
        @{ Name = 'whitespace-only'; Template = $whitespaceTemplate; Pattern = 'only whitespace'; Label = 'whitespace-only report rejected' },
        @{ Name = 'root-array'; Template = $rootArrayTemplate; Pattern = 'root must be a JSON object'; Label = 'array root rejected' },
        @{ Name = 'root-scalar'; Template = $rootScalarTemplate; Pattern = 'root must be a JSON object'; Label = 'scalar root rejected' },
        @{ Name = 'empty-report'; Template = $emptyTemplate; Pattern = 'is empty'; Label = 'zero-byte report rejected' }
    )
    foreach ($rc in $rootCases) {
        $caseDir = Join-Path $caseRoot ('root-' + $rc.Name)
        New-Item -ItemType Directory -Force -Path $caseDir | Out-Null
        $out = Join-Path $caseDir 'latest.json'
        $r = Invoke-VerifyCase -Out $out -MockExit 0 -Template $rc.Template
        Add-Result (($r.ExitCode -eq 1) -and ($r.Output -match 'VERIFY FAILED') -and ($r.Output -match $rc.Pattern) -and ($r.Output -notmatch 'VERIFY OK')) ("root-contract-$($rc.Name)") $rc.Label
    }

    # 8d. Duplicate top-level keys fail even though Windows PowerShell 5.1 ConvertFrom-Json keeps the last value.
    $duplicateCases = @(
        @{ Name = 'passed-last-true'; Template = $duplicatePassedTemplate; Pattern = 'duplicate top-level key\(s\): passed'; Label = '{"passed":false,"passed":true} rejected' },
        @{ Name = 'passed-last-false'; Template = $duplicatePassedReversedTemplate; Pattern = 'duplicate top-level key\(s\): passed'; Label = '{"passed":true,"passed":false} rejected' },
        @{ Name = 'other-key'; Template = $duplicateOtherTemplate; Pattern = 'duplicate top-level key\(s\): tool'; Label = 'duplicate non-passed top-level key rejected' },
        @{ Name = 'escaped-passed'; Template = $duplicateEscapedTemplate; Pattern = 'duplicate top-level key\(s\): passed'; Label = 'duplicate passed written with a JSON unicode escape rejected' }
    )
    foreach ($dc in $duplicateCases) {
        $caseDir = Join-Path $caseRoot ('duplicate-' + $dc.Name)
        New-Item -ItemType Directory -Force -Path $caseDir | Out-Null
        $out = Join-Path $caseDir 'latest.json'
        $r = Invoke-VerifyCase -Out $out -MockExit 0 -Template $dc.Template
        Add-Result (($r.ExitCode -eq 1) -and ($r.Output -match 'VERIFY FAILED') -and ($r.Output -match $dc.Pattern) -and ($r.Output -notmatch 'VERIFY OK')) ("duplicate-key-$($dc.Name)") $dc.Label
    }

    # 8e. Nested passed fields are legal and must not be mistaken for duplicate top-level keys.
    $caseDir = Join-Path $caseRoot 'nested-passed-allowed'
    New-Item -ItemType Directory -Force -Path $caseDir | Out-Null
    $out = Join-Path $caseDir 'latest.json'
    $r = Invoke-VerifyCase -Out $out -MockExit 0 -Template $nestedPassedTemplate
    Add-Result (($r.ExitCode -eq 0) -and ($r.Output -match 'VERIFY OK') -and ($r.Output -notmatch 'VERIFY FAILED')) 'nested-passed-fields-are-not-duplicates' ("exit=$($r.ExitCode)")
}
catch {
    Add-Result $false 'verify-tests-harness' ("unexpected error: " + $_.Exception.Message)
    Write-Host $_.ScriptStackTrace
}
finally {
    foreach ($name in @('DM_MOCK_EXIT', 'DM_MOCK_TEMPLATE', 'DM_MOCK_ARGS')) {
        Remove-Item ("Env:\" + $name) -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $tempRoot) { Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue }
}

Write-Host ''
if ($script:failedCount -eq 0) {
    Write-Host ("ALL PASS ({0} checks)" -f $script:checkCount)
    exit 0
}
Write-Host ("{0} FAILED / {1} checks" -f $script:failedCount, $script:checkCount)
foreach ($failure in $script:failures) { Write-Host ("  - " + $failure) }
exit 1
