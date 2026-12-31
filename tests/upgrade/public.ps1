<#
After a release: the published -From on a clean Windows computer, set up and used.
Its own updater then has to find -To at the public address, check the signature and
install it. Nothing here helps it, so this shows what a family's computer does.
A disposable Windows machine only, as an administrator:

  pwsh -File public.ps1 -From 0.7.3 -To 0.9.0 -Disposable

Every wait has an end, every check prints one line, and the first failure ends it.
Exit 0: all checks passed.
#>
param(
  [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$From,
  [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$To,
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
$record = Join-Path $env:ProgramData 'RaiseSteadyGuard\update.json'
$entry = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\RaiseSteadyGuard'
$tokenKey = 'HKLM:\SOFTWARE\Policies\Google\Chrome\3rdparty\extensions\kjfgpfhdfdilbkibcegclnbnlfkokcke\policy'
$url = 'http://127.0.0.1:47615'
$pin = '2468'
$work = (New-Item -ItemType Directory -Force (Join-Path ([IO.Path]::GetTempPath()) "kg-public-$PID")).FullName

# The published setup of a version, checked against the list of its release.
function Published([string]$Version) {
  $release = "https://github.com/tengotengo23/raisesteady-guard/releases/download/v$Version"
  $file = Join-Path $work "setup-$Version.exe"
  Invoke-WebRequest "$release/RaiseSteadyGuardSetup.exe" -OutFile $file -MaximumRetryCount 5 -RetryIntervalSec 5
  $list = Join-Path $work "sums-$Version.txt"
  Invoke-WebRequest "$release/SHA256SUMS.txt" -OutFile $list -MaximumRetryCount 5 -RetryIntervalSec 5
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant()
  Check "gets-$Version" ((Get-Content $list) -contains "$hash  RaiseSteadyGuardSetup.exe") $hash
  $file
}
function Token { (Get-ItemProperty -LiteralPath $tokenKey).agentToken }
function State {
  $last = ''
  for ($n = 0; $n -lt 60; $n++) {
    try {
      $s = Invoke-RestMethod "$url/v1/state" -Headers @{ 'X-KG-Token' = (Token) } -TimeoutSec 3
      if ($s.band) { return $s }
    } catch { $last = $_.Exception.Message }
    Start-Sleep 1
  }
  throw "the service does not answer: $last"
}
function Protected([string]$Stage) {
  $s = State
  Check "$Stage-service-runs" ((Get-Service $service).Status -eq 'Running')
  Check "$Stage-starts-with-windows" ((Get-Service $service).StartType -eq 'Automatic')
  Check "$Stage-age" ($s.band -eq '9-12') $s.band
  Check "$Stage-limit" ($s.limits.browseMin -eq 120) $s.limits.browseMin
  Check "$Stage-time-used" ($s.used.browseSec -eq 7) $s.used.browseSec
  Check "$Stage-same-browser-identity" ((Token) -ceq $script:identity)
  # The parent page, asked by a program on this screen, as a browser does it.
  $jar = Join-Path $work "$Stage.txt"
  $code = curl.exe -s -m 20 -o NUL -w '%{http_code}' -c $jar -H "Origin: $url" -d "lang=en&pin=$pin" "$url/parent/login"
  $html = curl.exe -s -m 20 -b $jar "$url/parent?lang=en" | Out-String
  Check "$Stage-pin-opens-the-page" ($code -eq '303' -and $html -match 'action="/parent/logout"') $code
}
function Is([string]$Version) {
  $said = (& $program version | Out-String).Trim()
  Check "is-$Version" ($said -match ('(^|\s)v?' + [regex]::Escape($Version) + '($|[+\s])')) $said
  $listed = (Get-ItemProperty $entry).DisplayVersion
  Check "is-$Version-in-apps" ($listed -eq $Version) $listed
  Write-Host "PROGRAM $Version $((Get-FileHash -Algorithm SHA256 -LiteralPath $program).Hash.ToLowerInvariant())"
}

$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
Check 'administrator' $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Check 'guard-not-installed' (-not ((Get-Service $service -ErrorAction SilentlyContinue) -or (Test-Path $folder) -or (Test-Path $entry) -or (Test-Path $tokenKey)))
# The time used starts again at midnight.
Check 'not-just-before-midnight' ((Get-Date).TimeOfDay -lt [TimeSpan]'23:20') (Get-Date -Format HH:mm)
$os = Get-CimInstance Win32_OperatingSystem
Write-Host "ENV $($os.Caption) $($os.Version) $env:PROCESSOR_ARCHITECTURE $From to $To"

$passed = $false
try {
  $setup = Published $From
  $null = Published $To
  $p = Start-Process -FilePath $setup -ArgumentList "/S /ACCOUNTS=all /BAND=9-12 /PIN=$pin" -PassThru
  $null = $p.Handle # without it ExitCode stays empty
  if (-not $p.WaitForExit(180000)) { $p.Kill($true); throw 'the setup did not end' }
  Check "installs-$From" ($p.ExitCode -eq 0) $p.ExitCode
  $null = State
  $script:identity = Token
  $null = Invoke-RestMethod "$url/v1/usage" -Headers @{ 'X-KG-Token' = $identity } -Method Post -ContentType 'application/json' -Body '{"browser":"edge","browseSec":7}' -TimeoutSec 10
  Is $From
  Protected 'before'

  # --- hands off. The first look at the public address comes two minutes after a start.
  # The setup of the new version changes the version in the list of apps; until then
  # nothing here runs Guard's program or opens its files.
  $clock = [Diagnostics.Stopwatch]::StartNew()
  while ((Get-ItemProperty $entry).DisplayVersion -eq $From -and $clock.Elapsed.TotalMinutes -lt 20) { Start-Sleep 5 }
  Write-Host "NOTE version in apps $((Get-ItemProperty $entry).DisplayVersion) after $([int]$clock.Elapsed.TotalSeconds) seconds"
  Check 'updates-itself' ((Get-ItemProperty $entry).DisplayVersion -eq $To)
  Protected 'updated'
  Is $To
  # Since 0.9.0 a new version notes its arrival after its first two minutes, not at once: until
  # then the setup can still bring the old one back.
  for ($n = 0; $n -lt 240; $n++) {
    $r = Get-Content -Raw -LiteralPath $record | ConvertFrom-Json -AsHashtable
    if ($r['lastUpdate'] -gt [datetime]'2026-01-01' -and -not $r['pending']) { break }
    Start-Sleep 1
  }
  Check 'updated-without-a-failed-try' ($r['lastUpdate'] -gt [datetime]'2026-01-01' -and -not $r['pending'] -and -not $r['failures']) ($r | ConvertTo-Json -Compress)
  $left = @(Get-ChildItem -LiteralPath $folder -Name | Where-Object { $_ -match '\.new\.' })
  Check 'updated-no-half-files' ($left.Count -eq 0) ($left -join ' ')

  Restart-Service $service
  Protected 'restarted'
  Is $To
  $passed = $true
} finally {
  if (-not $passed) {
    if (Test-Path $record) { Get-Content -Raw -LiteralPath $record | Write-Host }
    Get-ChildItem (Split-Path $record) -Filter *.log -ErrorAction SilentlyContinue | ForEach-Object { Get-Content -LiteralPath $_.FullName -Tail 40 | Write-Host }
  }
  Write-Host "DONE $From to $To passed=$passed"
}
