# Generates windsurfapi.ico: draws the Windsurf W wave with plain .NET System.Drawing,
# no dependencies (no SVG converter needed). A thick round-capped stroke goes through
# 5 points (down-up-down-up-down, a W/wave), in several sizes (16/24/32/48/64/128/256)
# packed into one .ico. Tray icons are small, so a dark stroke on a transparent
# background stays clear on a light taskbar.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$OutIco = Join-Path $PSScriptRoot 'windsurfapi.ico'
$sizes = @(16, 24, 32, 48, 64, 128, 256)

# Follows the Windsurf wave in the reference image (asymmetric, not a letter W): a long
# steep slope from the top left to the first round valley -> up to the middle peak ->
# down to the second valley -> a short upturn on the right. The right peak is lower than
# the middle one, so it reads as flowing water, not a symmetric letter. Larger y = lower.
$pts = @(
  [System.Drawing.PointF]::new(210, 380),   # top-left start (high)
  [System.Drawing.PointF]::new(430, 760),   # first valley (round bottom, end of the long slope)
  [System.Drawing.PointF]::new(545, 400),   # middle peak (round top)
  [System.Drawing.PointF]::new(730, 740),   # second valley
  [System.Drawing.PointF]::new(800, 470)    # short upturn on the right (lower than the middle peak, inside the canvas)
)

function New-WBitmap([int]$px, [System.Drawing.Color]$color) {
  $bmp = New-Object System.Drawing.Bitmap($px, $px, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)
  # Scale from 1000 logical units to px pixels
  $s = $px / 1000.0
  $scaled = $pts | ForEach-Object { [System.Drawing.PointF]::new($_.X * $s, $_.Y * $s) }
  # Stroke width is about 19% of the icon, round caps and joins (leaves a margin so nothing is cut off)
  $penW = [float]($px * 0.19)
  $pen = New-Object System.Drawing.Pen($color, $penW)
  $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $g.DrawLines($pen, [System.Drawing.PointF[]]$scaled)
  $pen.Dispose(); $g.Dispose()
  return $bmp
}

# Dark colour (near black, as in the reference image). Most trays/taskbars are light, so dark is clearest.
$col = [System.Drawing.Color]::FromArgb(255, 17, 17, 17)

# Render each size to PNG bytes (modern .ico files can embed PNG: smallest for large sizes, no colour depth issues).
$pngs = @()
foreach ($px in $sizes) {
  $bmp = New-WBitmap $px $col
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $pngs += ,($ms.ToArray())
  $bmp.Dispose(); $ms.Dispose()
}

# ── Write the .ico container by hand ──
# ICONDIR(6) + N × ICONDIRENTRY(16) + each PNG's data.
$fs = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter($fs)
$bw.Write([uint16]0)      # reserved
$bw.Write([uint16]1)      # type = 1 (icon)
$bw.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $px = $sizes[$i]
  $len = $pngs[$i].Length
  $bw.Write([byte]($(if ($px -ge 256) { 0 } else { $px })))  # width (0 = 256)
  $bw.Write([byte]($(if ($px -ge 256) { 0 } else { $px })))  # height
  $bw.Write([byte]0)       # color count
  $bw.Write([byte]0)       # reserved
  $bw.Write([uint16]1)     # color planes
  $bw.Write([uint16]32)    # bits per pixel
  $bw.Write([uint32]$len)  # bytes of image data
  $bw.Write([uint32]$offset)
  $offset += $len
}
foreach ($png in $pngs) { $bw.Write($png) }
$bw.Flush()
[System.IO.File]::WriteAllBytes($OutIco, $fs.ToArray())
$bw.Dispose(); $fs.Dispose()

# Check: load it again to confirm it is a valid .ico.
$check = New-Object System.Drawing.Icon($OutIco)
Write-Host ("Created " + $OutIco + " (" + $sizes.Count + " sizes, " + (Get-Item $OutIco).Length + " bytes, loads OK: " + $check.Width + "x" + $check.Height + ")")
$check.Dispose()

