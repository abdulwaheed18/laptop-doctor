. "$PSScriptRoot\common.ps1"
$keys = @(
  @{ p = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall';             scope = 'machine' },
  @{ p = 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'; scope = 'machine' },
  @{ p = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall';             scope = 'user' }
)
$apps = foreach ($k in $keys) {
  Get-ChildItem -LiteralPath $k.p -ErrorAction SilentlyContinue | ForEach-Object {
    $v = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue
    if (-not $v.DisplayName -or $v.SystemComponent -eq 1 -or $v.ParentKeyName -or "$($v.ReleaseType)" -match 'Update|Hotfix') { return }
    [pscustomobject]@{
      key = $_.Name; name = [string]$v.DisplayName; version = [string]$v.DisplayVersion; publisher = [string]$v.Publisher
      installDate = [string]$v.InstallDate; estKB = [int64]$v.EstimatedSize; location = [string]$v.InstallLocation
      icon = [string]$v.DisplayIcon; uninstall = [string]$v.UninstallString; msi = ($v.WindowsInstaller -eq 1); scope = $k.scope
    }
  }
}
$wsl = @(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss' -ErrorAction SilentlyContinue | ForEach-Object {
  $v = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue
  if ($v.DistributionName) { [pscustomobject]@{ name = [string]$v.DistributionName; base = [string]$v.BasePath } }
})
$admin = Test-Admin
$pf = @()
if ($admin) {
  $pf = @(Get-ChildItem "$env:SystemRoot\Prefetch" -Filter *.pf -ErrorAction SilentlyContinue | ForEach-Object {
    [pscustomobject]@{ exe = ($_.Name -replace '-[0-9A-Fa-f]{8}\.pf$', ''); t = $_.LastWriteTime.ToString('o') }
  })
}
Out-Json ([pscustomobject]@{ apps = @($apps); wsl = $wsl; prefetch = $pf; admin = $admin })
