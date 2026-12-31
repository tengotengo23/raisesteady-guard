<#
On a disposable Windows machine, as an administrator:
a parent can sign in on the parent page of the installed Guard, with the real
browsers too, and can use the computer alone or together with the child. Nobody
else gets in that way: not from the background, not over a second session, not
at a locked screen.

  pwsh -File sign-in.ps1 -Setup RaiseSteadyGuardSetup.exe -Disposable

Every check prints one line. The exit code is 1 if one of them missed or if the
script ended early. NOTE lines name what this machine could not show. No real
antivirus program takes part: a task of Windows' own service account stands in
for a program that passes the browser's connection on in its own name.
#>
param([Parameter(Mandatory)][string]$Setup, [switch]$Disposable)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$PSNativeCommandUseErrorActionPreference = $false
if (-not $Disposable -or -not $IsWindows) { throw 'a disposable Windows machine only' }

$service = 'RaiseSteadyGuard'
$url = 'http://127.0.0.1:47615'
$pin = '2468'
$work = 'C:\kgtest'
$tokenKey = 'HKLM:\SOFTWARE\Policies\Google\Chrome\3rdparty\extensions\kjfgpfhdfdilbkibcegclnbnlfkokcke\policy'
$log = Join-Path $env:ProgramData 'RaiseSteadyGuard\agent.log'
$pwsh = (Get-Process -Id $PID).Path
$missed = 0
function Check([string]$Name, [bool]$Ok, $Seen = '') {
  if (-not $Ok) { $script:missed++ }
  Write-Host ("CHECK {0} {1} {2}" -f $Name, $(if ($Ok) { 'ok' } else { 'MISS' }), $Seen)
}
function Note([string]$Text) { Write-Host "NOTE $Text" }

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Kg {
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint size, time; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Input i);
  [DllImport("kernel32.dll")] static extern uint GetTickCount();
  [DllImport("user32.dll")] static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool LockWorkStation();
  [DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId();
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint f, bool i, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr d);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformationW(IntPtr h, int what, StringBuilder s, int n, out int need);
  public static uint IdleMs() { Input i = new Input(); i.size = 8; return GetLastInputInfo(ref i) ? unchecked(GetTickCount() - i.time) : uint.MaxValue; }
  public static void Nudge() { mouse_event(1, 7, 0, 0, UIntPtr.Zero); mouse_event(1, -7, 0, 0, UIntPtr.Zero); }
  public static string Desktop() {
    IntPtr d = OpenInputDesktop(0, false, 1);
    if (d == IntPtr.Zero) return "closed (" + Marshal.GetLastWin32Error() + ")";
    StringBuilder s = new StringBuilder(100); int n;
    GetUserObjectInformationW(d, 2, s, 200, out n);
    CloseDesktop(d);
    return s.ToString();
  }
}
'@

