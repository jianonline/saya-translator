# Pack the extension into a store-uploadable zip.
# Usage: powershell -ExecutionPolicy Bypass -File tools\pack.ps1
# NOTE: keep this file ASCII-only (Windows PowerShell 5.1 reads .ps1 as ANSI).
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'dist'
$zip = Join-Path $out 'saya-translator.zip'

if (Test-Path $zip) { Remove-Item $zip -Force }
New-Item -ItemType Directory -Path $out -Force | Out-Null

$include = @('manifest.json', 'icons', 'src', '_locales')
$tmp = Join-Path $env:TEMP ('saya-pack-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp -Force | Out-Null

foreach ($item in $include) {
    Copy-Item -Path (Join-Path $root $item) -Destination $tmp -Recurse -Force
}

Compress-Archive -Path (Join-Path $tmp '*') -DestinationPath $zip -Force
Remove-Item $tmp -Recurse -Force

Write-Host "packed -> $zip"
