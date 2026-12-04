# Generates the local brand assets from the two approved logo files (Batch 2, modification 1).
#
#   powershell -File scripts/generate-brand-assets.ps1 [-SourceDir <folder>]
#
# The approved sources are logo-icon.jpg (square) and logo-full.jpg (horizontal). When -SourceDir is not
# given the script looks for a folder named AIDP-Logos (or the misspelt AIDB-Logos that the project owner's desktop
# currently has) on the Windows desktop, resolved through the shell so a redirected or OneDrive desktop works and no
# user name is assumed.
#
# Output (all local, nothing is downloaded):
#   src/assets/brand/logo-full.jpg          the horizontal logo, byte-for-byte the approved file
#   src/assets/brand/logo-icon.png          the square logo, 256 px (compact UI: collapsed sidebar, station)
#   public/icons/*.png, public/favicon.ico  favicon, PWA and Apple touch icons
# The artwork is only ever SCALED uniformly (never stretched or recoloured); the maskable icon adds padding of the
# logo's own background colour so launchers that crop to a circle do not cut the artwork.
param([string]$SourceDir = '')

Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

function Resolve-SourceDir {
  if ($SourceDir -ne '') { return $SourceDir }
  $desktop = [Environment]::GetFolderPath('DesktopDirectory')
  foreach ($name in 'AIDP-Logos', 'AIDB-Logos') {
    $candidate = Join-Path $desktop $name
    if (Test-Path $candidate) { return $candidate }
  }
  throw "No AIDP-Logos folder on the desktop ($desktop)."
}

function Find-Logo([string]$dir, [string]$stem) {
  # Tolerates stray whitespace in the file name ("logo-icon .jpg").
  $file = Get-ChildItem $dir -File | Where-Object { ($_.BaseName -replace '\s', '') -eq $stem -and $_.Extension -match '^\.jpe?g$' } | Select-Object -First 1
  if (-not $file) { return $null }
  return $file.FullName
}

function Save-Scaled($source, [int]$size, [string]$path, [double]$padding = 0.0) {
  $bitmap = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $graphics.Clear($background)
  $inner = [int][Math]::Round($size * (1 - 2 * $padding))
  $offset = [int][Math]::Round(($size - $inner) / 2)
  $graphics.DrawImage($source, $offset, $offset, $inner, $inner)
  $graphics.Dispose()
  New-Item -ItemType Directory -Force (Split-Path $path) | Out-Null
  $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $bitmap.Dispose()
}

$dir = Resolve-SourceDir
Write-Host "Logo folder: $dir"
$iconPath = Find-Logo $dir 'logo-icon'
$fullPath = Find-Logo $dir 'logo-full'
if (-not $iconPath) { Write-Warning 'MISSING: logo-icon.jpg (square logo). Compact branding was not generated.' }
if (-not $fullPath) { Write-Warning 'MISSING: logo-full.jpg (horizontal logo). Full branding was not copied.' }

if ($fullPath) {
  New-Item -ItemType Directory -Force (Join-Path $root 'src/assets/brand') | Out-Null
  Copy-Item $fullPath (Join-Path $root 'src/assets/brand/logo-full.jpg') -Force
}

if ($iconPath) {
  $source = [System.Drawing.Image]::FromFile($iconPath)
  if ($source.Width -ne $source.Height) { throw 'The square logo is not square.' }
  $probe = New-Object System.Drawing.Bitmap $source
  $background = $probe.GetPixel(2, 2)   # the logo's own paper colour (#f7f7f7)
  $probe.Dispose()

  Save-Scaled $source 256 (Join-Path $root 'src/assets/brand/logo-icon.png')
  $icons = Join-Path $root 'public/icons'
  Save-Scaled $source 16 (Join-Path $icons 'favicon-16.png')
  Save-Scaled $source 32 (Join-Path $icons 'favicon-32.png')
  Save-Scaled $source 48 (Join-Path $icons 'favicon-48.png')
  Save-Scaled $source 180 (Join-Path $icons 'apple-touch-icon.png')
  Save-Scaled $source 192 (Join-Path $icons 'icon-192.png')
  Save-Scaled $source 512 (Join-Path $icons 'icon-512.png')
  Save-Scaled $source 512 (Join-Path $icons 'icon-maskable-512.png') 0.12

  # favicon.ico: three PNG payloads (16, 32, 48).
  $images = foreach ($size in 16, 32, 48) { , [System.IO.File]::ReadAllBytes((Join-Path $icons "favicon-$size.png")) }
  $stream = New-Object System.IO.MemoryStream
  $writer = New-Object System.IO.BinaryWriter $stream
  $writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]$images.Count)
  $offset = 6 + 16 * $images.Count
  $sizes = 16, 32, 48
  for ($i = 0; $i -lt $images.Count; $i++) {
    $writer.Write([byte]$sizes[$i]); $writer.Write([byte]$sizes[$i]); $writer.Write([byte]0); $writer.Write([byte]0)
    $writer.Write([uint16]1); $writer.Write([uint16]32); $writer.Write([uint32]$images[$i].Length); $writer.Write([uint32]$offset)
    $offset += $images[$i].Length
  }
  foreach ($bytes in $images) { $writer.Write($bytes) }
  $writer.Flush()
  [System.IO.File]::WriteAllBytes((Join-Path $root 'public/favicon.ico'), $stream.ToArray())
  foreach ($size in 16, 48) { Remove-Item (Join-Path $icons "favicon-$size.png") }   # only 32 is linked from index.html
  $source.Dispose()
}
Write-Host 'Done.'
