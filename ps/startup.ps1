. "$PSScriptRoot\common.ps1"
function Get-Approved($root, $sub, $name) {
  $k = "$root\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\$sub"
  try { $v = (Get-ItemProperty -LiteralPath $k -Name $name -ErrorAction Stop).$name; return (($v[0] % 2) -eq 0) } catch { return $true }
}
$out = @()
$sources = @(
  @{ scope = 'user';    key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run';             aroot = 'HKCU:'; asub = 'Run' },
  @{ scope = 'machine'; key = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run';             aroot = 'HKLM:'; asub = 'Run' },
  @{ scope = 'machine'; key = 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'; aroot = 'HKLM:'; asub = 'Run32' }
)
foreach ($s in $sources) {
  $item = Get-Item -LiteralPath $s.key -ErrorAction SilentlyContinue
  if (-not $item) { continue }
  foreach ($n in $item.GetValueNames()) {
    if (-not $n) { continue }
    $out += [pscustomobject]@{ name = $n; command = [string]$item.GetValue($n); scope = $s.scope; type = 'registry'; aroot = $s.aroot; asub = $s.asub; enabled = (Get-Approved $s.aroot $s.asub $n) }
  }
}
$folders = @(
  @{ scope = 'user';    p = [Environment]::GetFolderPath('Startup');       aroot = 'HKCU:' },
  @{ scope = 'machine'; p = [Environment]::GetFolderPath('CommonStartup'); aroot = 'HKLM:' }
)
foreach ($f in $folders) {
  if ($f.p -and (Test-Path -LiteralPath $f.p)) {
    Get-ChildItem -LiteralPath $f.p -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'desktop.ini' } | ForEach-Object {
      $out += [pscustomobject]@{ name = $_.Name; command = $_.FullName; scope = $f.scope; type = 'folder'; aroot = $f.aroot; asub = 'StartupFolder'; enabled = (Get-Approved $f.aroot 'StartupFolder' $_.Name) }
    }
  }
}
$svc = @(Get-CimInstance Win32_Service -ErrorAction SilentlyContinue | Where-Object {
    $_.StartMode -eq 'Auto' -and $_.PathName -and $_.PathName -notmatch '\\Windows\\|Windows Defender|\\Microsoft\\Edge'
  } | ForEach-Object {
    [pscustomobject]@{ name = $_.Name; display = $_.DisplayName; state = $_.State; path = $_.PathName; mode = $_.StartMode }
  })
Out-Json ([pscustomobject]@{ items = @($out); services = $svc; admin = (Test-Admin) })
