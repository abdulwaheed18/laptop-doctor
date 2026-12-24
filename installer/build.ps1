# Builds dist\LaptopDoctor-Setup.exe with the C# compiler that is part of Windows. Needs Node.js on this PC,
# because its node.exe goes into the installer.   Usage:  powershell -ExecutionPolicy Bypass -File installer\build.ps1
param([string]$Version = '1.1.0')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot; $dist = Join-Path $root 'dist'; $stage = Join-Path $dist 'stage'
$csc = "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe"; if (-not (Test-Path $csc)) { throw 'The .NET Framework C# compiler was not found.' }
$node = (Get-Command node.exe).Source
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force "$stage\app" | Out-Null

# Icon: gradient square with a plus, stored as PNG inside an .ico file
Add-Type -AssemblyName System.Drawing
$bmp = New-Object Drawing.Bitmap 256, 256; $g = [Drawing.Graphics]::FromImage($bmp); $g.SmoothingMode = 'AntiAlias'
$path = New-Object Drawing.Drawing2D.GraphicsPath; foreach ($c in @(8, 8, 180), @(168, 8, 270), @(168, 168, 0), @(8, 168, 90)) { $path.AddArc($c[0], $c[1], 80, 80, $c[2], 90) }; $path.CloseFigure()
$g.FillPath((New-Object Drawing.Drawing2D.LinearGradientBrush (New-Object Drawing.Point 0, 0), (New-Object Drawing.Point 256, 256), ([Drawing.Color]::FromArgb(70, 200, 255)), ([Drawing.Color]::FromArgb(130, 80, 250))), $path)
$g.FillRectangle([Drawing.Brushes]::White, 112, 64, 32, 128); $g.FillRectangle([Drawing.Brushes]::White, 64, 112, 128, 32); $g.Dispose()
$ms = New-Object IO.MemoryStream; $bmp.Save($ms, [Drawing.Imaging.ImageFormat]::Png); $png = $ms.ToArray(); $ico = "$dist\icon.ico"
[IO.File]::WriteAllBytes($ico, [byte[]](@(0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 32, 0) + [BitConverter]::GetBytes([int]$png.Length) + [BitConverter]::GetBytes([int]22) + $png))

$ver = "$dist\version.cs"; Set-Content $ver "[assembly: System.Reflection.AssemblyVersion(`"$Version.0`")] [assembly: System.Reflection.AssemblyFileVersion(`"$Version`")]"
function Invoke-Csc { & $csc /nologo /target:winexe /optimize+ /codepage:65001 "/win32icon:$ico" /r:System.Windows.Forms.dll /r:System.Drawing.dll @args; if ($LASTEXITCODE) { throw 'Compile failed' } }
Invoke-Csc "/out:$stage\LaptopDoctor.exe" "$PSScriptRoot\Tray.cs" $ver

Copy-Item $node "$stage\node.exe"
foreach ($x in 'server.js', 'lib', 'ps', 'public', 'README.md', 'LICENSE') { Copy-Item (Join-Path $root $x) "$stage\app" -Recurse }
$lic = Join-Path (Split-Path $node) 'LICENSE'; if (-not (Test-Path $lic)) { $lic = "$PSScriptRoot\node-LICENSE.txt" }
if (Test-Path $lic) { Copy-Item $lic "$stage\node-LICENSE.txt" }
else {
  Set-Content "$stage\node-LICENSE.txt" 'This folder includes Node.js. Its licence: https://github.com/nodejs/node/blob/main/LICENSE'
  Write-Warning "Before sharing the installer, save the text of https://github.com/nodejs/node/blob/main/LICENSE as installer\node-LICENSE.txt and build again."
}

Add-Type -AssemblyName System.IO.Compression.FileSystem; $zip = "$dist\payload.zip"; if (Test-Path $zip) { Remove-Item $zip }
[IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip)
Invoke-Csc "/out:$dist\LaptopDoctor-Setup.exe" /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll "/resource:$zip,payload.zip" "$PSScriptRoot\Setup.cs" $ver
Remove-Item $stage -Recurse -Force; Remove-Item $zip, $ico, $ver
$f = Get-Item "$dist\LaptopDoctor-Setup.exe"; "Built $($f.FullName) ($([math]::Round($f.Length / 1MB)) MB)"; "SHA-256 $((Get-FileHash $f).Hash)"
