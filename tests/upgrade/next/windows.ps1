# Verification branch only, on a throwaway Windows computer: github.com is the stand-in here, then
# the release's own test runs unchanged from 0.9.0 to 0.9.1.
$ErrorActionPreference = 'Stop'
$null = Import-Certificate -FilePath next\ca.crt -CertStoreLocation Cert:\LocalMachine\Root
Add-Content -LiteralPath "$env:SystemRoot\System32\drivers\etc\hosts" "`r`n127.0.0.1 github.com release-assets.githubusercontent.com"
Clear-DnsClientCache
$site = Start-Process python -ArgumentList '-I', 'next\site.py', 'next\www', '0.9.1' -NoNewWindow -PassThru -RedirectStandardOutput site.log -RedirectStandardError site.err
$found = $false
for ($n = 0; $n -lt 20 -and -not $found; $n++) {
  Start-Sleep 1
  curl.exe -s -f -L -m 10 --ssl-no-revoke -o NUL https://github.com/tengotengo23/raisesteady-guard/releases/latest/download/update.json
  $found = $LASTEXITCODE -eq 0
}
if (-not $found) { Get-Content site.err; throw 'the stand-in does not answer' }
pwsh -NoProfile -File tests\upgrade\public.ps1 -From 0.9.0 -To 0.9.1 -Disposable
$code = $LASTEXITCODE
Write-Host '--- what the computer asked for'
Get-Content site.log | Group-Object | ForEach-Object { "$($_.Count) $($_.Name)" }
Get-Content site.err
Stop-Process -Id $site.Id
if ($code -ne 0) { throw "failed: $code" }
