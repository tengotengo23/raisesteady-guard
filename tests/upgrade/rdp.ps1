<#
Verification branch only. Signs a second person in to this computer over remote
desktop, with the control that Windows' own Remote Desktop Connection uses, and
keeps the session open until the file -Until exists or the time is over.
Needs Windows PowerShell: powershell.exe -STA -File rdp.ps1 ...
#>
param([string]$Server = '127.0.0.2', [string]$User, [string]$PasswordFile, [string]$Until, [string]$Log, [int]$Seconds = 300)
$ErrorActionPreference = 'Stop'
function Say([string]$Text) { Add-Content -LiteralPath $Log -Value ('{0:HH:mm:ss} {1}' -f (Get-Date), $Text) }
trap { Say "failed: $($_.Exception.Message)"; exit 1 }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition 'public class RdpBox : System.Windows.Forms.AxHost { public RdpBox(string id) : base(id) { } }'
$form = New-Object System.Windows.Forms.Form
$form.Text = 'remote'; $form.Width = 1060; $form.Height = 800
$classes = Get-ChildItem 'HKLM:\SOFTWARE\Classes' -Name | Where-Object { $_ -match '^MsRDP\.MsRDP\.(\d+)$' } | Sort-Object { [int]($_ -replace '\D') } -Descending
Say "controls: $($classes -join ' ')"
$ocx = $null
foreach ($name in $classes) {
  try {
    $id = (Get-ItemProperty "HKLM:\SOFTWARE\Classes\$name\CLSID").'(default)'.Trim('{}')
    $box = New-Object RdpBox $id
    $box.Dock = 'Fill'
    $form.Controls.Add($box)
    $form.Show()
    $ocx = $box.GetOcx()
    if ($ocx) { Say "using $name $id version $($ocx.Version)"; break }
  } catch { Say "$name does not work here: $($_.Exception.Message)"; $form.Controls.Clear() }
}
if (-not $ocx) { throw 'no remote desktop control' }
$ocx.Server = $Server
$ocx.UserName = $User
$ocx.Domain = $env:COMPUTERNAME
$ocx.DesktopWidth = 1024
$ocx.DesktopHeight = 768
$set = $ocx.AdvancedSettings9
$set.AuthenticationLevel = 0
$set.EnableCredSspSupport = $true
$set.ClearTextPassword = (Get-Content -LiteralPath $PasswordFile -Raw).Trim()
$ocx.Connect()
$end = (Get-Date).AddSeconds($Seconds); $was = -1
while ((Get-Date) -lt $end -and -not (Test-Path -LiteralPath $Until)) {
  [System.Windows.Forms.Application]::DoEvents()
  if ($ocx.Connected -ne $was) { $was = $ocx.Connected; Say "connected=$was" }
  if ($was -eq 0 -and $ocx.ExtendedDisconnectReason -ne 0) { Say "ended: $($ocx.ExtendedDisconnectReason)"; break }
  Start-Sleep -Milliseconds 50
}
if ($ocx.Connected -ne 0) { $ocx.Disconnect() }
$form.Close()
Say 'closed'
