<#
Verification branch only, on a disposable machine. It answers two questions:
how this Windows describes the session a parent sits at, and whether a parent
can sign in on the parent page of the installed service from there.

  pwsh -File probe-session.ps1 -Setup RaiseSteadyGuardSetup.exe -Disposable
#>
param([Parameter(Mandatory)][string]$Setup, [switch]$Disposable)
if (-not $Disposable -or -not $IsWindows) { throw 'a disposable Windows machine only' }
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$pin = '2468'
$url = 'http://127.0.0.1:47615'
$work = 'C:\kgprobe'
$null = New-Item -ItemType Directory -Force $work

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Wts {
  [DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId();
  [DllImport("wtsapi32.dll", SetLastError=true)] static extern bool WTSQuerySessionInformationW(IntPtr s, uint id, int c, out IntPtr p, out uint n);
  [DllImport("wtsapi32.dll", SetLastError=true)] static extern bool WTSEnumerateSessionsW(IntPtr s, uint r, uint v, out IntPtr p, out uint n);
  [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool LockWorkStation();
  static string When(long t) { return t == 0 ? "0" : DateTime.FromFileTimeUtc(t).ToString("yyyy-MM-ddTHH:mm:ss"); }
  public static string Info(uint id) {
    IntPtr p; uint n;
    if (!WTSQuerySessionInformationW(IntPtr.Zero, id, 25, out p, out n)) return "error " + Marshal.GetLastWin32Error();
    try {
      bool user = Marshal.ReadInt16(p, 86) != 0;
      return "bytes=" + n + " level=" + Marshal.ReadInt32(p, 0) + " id=" + Marshal.ReadInt32(p, 8) + " state=" + Marshal.ReadInt32(p, 12)
        + " flags=" + Marshal.ReadInt32(p, 16) + " station=" + Marshal.PtrToStringUni(p + 20) + " user=" + user
        + " logon=" + When(Marshal.ReadInt64(p, 168)) + " connect=" + When(Marshal.ReadInt64(p, 176)) + " disconnect=" + When(Marshal.ReadInt64(p, 184))
        + " last=" + When(Marshal.ReadInt64(p, 192)) + " now=" + When(Marshal.ReadInt64(p, 200));
    } finally { WTSFreeMemory(p); }
  }
  public static uint[] Sessions() {
    IntPtr p; uint n;
    if (!WTSEnumerateSessionsW(IntPtr.Zero, 0, 1, out p, out n)) return new uint[0];
    uint[] a = new uint[n];
    for (int i = 0; i < n; i++) a[i] = (uint)Marshal.ReadInt32(p, i * 24);
    WTSFreeMemory(p);
    return a;
  }
}
'@

function Show([string]$Stage) {
  Write-Host "SESSIONS $Stage console=$([Wts]::WTSGetActiveConsoleSessionId()) mine=$((Get-Process -Id $PID).SessionId)"
  foreach ($id in [Wts]::Sessions()) { Write-Host "  $id $([Wts]::Info($id))" }
}
# A parent's sign-in: the PIN form, then the settings page with the cookie from it.
$signIn = @"
param([string]`$Stage)
`$jar = '$work\jar-' + `$Stage + '.txt'
`$code = curl.exe -s -o '$work\body.txt' -w '%{http_code}' -c `$jar -H 'Origin: $url' -d 'lang=en&pin=$pin' $url/parent/login
`$why = if (`$code -eq '303') { '' } else { (Get-Content '$work\body.txt' -Raw -ErrorAction SilentlyContinue) }
`$page = curl.exe -s -b `$jar '$url/parent?lang=en' | Out-String
`$open = `$page -match 'action="/parent/logout"'
"SIGNIN `$Stage code=`$code settings-open=`$open session=`$((Get-Process -Id `$PID).SessionId) `$why".Trim() | Tee-Object -Append '$work\signin.txt'
"@
Set-Content "$work\signin.ps1" $signIn
function SignIn([string]$Stage) { pwsh -NoProfile -File "$work\signin.ps1" $Stage }

$os = Get-CimInstance Win32_OperatingSystem
Write-Host "ENV $($os.Caption) $($os.Version) $env:PROCESSOR_ARCHITECTURE user=$((whoami) -ne '')"
quser; qwinsta
Show 'at-start'
[Wts]::mouse_event(1, 5, 5, 0, [UIntPtr]::Zero); [Wts]::keybd_event(0x87, 0, 0, [UIntPtr]::Zero); [Wts]::keybd_event(0x87, 0, 2, [UIntPtr]::Zero)
Start-Sleep 3
Show 'after-a-mouse-move-and-a-key'

$p = Start-Process -FilePath $Setup -ArgumentList '/S', '/ACCOUNTS=all', '/BAND=9-12', "/PIN=$pin" -PassThru
$null = $p.Handle
if (-not $p.WaitForExit(180000)) { $p.Kill($true); throw 'the setup did not end' }
Write-Host "INSTALL exit=$($p.ExitCode)"
for ($n = 0; $n -lt 60; $n++) { if ((curl.exe -s -o NUL -w '%{http_code}' "$url/parent") -eq '200') { break }; Start-Sleep 1 }
SignIn 'console'
Restart-Service RaiseSteadyGuard
for ($n = 0; $n -lt 60; $n++) { if ((curl.exe -s -o NUL -w '%{http_code}' "$url/parent") -eq '200') { break }; Start-Sleep 1 }
SignIn 'after-a-service-restart'

# --- somebody who works on this computer over remote desktop
try {
  $pw = 'Kg!' + [guid]::NewGuid().ToString('N') + 'a1'
  New-LocalUser -Name kgremote -Password (ConvertTo-SecureString $pw -AsPlainText -Force) -PasswordNeverExpires -ErrorAction Stop | Out-Null
  Add-LocalGroupMember -SID S-1-5-32-544 -Member kgremote
  $ts = 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server'
  Set-ItemProperty $ts fDenyTSConnections 0
  Set-ItemProperty "$ts\WinStations\RDP-Tcp" UserAuthentication 0
  Enable-NetFirewallRule -Group '@FirewallAPI.dll,-28752' -ErrorAction SilentlyContinue
  Start-Service TermService
  $null = New-Item -Force 'HKCU:\Software\Microsoft\Terminal Server Client'
  Set-ItemProperty 'HKCU:\Software\Microsoft\Terminal Server Client' AuthenticationLevelOverride 0 -Type DWord
  cmdkey.exe /generic:TERMSRV/127.0.0.2 /user:kgremote /pass:$pw | Out-Null
  Set-Content "$work\r.rdp" "full address:s:127.0.0.2`r`nauthentication level:i:0`r`nprompt for credentials:i:0`r`ndesktopwidth:i:1024`r`ndesktopheight:i:768`r`nscreen mode id:i:1"
  $viewer = Start-Process mstsc.exe -ArgumentList "$work\r.rdp" -PassThru
  $there = $false
  for ($n = 0; $n -lt 45 -and -not $there; $n++) { Start-Sleep 2; $there = [bool](quser 2>$null | Select-String kgremote) }
  Write-Host "REMOTE signed-in=$there"
  qwinsta
  if ($there) {
    Start-Sleep 20
    Show 'with-a-remote-desktop'
    icacls $work /grant 'kgremote:(OI)(CI)F' | Out-Null
    $exe = (Get-Command pwsh).Source
    $a = New-ScheduledTaskAction -Execute $exe -Argument "-NoProfile -File $work\signin.ps1 remote-desktop"
    Register-ScheduledTask kgremote -Action $a -Principal (New-ScheduledTaskPrincipal -UserId kgremote -LogonType Interactive) | Out-Null
    Start-ScheduledTask kgremote
    for ($n = 0; $n -lt 30 -and -not (Select-String remote-desktop "$work\signin.txt" -Quiet); $n++) { Start-Sleep 1 }
    Get-Content "$work\signin.txt" | Select-String remote-desktop
    SignIn 'console-while-a-remote-desktop-is-open'
  } else {
    Get-Process | Where-Object MainWindowTitle | ForEach-Object { Write-Host "WINDOW $($_.ProcessName): $($_.MainWindowTitle)" }
    Get-WinEvent -LogName 'Microsoft-Windows-TerminalServices-LocalSessionManager/Operational' -MaxEvents 8 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "EVENT $($_.Id) $(($_.Message -split "`n")[0])" }
  }
  if (-not $viewer.HasExited) { $viewer.Kill() }
} catch { Write-Host "REMOTE part failed: $($_.Exception.Message)" }

# --- a locked screen: nobody sits there, so nobody can sign in
Start-Sleep 5
Write-Host "LOCK asked=$([Wts]::LockWorkStation())"
Start-Sleep 6
Show 'locked'
SignIn 'locked'
Write-Host 'DONE'
exit 0
