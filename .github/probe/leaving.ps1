# Verification branch only, on a disposable Windows server: what Windows says and what
# Guard answers while a person who worked here over remote desktop signs out.
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Program, [int]$Rounds = 6)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$PSNativeCommandUseErrorActionPreference = $false
$work = 'C:\kgprobe'; $url = 'http://127.0.0.1:47615'; $pwsh = (Get-Process -Id $PID).Path
function Now { [DateTime]::UtcNow.ToString('HH:mm:ss.fff') }
$null = New-Item -ItemType Directory -Force $work
Copy-Item .github\probe\poll.ps1 "$work\poll.ps1"
$p = Start-Process -FilePath $Setup -ArgumentList '/S', '/ACCOUNTS=all', '/BAND=13-15', '/PIN=2468' -PassThru
$null = $p.Handle
if (-not $p.WaitForExit(180000) -or $p.ExitCode -ne 0) { throw 'the setup failed' }
# The same program, which also writes down every session event and why it refuses.
Stop-Service RaiseSteadyGuard
foreach ($try in 1..10) {
  try { Copy-Item -Force $Program "$env:ProgramFiles\RaiseSteadyGuard\raisesteady-guard-agent.exe"; break } catch { if ($try -eq 10) { throw }; Start-Sleep 1 }
}
Start-Service RaiseSteadyGuard
$why = Join-Path $env:ProgramData 'RaiseSteadyGuard\why.log'
for ($n = 0; $n -lt 60; $n++) { if ((curl.exe -s -m 5 -o NUL -w '%{http_code}' "$url/parent") -eq '200') { break }; Start-Sleep 1 }
$pw = 'Kg!' + [guid]::NewGuid().ToString('N') + 'a1'
$null = New-LocalUser -Name kgremote -Password (ConvertTo-SecureString $pw -AsPlainText -Force) -PasswordNeverExpires
Add-LocalGroupMember -SID S-1-5-32-544 -Member kgremote
Set-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server' fDenyTSConnections 0
Start-Service TermService
Set-Content -LiteralPath "$work\p.txt" $pw
python -m pip install --quiet --disable-pip-version-check --only-binary=:all: --target "$work\py" aardwolf==0.2.17
if ($LASTEXITCODE -ne 0) { throw 'pip install aardwolf failed' }
$env:PYTHONPATH = "$work\py"
$system = New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest
$read = 0
foreach ($round in 1..$Rounds) {
  Write-Host "ROUND $round"
  $viewer = Start-Process python -PassThru -NoNewWindow -ArgumentList 'tests\upgrade\rdp.py', 'kgremote', "$work\p.txt", "$work\stop-$round.txt", "$work\rdp-$round.log"
  $there = $false
  for ($n = 0; $n -lt 60 -and -not $there -and -not $viewer.HasExited; $n++) { Start-Sleep 2; $there = [bool](quser 2>$null | Select-String '^\s*kgremote\s+rdp-tcp#\d+\s+\d+\s+Active') }
  if (-not $there) { Write-Host 'remote desktop did not open'; Get-Content "$work\rdp-$round.log"; exit 1 }
  Start-Sleep 5
  $out = "$work\poll-$round.txt"
  $a = New-ScheduledTaskAction -Execute $pwsh -Argument "-NoProfile -File $work\poll.ps1 22 $out 0"
  $null = Register-ScheduledTask -Force -TaskName "kg-poll-$round" -Action $a -Principal $system
  Start-ScheduledTask "kg-poll-$round"
  for ($n = 0; $n -lt 40 -and -not (Test-Path $out); $n++) { Start-Sleep 1 }
  Start-Sleep 4
  $id = [int][regex]::Match((quser 2>$null | Select-String '^\s*kgremote').Line, '\s(\d+)\s+Active').Groups[1].Value
  Write-Host "$(Now) sign out session $id"
  logoff $id
  Write-Host "$(Now) logoff came back"
  for ($n = 0; $n -lt 300; $n++) {
    $said = quser 2>&1 | Out-String
    if ($said -notmatch 'kgremote') { Write-Host "$(Now) quser names one person: $(($said -split '\r?\n' | Select-Object -Skip 1) -join ' / ')"; break }
    Start-Sleep -Milliseconds 200
  }
  for ($n = 0; $n -lt 70 -and -not (Test-Path "$out.done"); $n++) { Start-Sleep 1 }
  Get-Content "$work\rdp-$round.log" | ForEach-Object { Write-Host "rdp $_" }
  # Equal answers in a row become one line: from, to, how many.
  $last = ''; $from = ''; $to = ''; $count = 0
  foreach ($line in @(Get-Content $out) + 'end end') {
    $at, $what = $line -split ' ', 2
    if ($what -ne $last) { if ($count) { Write-Host "$from - $to x$count $last" }; $last = $what; $from = $at; $count = 0 }
    $to = $at; $count++
  }
  # What Guard itself wrote down: events, refusals with their reason, acceptances counted.
  $all = @(Get-Content $why); $lines = $all | Select-Object -Skip $read; $read = $all.Count
  $count = 0; $longest = 0.0; $last = ''; $same = 0; $from = ''
  foreach ($line in @($lines) + 'end END') {
    $at, $what = $line -split ' ', 2
    if ($what -match '^accepted after ([\d.]+) ms') { $count++; $longest = [math]::Max($longest, [double]$Matches[1]); $key = 'accepted' }
    else { $key = $what -replace 'after [\d.]+ ms', 'after a moment' }
    if ($key -ne $last -and $last) {
      if ($last -eq 'accepted') { Write-Host "why $from - $to accepted x$same, longest $longest ms"; $longest = 0.0 } else { Write-Host "why $from - $to x$same $last" }
    }
    if ($key -ne $last) { $from = $at; $same = 0 }
    $last = $key; $to = $at; $same++
  }
  Set-Content -LiteralPath "$work\stop-$round.txt" 'stop'
  $null = $viewer.WaitForExit(30000)
  Start-Sleep 3
}
Write-Host 'COMPLAINTS'
Get-Content (Join-Path $env:ProgramData 'RaiseSteadyGuard\agent.log') | Select-String 'last use|error' | Select-Object -Last 5
