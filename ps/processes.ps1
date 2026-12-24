. "$PSScriptRoot\common.ps1"
$list = foreach ($p in Get-Process) {
  $path = $null; $st = $null
  try { $path = $p.Path } catch {}
  try { if ($p.StartTime) { $st = $p.StartTime.ToString('o') } } catch {}
  [pscustomobject]@{
    id = $p.Id; name = $p.ProcessName; ws = [int64]$p.WorkingSet64; priv = [int64]$p.PrivateMemorySize64
    cpu = [double]$p.CPU; start = $st; path = $path; title = $p.MainWindowTitle
  }
}
Out-Json ([pscustomobject]@{ items = @($list) })
