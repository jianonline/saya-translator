param(
    [int]$Port = 9336,
    [string]$Lang = "zh"
)

$ErrorActionPreference = "Continue"
$chrome = "C:\Program Files\Google\Chrome\Application\chrome.exe"
$prof = Join-Path $env:TEMP ("saya-shot-prof-" + [guid]::NewGuid().ToString("N").Substring(0, 6))
$errLog = Join-Path $env:TEMP "saya-shot-chrome.err"

$argsList = @(
    "--headless=new",
    "--user-data-dir=$prof",
    "--enable-unsafe-extension-debugging",
    "--remote-debugging-port=$Port",
    "--no-first-run",
    "--no-default-browser-check"
)
if ($Lang -eq "en") {
    $argsList += "--lang=en-US"
}
$argsList += "about:blank"

Start-Process -FilePath $chrome -ArgumentList $argsList -RedirectStandardError $errLog -WindowStyle Hidden | Out-Null

$ready = $false
for ($i = 0; $i -lt 60; $i++) {
    try {
        Invoke-WebRequest "http://127.0.0.1:$Port/json/version" -UseBasicParsing -TimeoutSec 1 | Out-Null
        $ready = $true
        break
    } catch {
        Start-Sleep -Milliseconds 500
    }
}
if (-not $ready) {
    Write-Host "CDP did not come up on port $Port"
    Get-Content $errLog -Tail 20 -ErrorAction SilentlyContinue
    exit 2
}

$env:SAYA_CDP = "http://127.0.0.1:$Port"
$env:SAYA_LANG = $Lang
$env:PYTHONIOENCODING = "utf-8"

Push-Location (Join-Path $PSScriptRoot "..\..")
python tools\shots\make-shots.py
$code = $LASTEXITCODE
Pop-Location

Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" |
    Where-Object { $_.CommandLine -like "*$prof*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 800
Remove-Item $prof -Recurse -Force -ErrorAction SilentlyContinue

exit $code
