# Verification branch only: one sign-in on the parent page, and when it was asked and answered.
param([Parameter(Mandatory)][string]$Out)
$url = 'http://127.0.0.1:47615'
$from = [DateTime]::UtcNow.ToString('HH:mm:ss.fff')
$code = curl.exe -s -m 20 -o NUL -w '%{http_code}' -H "Origin: $url" -d 'lang=en&pin=2468' "$url/parent/login"
Set-Content -LiteralPath "$Out.new" "login=$code asked $from answered $([DateTime]::UtcNow.ToString('HH:mm:ss.fff'))"
Move-Item -Force "$Out.new" $Out
