<#
Upgrade rehearsal for Guard on Windows: the genuine 0.7.3 setup (or an older one,
named by -OldSha256), then the candidate, exactly as the 0.7.3 updater starts it
(/S /UPDATE).
A disposable Windows machine only, as an administrator:

  pwsh -File rehearse-upgrade.ps1 -Old OLD.exe -New NEW.exe -NewVersion X.Y.Z `
       -NewSha256 HASH -Firefox SIGNED.xpi -Out out -Disposable

It downloads nothing and changes only this machine. Every wait has an end, every
check prints one line, and the first failure ends it. Exit 0: all checks passed.
#>
param(
  [Parameter(Mandatory)][string]$Old,
  [Parameter(Mandatory)][string]$New,
  [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$NewSha256,
  [Parameter(Mandatory)][string]$Firefox,
  [Parameter(Mandatory)][string]$Out,
  [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$NewVersion,
  [string]$OldSha256 = 'ea55626148c763cf509a841050e47cad9ffd978ddc637949723cc2292d7f1262',
  [switch]$Disposable
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Check([string]$Name, [bool]$Ok, [string]$Seen = '') {
  Write-Host ("CHECK {0} {1} {2}" -f $Name, $(if ($Ok) { 'ok' } else { 'MISS' }), $Seen)
  if (-not $Ok) { throw "check failed: $Name $Seen" }
}
Check 'marked-disposable' $Disposable.IsPresent
Check 'windows' $IsWindows

$service = 'RaiseSteadyGuard'
$folder = Join-Path $env:ProgramFiles 'RaiseSteadyGuard'
$program = Join-Path $folder 'raisesteady-guard-agent.exe'
$xpi = Join-Path $folder 'raisesteady-guard.xpi'
$remover = Join-Path $folder 'uninstall.exe'
$entry = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\RaiseSteadyGuard'
$url = 'http://127.0.0.1:47615/v1'
$extension = 'kjfgpfhdfdilbkibcegclnbnlfkokcke'
$chrome = 'HKLM:\SOFTWARE\Policies\Google\Chrome'
$tokenKey = "$chrome\3rdparty\extensions\$extension\policy"
$pin = '2468'

function Hash([string]$Path) { (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant() }

# The version inside a signed add-on file.
function AddOnVersion([string]$File) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [IO.Compression.ZipFile]::OpenRead($File)
  try { ([IO.StreamReader]::new($zip.GetEntry('manifest.json').Open()).ReadToEnd() | ConvertFrom-Json).version }
  finally { $zip.Dispose() }
}

# Ends with the program's own exit code, or stops it after the limit.
function Run([string]$Name, [string]$File, [string]$Arguments, [int]$Want, [int]$Seconds = 180) {
  $p = Start-Process -FilePath $File -ArgumentList $Arguments -PassThru
  $null = $p.Handle # without it ExitCode stays empty
  if (-not $p.WaitForExit($Seconds * 1000)) { $p.Kill($true); throw "$Name did not end in $Seconds seconds" }
  Check "$Name-exit" ($p.ExitCode -eq $Want) "$($p.ExitCode), want $Want"
}

function Token { (Get-ItemProperty -LiteralPath $tokenKey).agentToken }
function State {
  $last = ''
  for ($n = 0; $n -lt 60; $n++) {
    try {
      $s = Invoke-RestMethod "$url/state" -Headers @{ 'X-KG-Token' = (Token) } -TimeoutSec 3
      if ($s.band) { return $s }
    } catch { $last = $_.Exception.Message }
    Start-Sleep 1
  }
  throw "the service does not answer: $last"
}
function TryPin([string]$Value) {
  try {
    $r = Invoke-RestMethod "$url/pin" -Headers @{ 'X-KG-Token' = (Token) } -Method Post -ContentType 'application/json' -Body (@{ pin = $Value } | ConvertTo-Json) -TimeoutSec 10
    return [bool]$r.ok
  } catch { return $false }
}

# The parent page, asked by a program on this screen, as a browser does it.
function ParentPage([string]$Stage) {
  $page = $url -replace '/v1$', ''
  $jar = Join-Path ([IO.Path]::GetTempPath()) "kg-$Stage.txt"
  $code = curl.exe -s -m 20 -o NUL -w '%{http_code}' -c $jar -H "Origin: $page" -d "lang=en&pin=$pin" "$page/parent/login"
  $html = curl.exe -s -m 20 -b $jar "$page/parent?lang=en" | Out-String
  Remove-Item -LiteralPath $jar -ErrorAction SilentlyContinue
  Check "$Stage-parent-page-opens" ($code -eq '303' -and $html -match 'action="/parent/logout"') $code
}

# Everything below the policy roots that is not Guard's: name, type and data.
# Other people's settings must be the same before Guard, with it and after it.
$roots = 'HKLM:\SOFTWARE\Policies\Google\Chrome', 'HKLM:\SOFTWARE\Policies\Microsoft\Edge', 'HKLM:\SOFTWARE\Policies\Mozilla\Firefox'
function Values {
  $rows = foreach ($root in $roots) {
    if (-not (Test-Path -LiteralPath $root)) { continue }
    foreach ($key in @(Get-Item -LiteralPath $root) + @(Get-ChildItem -LiteralPath $root -Recurse)) {
      foreach ($name in $key.GetValueNames()) {
        '{0}|{1}|{2}|{3}' -f $key.Name, $name, $key.GetValueKind($name), (ConvertTo-Json -Compress -InputObject $key.GetValue($name, $null, 'DoNotExpandEnvironmentNames'))
      }
    }
  }
  @($rows | Sort-Object)
}
function Others([string]$Stage) {
  $now = Values
  $gone = @($script:others | Where-Object { $_ -notin $now })
  Check "$Stage-other-settings-kept" ($gone.Count -eq 0) "$($gone.Count) of $($script:others.Count) missing"
}
function Protected([string]$Stage, [string]$Token, [int]$Used) {
  $s = State
  Check "$Stage-service-runs" ((Get-Service $service).Status -eq 'Running')
  Check "$Stage-age" ($s.band -eq '9-12') $s.band
  Check "$Stage-limit" ($s.limits.browseMin -eq 120) $s.limits.browseMin
  Check "$Stage-time-used" ($s.used.browseSec -eq $Used) $s.used.browseSec
  Check "$Stage-same-browser-identity" ((Token) -ceq $Token)
  $id = (Get-CimInstance Win32_Service -Filter "Name='$service'").ProcessId
  Check "$Stage-runs-the-installed-program" ((Get-Process -Id $id).Path -eq $program)
}

# --- before anything is changed
$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
Check 'administrator' $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Check 'guard-not-installed' (-not ((Get-Service $service -ErrorAction SilentlyContinue) -or (Test-Path $folder) -or (Test-Path $entry) -or (Test-Path $tokenKey)))
$Old = (Resolve-Path -LiteralPath $Old).Path
$New = (Resolve-Path -LiteralPath $New).Path
$Firefox = (Resolve-Path -LiteralPath $Firefox).Path
Check 'old-setup-is-the-published-one' ((Hash $Old) -eq $OldSha256.ToLowerInvariant()) (Hash $Old)
Check 'new-setup-is-the-expected-one' ((Hash $New) -eq $NewSha256.ToLowerInvariant()) (Hash $New)
# The time used starts again at midnight. A run takes a few minutes.
Check 'not-just-before-midnight' ((Get-Date).TimeOfDay -lt [TimeSpan]'23:40') (Get-Date -Format HH:mm)
$null = New-Item -ItemType Directory -Force $Out
$os = Get-CimInstance Win32_OperatingSystem
Write-Host "ENV $($os.Caption) $($os.Version) $env:PROCESSOR_ARCHITECTURE signature=$((Get-AuthenticodeSignature -LiteralPath $New).Status)"
$passed = $false
Start-Transcript -Path (Join-Path $Out 'rehearsal.log') | Out-Null
try {
  # Somebody else's settings, made up, beside the ones Guard will write.
  $null = New-Item -Force -Path $chrome
  $null = New-ItemProperty -Force -Path $chrome -Name HomepageLocation -PropertyType String -Value 'https://example.org/'
  $null = New-Item -Force -Path "$chrome\URLBlocklist"
  $null = New-ItemProperty -Force -Path "$chrome\URLBlocklist" -Name '1' -PropertyType String -Value 'blocked.example'
  $null = New-Item -Force -Path 'HKLM:\SOFTWARE\Policies\Mozilla\Firefox'
  $null = New-ItemProperty -Force -Path 'HKLM:\SOFTWARE\Policies\Mozilla\Firefox' -Name DisablePocket -PropertyType DWord -Value 1
  $script:others = Values
  $others | Set-Content (Join-Path $Out 'settings-before.txt')

  # An update must never become a first installation.
  Run 'update-without-guard' $New '/S /UPDATE' 2
  Check 'update-without-guard-installs-nothing' (-not ((Get-Service $service -ErrorAction SilentlyContinue) -or (Test-Path $program)))

  # --- the published 0.7.3
  Run 'install-old' $Old "/S /ACCOUNTS=all /BAND=9-12 /PIN=$pin" 0
  $null = State
  $token = Token
  $body = '{"browser":"edge","browseSec":7}'
  $null = Invoke-RestMethod "$url/usage" -Headers @{ 'X-KG-Token' = $token } -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 10
  Protected 'old' $token 7
  ParentPage 'old'
  Others 'old'
  $oldProgram = Hash $program
  $oldAddOn = Hash $xpi
  Write-Host "PROGRAM $((Get-ItemProperty $entry).DisplayVersion) $oldProgram"

  # --- the candidate, as the 0.7.3 updater starts it
  Run 'update' $New '/S /UPDATE' 0
  Protected 'updated' $token 7
  Others 'updated'
  $newProgram = Hash $program
  Write-Host "PROGRAM $NewVersion $newProgram"
  Check 'updated-program-changed' ($newProgram -ne $oldProgram)
  $said = (& $program version | Out-String).Trim()
  Check 'updated-version' ($said -match ('(^|\s)v?' + [regex]::Escape($NewVersion) + '($|[+\s])')) $said
  Check 'updated-version-in-apps' ((Get-ItemProperty $entry).DisplayVersion -eq $NewVersion) (Get-ItemProperty $entry).DisplayVersion
  if ((AddOnVersion $Firefox) -eq $NewVersion) { Check 'updated-firefox-file' ((Hash $xpi) -eq (Hash $Firefox)) (Hash $xpi) }
  else {
    # A setup built before Mozilla has signed the new add-on carries none. A release may not be that early.
    Check 'updated-firefox-file-is-signed' (-not $env:RELEASE) "signed/ has no $NewVersion"
    Write-Host "NOTE the new add-on file is NOT checked: signed/ has no $NewVersion"
    Check 'updated-old-firefox-file-stays' ((Hash $xpi) -eq $oldAddOn) (Hash $xpi)
  }
  $left = @(Get-ChildItem -LiteralPath $folder -Name | Where-Object { $_ -match '\.new\.' })
  Check 'updated-no-half-files' ($left.Count -eq 0) ($left -join ' ')
  Check 'updated-wrong-pin-refused' (-not (TryPin '9753'))
  Check 'updated-pin-works' (TryPin $pin)
  ParentPage 'updated'

  # --- the same update again, then a restart of the service
  Run 'update-again' $New '/S /UPDATE' 0
  Protected 'again' $token 7
  Check 'again-same-program' ((Hash $program) -eq $newProgram)
  Restart-Service $service
  Protected 'restarted' $token 7
  ParentPage 'restarted'
  Others 'restarted'

  # --- removal. _?= keeps the remover in place, so its exit code is the real one.
  Run 'remove-wrong-pin' $remover "/S /PIN=9753 _?=$folder" 3
  Protected 'after-refused-removal' $token 7
  Run 'remove' $remover "/S /PIN=$pin _?=$folder" 0
  Check 'removed-service' (-not (Get-Service $service -ErrorAction SilentlyContinue))
  Check 'removed-program' (-not (Test-Path $program))
  Check 'removed-entry' (-not (Test-Path $entry))
  Values | Set-Content (Join-Path $Out 'settings-after.txt')
  $diff = @(Compare-Object @($others) @(Values))
  Check 'removed-settings-exactly-as-before' ($diff.Count -eq 0) (($diff | ForEach-Object { "$($_.SideIndicator) $($_.InputObject)" }) -join '; ')
  $passed = $true
  Write-Host "PASSED Windows upgrade to $NewVersion"
} finally {
  Stop-Transcript | Out-Null
  Write-Host "DONE passed=$passed log=$(Join-Path $Out 'rehearsal.log')"
}
