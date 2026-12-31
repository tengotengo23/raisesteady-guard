# Verification branch only. Runs as Windows' own service account: again
# and again it writes down which sessions Windows lists and how Guard answers a sign-in.
param([int]$Seconds, [string]$Out, [int]$Pause = 250)
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class W {
  [StructLayout(LayoutKind.Sequential)] struct S { public int Id; public IntPtr Name; public int State; }
  [DllImport("wtsapi32.dll", SetLastError=true)] static extern bool WTSEnumerateSessionsW(IntPtr h, int r, int v, out IntPtr p, out int n);
  [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr p);
  [DllImport("wtsapi32.dll", SetLastError=true)] static extern bool WTSQueryUserToken(int id, out IntPtr t);
  [DllImport("wtsapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern bool WTSQuerySessionInformationW(IntPtr h, int id, int c, out IntPtr p, out int n);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  public static string All() {
    IntPtr p; int n; var b = new StringBuilder();
    if (!WTSEnumerateSessionsW(IntPtr.Zero, 0, 1, out p, out n)) return "cannot list " + Marshal.GetLastWin32Error();
    int size = Marshal.SizeOf(typeof(S));
    for (int i = 0; i < n; i++) {
      var s = (S)Marshal.PtrToStructure(IntPtr.Add(p, i * size), typeof(S));
      if (s.Id == 0 || s.Id >= 65536) continue;
      IntPtr q; int m; string user = "?";
      if (WTSQuerySessionInformationW(IntPtr.Zero, s.Id, 5, out q, out m)) { user = Marshal.PtrToStringUni(q); WTSFreeMemory(q); }
      IntPtr t; string tok;
      if (WTSQueryUserToken(s.Id, out t)) { tok = "token"; CloseHandle(t); } else tok = "no token (" + Marshal.GetLastWin32Error() + ")";
      b.Append(" [" + s.Id + " state=" + s.State + " user=" + (user == "" ? "-" : user) + " " + tok + "]");
    }
    WTSFreeMemory(p);
    return b.ToString();
  }
}
'@
$h = [Net.Http.HttpClientHandler]::new(); $h.AllowAutoRedirect = $false; $h.UseCookies = $false
$http = [Net.Http.HttpClient]::new($h); $http.Timeout = [TimeSpan]::FromSeconds(8)
$url = 'http://127.0.0.1:47615'
$t = [Diagnostics.Stopwatch]::StartNew()
while ($t.Elapsed.TotalSeconds -lt $Seconds) {
  $before = [W]::All()
  $ask = [Net.Http.HttpRequestMessage]::new('POST', "$url/parent/login")
  $ask.Headers.Add('Origin', $url)
  $ask.Headers.ConnectionClose = $true # like curl: a new connection every time
  $ask.Content = [Net.Http.StringContent]::new('lang=en&pin=2468', [Text.Encoding]::ASCII, 'application/x-www-form-urlencoded')
  try { $said = [int]$http.Send($ask).StatusCode } catch { $said = $_.Exception.Message }
  Add-Content -LiteralPath $Out -Value "$([DateTime]::UtcNow.ToString('HH:mm:ss.fff')) $said$before"
  if ($Pause) { Start-Sleep -Milliseconds $Pause }
}
Set-Content -LiteralPath "$Out.done" 'done'
