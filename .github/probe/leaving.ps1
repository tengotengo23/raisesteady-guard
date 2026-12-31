# Verification branch only, on a disposable Windows server: a person who worked here over
# remote desktop signs out, then Windows' own service account signs in, once. Two ways to
# wait in between: until quser names one person (the old way), until the session has gone.
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Program, [int]$Rounds = 6)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$PSNativeCommandUseErrorActionPreference = $false
$work = 'C:\kgprobe'; $url = 'http://127.0.0.1:47615'; $pwsh = (Get-Process -Id $PID).Path
function Now { [DateTime]::UtcNow.ToString('HH:mm:ss.fff') }
$null = New-Item -ItemType Directory -Force $work
Copy-Item .github\probe\once.ps1 "$work\once.ps1"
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
$tries = 0
foreach ($round in 1..$Rounds) {
  foreach ($way in 'quser', 'gone') {
    $tries++; $tag = "$round-$way"
    $viewer = Start-Process python -PassThru -NoNewWindow -ArgumentList 'tests\upgrade\rdp.py', 'kgremote', "$work\p.txt", "$work\stop-$tag.txt", "$work\rdp-$tag.log"
    $there = $false
    for ($n = 0; $n -lt 60 -and -not $there -and -not $viewer.HasExited; $n++) { Start-Sleep 2; $there = [bool](quser 2>$null | Select-String '^\s*kgremote\s+rdp-tcp#\d+\s+\d+\s+Active') }
    if (-not $there) { Write-Host 'remote desktop did not open'; Get-Content "$work\rdp-$tag.log"; exit 1 }
    Start-Sleep 3
    $a = New-ScheduledTaskAction -Execute $pwsh -Argument "-NoProfile -File $work\once.ps1 $work\once-$tag.txt"
    $null = Register-ScheduledTask -Force -TaskName "kg-once-$tag" -Action $a -Principal $system
    $id = [int][regex]::Match((quser 2>$null | Select-String '^\s*kgremote').Line, '\s(\d+)\s+Active').Groups[1].Value
    logoff $id
    $t = [Diagnostics.Stopwatch]::StartNew()
    if ($way -eq 'quser') { for ($n = 0; $n -lt 30 -and (quser 2>$null | Select-String '^\s*kgremote'); $n++) { Start-Sleep 1 } }
    else { for ($n = 0; $n -lt 30 -and (qwinsta 2>$null | Select-String "\s$id\s+[A-Za-z]+"); $n++) { Start-Sleep 1 } }
    $waited = [math]::Round($t.Elapsed.TotalSeconds, 2)
    Start-ScheduledTask "kg-once-$tag"
    for ($n = 0; $n -lt 60 -and -not (Test-Path "$work\once-$tag.txt"); $n++) { Start-Sleep 1 }
    $said = Get-Content "$work\once-$tag.txt" -ErrorAction SilentlyContinue
    Write-Host "TRY $way session=$id waited=$waited s: $said"
    # What Guard itself wrote down since the last try.
    $all = @(Get-Content $why); $lines = $all | Select-Object -Skip $read; $read = $all.Count
    foreach ($line in @($lines)) { Write-Host "  why $line" }
    Set-Content -LiteralPath "$work\stop-$tag.txt" 'stop'
    $null = $viewer.WaitForExit(30000)
    Start-Sleep 2
  }
}
Write-Host 'COMPLAINTS'
Get-Content (Join-Path $env:ProgramData 'RaiseSteadyGuard\agent.log') | Select-String 'last use|error' | Select-Object -Last 5