# What a parent does on the page, for whoever runs it: the PIN, then maybe the
# choice who uses the computer. It writes down the answers, never the cookie.
$page = @"
param([string]`$Stage, [string]`$Mode = '')
`$jar = '$work\jar-' + `$Stage + '.txt'; `$body = '$work\body-' + `$Stage + '.txt'
`$said = [ordered]@{ session = (Get-Process -Id `$PID).SessionId; login = ''; text = ''; open = `$false; mode = '' }
`$said.login = curl.exe -s -m 20 -o `$body -w '%{http_code}' -c `$jar -H 'Origin: $url' -d 'lang=en&pin=$pin' $url/parent/login
if (`$said.login -ne '303') { `$said.text = "`$(Get-Content -LiteralPath `$body -Raw -ErrorAction SilentlyContinue)".Trim() }
`$html = curl.exe -s -m 20 -b `$jar '$url/parent?lang=en' | Out-String
`$said.open = `$html -match 'action="/parent/logout"'
if (`$Mode -and `$said.open) {
  `$csrf = [regex]::Match(`$html, 'name="csrf" value="([^"]+)"').Groups[1].Value
  `$said.mode = curl.exe -s -m 20 -o NUL -w '%{redirect_url}' -b `$jar -c `$jar -H 'Origin: $url' --data-urlencode "csrf=`$csrf" -d "lang=en&a=0&idle=1&mode=`$Mode" $url/parent/access
}
`$said | ConvertTo-Json -Compress | Set-Content -LiteralPath ('$work\new-' + `$Stage + '.json')
Move-Item -Force ('$work\new-' + `$Stage + '.json') ('$work\said-' + `$Stage + '.json')
"@
function Said([string]$Stage) { Get-Content -LiteralPath "$work\said-$Stage.json" -Raw | ConvertFrom-Json }
function Page([string]$Stage, [string]$Mode = '') {
  $a = @('-NoProfile', '-File', "$work\page.ps1", $Stage); if ($Mode) { $a += $Mode }
  & $pwsh @a
  Said $Stage
}
# The same page, asked by another account through the task scheduler.
function PageAs([string]$Stage, [hashtable]$Who, [string]$Mode = '') {
  $a = New-ScheduledTaskAction -Execute $pwsh -Argument "-NoProfile -File $work\page.ps1 $Stage $Mode"
  $null = Register-ScheduledTask -Force -TaskName "kg-$Stage" -Action $a @Who
  Start-ScheduledTask "kg-$Stage"
  for ($n = 0; $n -lt 60 -and -not (Test-Path "$work\said-$Stage.json"); $n++) { Start-Sleep 1 }
  if (-not (Test-Path "$work\said-$Stage.json")) {
    $i = Get-ScheduledTaskInfo "kg-$Stage"
    return [pscustomobject]@{ session = -1; login = "the task did not answer ($($i.LastTaskResult))"; text = ''; open = $false; mode = '' }
  }
  Said $Stage
}
$system = @{ Principal = (New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest) }
function AsSystem([string]$Command) {
  $a = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c $Command > $work\system.txt 2>&1"
  $null = Register-ScheduledTask -Force -TaskName 'kg-system' -Action $a @system
  Start-ScheduledTask 'kg-system'
  Start-Sleep 2
  for ($n = 0; $n -lt 20 -and (Get-ScheduledTask 'kg-system').State -eq 'Running'; $n++) { Start-Sleep 1 }
  Get-Content "$work\system.txt" -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  system: $_" }
}

function State { Invoke-RestMethod "$url/v1/state" -Headers @{ 'X-KG-Token' = (Get-ItemProperty -LiteralPath $tokenKey).agentToken } -TimeoutSec 10 }
function Mode {
  $s = State
  if ($s.PSObject.Properties['access'] -and $s.access) { return $s.access.mode }
  'not reported'
}
# Every browser asks for itself: what eight of them hear when they ask at once.
function Modes {
  $http = [Net.Http.HttpClient]::new()
  try {
    $http.DefaultRequestHeaders.Add('X-KG-Token', (Get-ItemProperty -LiteralPath $tokenKey).agentToken)
    $asked = 1..8 | ForEach-Object { $http.GetStringAsync("$url/v1/state") }
    foreach ($a in $asked) { ($a.GetAwaiter().GetResult() | ConvertFrom-Json).access.mode }
  } finally { $http.Dispose() }
}
function Answers {
  for ($n = 0; $n -lt 60; $n++) { try { if ((State).band) { return } } catch { }; Start-Sleep 1 }
  throw 'the service does not answer'
}
function WaitMode([string]$Want, [int]$Seconds) {
  $t = [Diagnostics.Stopwatch]::StartNew()
  do { $m = Mode; if ($m -eq $Want) { return [math]::Round($t.Elapsed.TotalSeconds, 1) }; Start-Sleep -Milliseconds 500 } while ($t.Elapsed.TotalSeconds -lt $Seconds)
  -1
}
function Show($s) { "session=$($s.session) login=$($s.login) open=$($s.open) $($s.mode -replace '^.*\?', '') $($s.text)".Trim() }
$denied = 'Guard could not check which account on this computer your browser uses'

$null = New-Item -ItemType Directory -Force $work
Set-Content -LiteralPath "$work\page.ps1" $page
$viewer = $null
$done = $false
try {
  # Together is not offered at bedtime, so it is early afternoon here.
  $off = 13 - [DateTime]::UtcNow.Hour
  if ($off -lt -12) { $off += 24 }
  $zone = Get-TimeZone -ListAvailable | Where-Object { $_.BaseUtcOffset.TotalHours -eq $off } | Sort-Object SupportsDaylightSavingTime | Select-Object -First 1
  Set-TimeZone -Id $zone.Id
  $os = Get-CimInstance Win32_OperatingSystem
  $mine = (Get-Process -Id $PID).SessionId
  Write-Host "ENV $($os.Caption) $($os.Version) $env:PROCESSOR_ARCHITECTURE time=$(Get-Date -Format 'ddd HH:mm') console=$([Kg]::WTSGetActiveConsoleSessionId()) mine=$mine desktop=$([Kg]::Desktop())"
  Check 'this-is-the-console' ($mine -eq [Kg]::WTSGetActiveConsoleSessionId())

  # At 13 to 15 the browsers' developer ports stay open, which driving them needs.
  $p = Start-Process -FilePath $Setup -ArgumentList '/S', '/ACCOUNTS=all', '/BAND=13-15', "/PIN=$pin" -PassThru
  $null = $p.Handle
  if (-not $p.WaitForExit(180000)) { $p.Kill($true); throw 'the setup did not end' }
  Check 'install' ($p.ExitCode -eq 0) $p.ExitCode
  Answers

  # --- a parent at the computer
  $s = Page 'console'
  Check 'console-signs-in' ($s.login -eq '303' -and $s.open) (Show $s)
  Restart-Service $service; Answers
  $s = Page 'after-restart'
  Check 'signs-in-after-a-service-restart' ($s.login -eq '303' -and $s.open) (Show $s)

  $env:PUPPETEER_SKIP_DOWNLOAD = 'true'
  npm.cmd install --no-save --no-audit --no-fund --prefix "$work\pp" puppeteer@25.13.0 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'npm install puppeteer failed' }
  $env:PUPPETEER_FROM = "$work\pp\package.json"
  $env:KG_PIN = $pin
  $browsers = @(
    @('edge', 'chrome', 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'),
    @('chrome', 'chrome', 'C:\Program Files\Google\Chrome\Application\chrome.exe'),
    @('firefox', 'firefox', 'C:\Program Files\Mozilla Firefox\firefox.exe'))
  $n = 0
  foreach ($b in $browsers) {
    if (-not (Test-Path -LiteralPath $b[2])) { Note "$($b[0]) is not on this machine: not checked"; continue }
    $out = node tests\e2e\parent-login.mjs $b[1] $b[2] 2>&1 | Out-String
    Check "$($b[0])-signs-in-saves-signs-out" ($LASTEXITCODE -eq 0) ($out.Trim() -replace '\s*\r?\n\s*', ' / ')
    $n++
  }
  Check 'browsers-seen' ($n -ge 2) $n

  # --- the parent uses the computer: as long as somebody does, then no longer
  [Kg]::Nudge()
  Check 'mouse-moves-count-here' ([Kg]::IdleMs() -lt 5000) "$([Kg]::IdleMs()) ms ago"
  Check 'child-at-first' ((Mode) -eq 'child') (Mode)
  $s = Page 'parent' 'parent'
  Check 'parent-mode-starts' ($s.mode -match 'ok=access_parent' -and (Mode) -eq 'parent') "$(Show $s) state=$(Mode)"
  $html = curl.exe -s -m 20 -b "$work\jar-parent.txt" "$url/parent?lang=en" | Out-String
  Check 'parent-mode-signs-the-page-out' ($html -notmatch 'action="/parent/logout"' -and $html -match 'id="pin"')
  $heard = @(); $used = [Diagnostics.Stopwatch]::StartNew()
  while ($used.Elapsed.TotalSeconds -lt 75 -and $heard -notcontains 'child') {
    [Kg]::Nudge(); $idle = [Diagnostics.Stopwatch]::StartNew(); Start-Sleep 5; $heard += @(Modes)
  }
  $kept = $heard -notcontains 'child'
  Check 'parent-mode-stays-while-used' $kept "$([int]$used.Elapsed.TotalSeconds) s, $($heard.Count) answers, limit 60 s without use"
  if ($kept) {
    # Eight every three seconds: the service takes 300 questions a minute.
    do { Start-Sleep 3; $heard = @(Modes) } while ($heard -notcontains 'child' -and $idle.Elapsed.TotalSeconds -lt 90)
    $after = [int]$idle.Elapsed.TotalSeconds
    Check 'parent-mode-ends-when-nobody-is-there' ((Mode) -eq 'child' -and $after -ge 57 -and $after -le 75) "$after s after the last mouse move"
  }

  [Kg]::Nudge()
  $s = Page 'together' 'together'
  Check 'together-starts' ($s.mode -match 'ok=access_together' -and (Mode) -eq 'together') "$(Show $s) state=$(Mode)"
  $s = Page 'back-to-child' 'child'
  Check 'child-again-by-choice' ($s.mode -match 'ok=access_child' -and (Mode) -eq 'child') "$(Show $s) state=$(Mode)"
  [Kg]::Nudge()
  $s = Page 'before-restart' 'parent'
  Check 'parent-mode-before-a-restart' ((Mode) -eq 'parent') "$(Show $s) state=$(Mode)"
  Restart-Service $service; Answers
  Check 'a-restart-ends-it' ((Mode) -eq 'child') (Mode)

  # --- a program of Windows' own service account makes the connection
  $s = PageAs 'service-one-person' $system 'together'
  Check 'service-account-with-one-person' ($s.session -eq 0 -and $s.login -eq '303' -and $s.open -and $s.mode -match 'ok=access_together') (Show $s)
  $null = Page 'child-after-service' 'child'

  # --- somebody else's program in the background
  $pw = 'Kg!' + [guid]::NewGuid().ToString('N') + 'a1'
  $null = New-LocalUser -Name kgremote -Password (ConvertTo-SecureString $pw -AsPlainText -Force) -PasswordNeverExpires
  Add-LocalGroupMember -SID S-1-5-32-544 -Member kgremote
  icacls $work /grant 'kgremote:(OI)(CI)M' | Out-Null
  $s = PageAs 'background' @{ User = 'kgremote'; Password = $pw }
  Check 'background-task-of-another-account-refused' ($s.session -eq 0 -and $s.login -eq '403' -and -not $s.open -and $s.text.Contains($denied)) (Show $s)

  # --- somebody who works here over remote desktop
  if ($os.ProductType -eq 1) {
    Note 'this Windows allows one person at a time: remote desktop beside the console is not checked here'
  } else {
    $ts = 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server'
    Set-ItemProperty $ts fDenyTSConnections 0
    Start-Service TermService
    Set-Content -LiteralPath "$work\p.txt" $pw
    python -m pip install --quiet --disable-pip-version-check --only-binary=:all: --target "$work\py" aardwolf==0.2.17
    if ($LASTEXITCODE -ne 0) { throw 'pip install aardwolf failed' }
    $env:PYTHONPATH = "$work\py"
    $viewer = Start-Process python -PassThru -NoNewWindow -ArgumentList 'tests\upgrade\rdp.py', 'kgremote', "$work\p.txt", "$work\stop.txt", "$work\rdp.log"
    $there = $false
    for ($n = 0; $n -lt 60 -and -not $there -and -not $viewer.HasExited; $n++) { Start-Sleep 2; $there = [bool](quser 2>$null | Select-String '^\s*kgremote\s+rdp-tcp#\d+\s+\d+\s+Active') }
    Get-Content "$work\rdp.log" -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  rdp: $_" }
    qwinsta | ForEach-Object { Write-Host "  $_" }
    Check 'remote-desktop-opened' $there
    if ($there) {
      $remote = @{ Principal = (New-ScheduledTaskPrincipal -UserId kgremote -LogonType Interactive) }
      $s = PageAs 'remote' $remote
      Check 'remote-desktop-signs-in' ($s.session -gt 0 -and $s.session -ne $mine -and $s.login -eq '303' -and $s.open) (Show $s)
      $s = PageAs 'remote-mode' $remote 'parent'
      Check 'remote-desktop-starts-no-mode' ($s.open -and $s.mode -match 'err=accessError' -and (Mode) -eq 'child') "$(Show $s) state=$(Mode)"
      $s = Page 'console-beside-remote'
      Check 'console-signs-in-beside-remote-desktop' ($s.login -eq '303' -and $s.open) (Show $s)
      $s = PageAs 'service-two-persons' $system
      Check 'service-account-with-two-persons-refused' ($s.session -eq 0 -and $s.login -eq '403' -and $s.text.Contains($denied)) (Show $s)
      $id = [int][regex]::Match((quser 2>$null | Select-String '^\s*kgremote').Line, '\s(\d+)\s+Active').Groups[1].Value
      logoff $id
      # Guard refuses a sign-in while a session starts or ends. quser stops naming the
      # person a moment before Windows has ended the session: wait until it has gone.
      for ($n = 0; $n -lt 30 -and (qwinsta 2>$null | Select-String "\s$id\s+[A-Za-z]+"); $n++) { Start-Sleep 1 }
      $s = PageAs 'service-one-again' $system
      Check 'service-account-with-one-person-again' ($s.login -eq '303' -and $s.open) "$(Show $s), session $id gone after $n looks"
    }
    Set-Content -LiteralPath "$work\stop.txt" 'stop'
  }

  # --- nobody at the computer: the screen is locked, or the person has left
  function Away([string]$How, [scriptblock]$Leave) {
    [Kg]::Nudge()
    $s = Page "mode-before-$How" 'parent'
    $before = Mode
    $null = Page "in-$How"
    & $Leave
    $t = WaitMode 'child' 20
    Check "$How-ends-parent-mode" ($before -eq 'parent' -and $t -ge 0) "$before, child after $t s"
    $html = curl.exe -s -m 20 -b "$work\jar-in-$How.txt" "$url/parent?lang=en" | Out-String
    Check "$How-signs-the-page-out" ($html -notmatch 'action="/parent/logout"' -and $html.Length -gt 500) "$($html.Length) characters"
    $s = Page "while-$How"
    Check "$How-no-sign-in" ($s.login -eq '403' -and -not $s.open -and $s.text.Contains($denied)) (Show $s)
    $s = PageAs "service-$How" $system
    Check "$How-no-sign-in-through-a-service" ($s.login -eq '403' -and $s.text.Contains($denied)) (Show $s)
  }
  # Windows' own service account may bring a session back without its password.
  function Back([string]$How) {
    if ([Kg]::WTSGetActiveConsoleSessionId() -eq $mine) { AsSystem "%SystemRoot%\System32\tsdiscon.exe $mine" }
    AsSystem "%SystemRoot%\System32\tscon.exe $mine /dest:console"
    Start-Sleep 3
    Write-Host "  back: console=$([Kg]::WTSGetActiveConsoleSessionId()) mine=$mine desktop=$([Kg]::Desktop())"
    $s = Page "after-$How"
    Check "$How-then-back-signs-in" ($s.login -eq '303' -and $s.open) (Show $s)
    Check "$How-then-back-child" ((Mode) -eq 'child') (Mode)
  }
  $asked = $false
  $lock = {
    $script:asked = [Kg]::LockWorkStation()
    for ($n = 0; $n -lt 15 -and [Kg]::Desktop() -eq 'Default'; $n++) { Start-Sleep 1 }
    Start-Sleep 1
    Write-Host "  locked: asked=$script:asked desktop=$([Kg]::Desktop()) LogonUI=$([bool](Get-Process LogonUI -ErrorAction SilentlyContinue | Where-Object SessionId -eq $mine))"
  }
  foreach ($k in 'HKCU:', 'HKLM:') {
    $k += '\Software\Microsoft\Windows\CurrentVersion\Policies\System'
    $v = Get-ItemProperty $k -ErrorAction SilentlyContinue
    if ($v -and $v.PSObject.Properties['DisableLockWorkstation']) {
      Write-Host "  $k DisableLockWorkstation was $($v.DisableLockWorkstation)"
      Set-ItemProperty $k DisableLockWorkstation 0
    }
  }
  # Does LockWorkStation really lock on this machine? The desktop says so.
  & $lock
  if ([Kg]::Desktop() -eq 'Default') {
    Note 'this machine does not lock its screen when asked: a locked screen is not checked here'
    qwinsta | ForEach-Object { Write-Host "  $_" }
    Get-Process winlogon, LogonUI, LockApp -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  $($_.ProcessName) in session $($_.SessionId)" }
  } else {
    Back 'locked-first'
    Away 'locked' $lock
    Back 'locked'
  }

  # These machines sign their user in by themselves, which would end the switch
  # after a moment.
  $logon = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
  $auto = (Get-ItemProperty $logon).PSObject.Properties['AutoAdminLogon']
  Write-Host "  AutoAdminLogon was $(if ($auto) { $auto.Value } else { 'not set' })"
  Set-ItemProperty $logon AutoAdminLogon '0'
  $gone = { AsSystem "%SystemRoot%\System32\tsdiscon.exe $mine"; Start-Sleep 3; $script:console = [Kg]::WTSGetActiveConsoleSessionId(); Write-Host "  switched: console=$script:console mine=$mine" }
  $console = $mine
  Away 'switched' $gone
  Check 'switched-really' ($console -ne $mine) "console=$console mine=$mine"
  Back 'switched'
  $done = $true
} catch {
  Write-Host "STOPPED $($_.Exception.Message) $($_.InvocationInfo.PositionMessage)"
} finally {
  Set-Content -LiteralPath "$work\stop.txt" 'stop'
  $lines = @(Get-Content -LiteralPath $log -ErrorAction SilentlyContinue)
  $asks = @($lines | Where-Object { $_ -match 'last use of the keyboard or mouse' })
  Check 'the-service-could-always-ask' ($asks.Count -eq 0) "$($asks.Count) complaints in agent.log"
  $asks | Select-Object -First 5 | ForEach-Object { Write-Host "  log: $_" }
  if ($missed -or -not $done) { $lines | Select-Object -Last 40 | ForEach-Object { Write-Host "  log: $_" } }
  Write-Host "DONE missed=$missed finished=$done"
}
if ($missed -or -not $done) { exit 1 }
exit 0
