# Generate Chrome Web Store assets: 128x128 store icon + 440x280 promo tile.
# Usage: powershell -ExecutionPolicy Bypass -File tools\make-store-assets.ps1
# NOTE: keep this file ASCII-only (Windows PowerShell 5.1 reads .ps1 as ANSI).
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $root 'store'
New-Item -ItemType Directory -Path $outDir -Force | Out-Null

$glyph = [string][char]0x8BD1   # "yi" = translate

function New-RoundedPath([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $r * 2
    $path.AddArc($x, $y, $d, $d, 180, 90)
    $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

# ---------- 1) 128x128 store icon ----------
$s = 128
$bmp = New-Object System.Drawing.Bitmap($s, $s)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$g.Clear([System.Drawing.Color]::FromArgb(255, 18, 16, 31))

$plate = New-RoundedPath 0 0 $s $s ([single]($s * 0.20))
$rect = New-Object System.Drawing.Rectangle(0, 0, $s, $s)
$brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $rect,
    [System.Drawing.Color]::FromArgb(255, 124, 92, 255),
    [System.Drawing.Color]::FromArgb(255, 56, 170, 255),
    40.0
)
$g.FillPath($brush, $plate)

$font = New-Object System.Drawing.Font('Microsoft YaHei UI', ([single]($s * 0.58)), [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$fmt = New-Object System.Drawing.StringFormat
$fmt.Alignment = [System.Drawing.StringAlignment]::Center
$fmt.LineAlignment = [System.Drawing.StringAlignment]::Center
$textRect = New-Object System.Drawing.RectangleF(0, 0, $s, ([single]($s * 0.97)))
$shadow = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(60, 0, 0, 0))
$shadowRect = New-Object System.Drawing.RectangleF(2, 3, $s, ([single]($s * 0.97)))
$g.DrawString($glyph, $font, $shadow, $shadowRect, $fmt)
$g.DrawString($glyph, $font, [System.Drawing.Brushes]::White, $textRect, $fmt)

$file = Join-Path $outDir 'icon-128.png'
$bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose(); $font.Dispose(); $fmt.Dispose(); $brush.Dispose(); $plate.Dispose(); $shadow.Dispose()
Write-Host "generated $file"

# ---------- 2) 440x280 promo tile ----------
$w = 440; $h = 280
$bmp2 = New-Object System.Drawing.Bitmap($w, $h)
$g2 = [System.Drawing.Graphics]::FromImage($bmp2)
$g2.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g2.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$g2.Clear([System.Drawing.Color]::FromArgb(255, 18, 16, 31))

$bgRect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)
$bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $bgRect,
    [System.Drawing.Color]::FromArgb(255, 26, 20, 56),
    [System.Drawing.Color]::FromArgb(255, 10, 12, 28),
    25.0
)
$g2.FillRectangle($bgBrush, $bgRect)

# glow
$glowPath = New-Object System.Drawing.Drawing2D.GraphicsPath
$glowPath.AddEllipse(-90, -110, 340, 340)
$glowBrush = New-Object System.Drawing.Drawing2D.PathGradientBrush($glowPath)
$glowBrush.CenterColor = [System.Drawing.Color]::FromArgb(90, 124, 92, 255)
$glowBrush.SurroundColors = @([System.Drawing.Color]::FromArgb(0, 124, 92, 255))
$g2.FillPath($glowBrush, $glowPath)

# icon tile
$tileSize = 120
$tileX = 36; $tileY = 80
$tilePath = New-RoundedPath $tileX $tileY $tileSize $tileSize ([single]($tileSize * 0.22))
$tileRect = New-Object System.Drawing.Rectangle($tileX, $tileY, $tileSize, $tileSize)
$tileBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $tileRect,
    [System.Drawing.Color]::FromArgb(255, 124, 92, 255),
    [System.Drawing.Color]::FromArgb(255, 56, 170, 255),
    40.0
)
$g2.FillPath($tileBrush, $tilePath)
$tileFont = New-Object System.Drawing.Font('Microsoft YaHei UI', ([single]($tileSize * 0.58)), [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$tileFmt = New-Object System.Drawing.StringFormat
$tileFmt.Alignment = [System.Drawing.StringAlignment]::Center
$tileFmt.LineAlignment = [System.Drawing.StringAlignment]::Center
$g2.DrawString($glyph, $tileFont, [System.Drawing.Brushes]::White, (New-Object System.Drawing.RectangleF($tileX, $tileY, $tileSize, $tileSize)), $tileFmt)

# text block
$titleFont = New-Object System.Drawing.Font('Segoe UI', 25, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$subFont = New-Object System.Drawing.Font('Segoe UI', 15, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$tagFont = New-Object System.Drawing.Font('Segoe UI', 12, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
$dim = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 176, 178, 200))
$accent = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 140, 168, 255))

$g2.DrawString('SAYA TRANSLATE', $titleFont, $white, ([single]180), ([single]92))
$g2.DrawString('Bring your own model', $subFont, $accent, ([single]182), ([single]126))
$g2.DrawString('Selection / Whole page / Images', $tagFont, $dim, ([single]182), ([single]150))
$g2.DrawString('DeepSeek   OpenAI   Local', $tagFont, $dim, ([single]182), ([single]170))

$file2 = Join-Path $outDir 'promo-440x280.png'
$bmp2.Save($file2, [System.Drawing.Imaging.ImageFormat]::Png)
$g2.Dispose(); $bmp2.Dispose(); $bgBrush.Dispose(); $glowPath.Dispose(); $glowBrush.Dispose()
$tilePath.Dispose(); $tileBrush.Dispose(); $tileFont.Dispose(); $tileFmt.Dispose()
$titleFont.Dispose(); $subFont.Dispose(); $tagFont.Dispose(); $white.Dispose(); $dim.Dispose(); $accent.Dispose()
Write-Host "generated $file2"
