. "$PSScriptRoot\common.ps1"
$ErrorActionPreference = 'Stop'
try { (Get-Process -Id $PID).PriorityClass = 'BelowNormal' } catch {}
Add-Type -Path "$PSScriptRoot\photos.cs" -ReferencedAssemblies PresentationCore, WindowsBase, System.Xaml, System.Core
[LaptopDoctor.Photos]::Run([string]$A.root, [int]$A.limit, [string]$A.cache, [string]$A.out, [string]$A.thumbs)
