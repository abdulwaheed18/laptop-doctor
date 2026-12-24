. "$PSScriptRoot\common.ps1"
switch ($A.part) {
  'drivers' {
    $b = Get-CimInstance Win32_BIOS
    $cs = Get-CimInstance Win32_ComputerSystem
    $drv = @(Get-CimInstance Win32_PnPSignedDriver | Where-Object { $_.DeviceName } | ForEach-Object {
      $d = ''; if ($_.DriverDate) { $d = $_.DriverDate.ToString('yyyy-MM-dd') }
      [pscustomobject]@{ device = $_.DeviceName; cls = "$($_.DeviceClass)"; provider = "$($_.DriverProviderName)"; version = "$($_.DriverVersion)"; date = $d; inf = "$($_.InfName)" }
    })
    $bd = ''; if ($b.ReleaseDate) { $bd = $b.ReleaseDate.ToString('yyyy-MM-dd') }
    Out-Json ([pscustomobject]@{
      drivers = $drv
      bios = [pscustomobject]@{ version = "$($b.SMBIOSBIOSVersion)"; date = $bd; tag = "$($b.SerialNumber)".Trim(); maker = "$($cs.Manufacturer)"; model = "$($cs.Model)" }
    })
  }
  'wu' {
    $s = New-Object -ComObject Microsoft.Update.Session
    $q = $s.CreateUpdateSearcher(); $q.Online = $true
    $r = $q.Search("IsInstalled=0 and IsHidden=0")
    $u = @(foreach ($x in $r.Updates) {
      $vd = ''; try { if ($x.DriverVerDate) { $vd = ([datetime]$x.DriverVerDate).ToString('yyyy-MM-dd') } } catch {}
      [pscustomobject]@{ type = [int]$x.Type; title = "$($x.Title)"; model = "$($x.DriverModel)"; maker = "$($x.DriverManufacturer)"; cls = "$($x.DriverClass)"
        verDate = $vd; size = [int64]$x.MaxDownloadSize; kb = (@($x.KBArticleIDs) -join ',') }
    })
    Out-Json ([pscustomobject]@{ updates = $u })
  }
  default { Out-Json ([pscustomobject]@{ error = 'unknown part' }) }
}
