. "$PSScriptRoot\common.ps1"
$admin = Test-Admin
$ssd = @(Get-PhysicalDisk -ErrorAction SilentlyContinue | ForEach-Object {
  $c = $null; if ($admin) { $c = $_ | Get-StorageReliabilityCounter -ErrorAction SilentlyContinue }
  [pscustomobject]@{ name = $_.FriendlyName; media = "$($_.MediaType)"; size = [int64]$_.Size; health = "$($_.HealthStatus)"
    wear = $c.Wear; temp = $c.Temperature; tempMax = $c.TemperatureMax; hours = $c.PowerOnHours; readErr = $c.ReadErrorsUncorrected; writeErr = $c.WriteErrorsUncorrected }
})
$gpu = @()
try { $gpu = @(& nvidia-smi --query-gpu=name,temperature.gpu --format=csv,noheader 2>$null | ForEach-Object { $p = $_ -split ',\s*'; if ($p[1] -match '^\d+$') { [pscustomobject]@{ name = $p[0]; temp = [int]$p[1] } } }) } catch {}
# Many laptops report a fixed 25 C here, so values that low are treated as "no sensor".
$zones = @(Get-CimInstance Win32_PerfFormattedData_Counters_ThermalZoneInformation -ErrorAction SilentlyContinue | Where-Object { $_.HighPrecisionTemperature -gt 3032 -and $_.HighPrecisionTemperature -lt 3932 } |
  ForEach-Object { [pscustomobject]@{ name = $_.Name; temp = [math]::Round($_.HighPrecisionTemperature / 10 - 273.15) } })
$bat = $null
$f = Join-Path $env:TEMP "ld_battery_$PID.xml"
try {
  powercfg /batteryreport /xml /output $f 2>&1 | Out-Null
  if (Test-Path $f) {
    [xml]$x = Get-Content $f -Raw
    $b = @($x.BatteryReport.Batteries.Battery)[0]
    if ($b) {
      $s = Get-CimInstance -Namespace root\wmi -ClassName BatteryStatus -ErrorAction SilentlyContinue | Select-Object -First 1
      $hist = @($x.BatteryReport.History.HistoryEntry | Where-Object { $_.FullChargeCapacity } | ForEach-Object {
        $h = 0; try { $h = [Xml.XmlConvert]::ToTimeSpan($_.ActiveDcTime).TotalHours } catch {}
        [pscustomobject]@{ d = "$($_.LocalStartDate)".Substring(0, 10); full = [int64]$_.FullChargeCapacity; mwh = [int64]$_.ActiveDcEnergy; h = [math]::Round($h, 2) }
      })
      $bat = [pscustomobject]@{ design = [int64]$b.DesignCapacity; full = [int64]$b.FullChargeCapacity; cycles = [int64]$b.CycleCount
        remaining = $s.RemainingCapacity; discharge = $s.DischargeRate; charge = $s.ChargeRate; plugged = $s.PowerOnline; history = $hist }
    }
  }
} catch {} finally { Remove-Item $f -ErrorAction SilentlyContinue }
Out-Json ([pscustomobject]@{ admin = $admin; ssd = $ssd; gpu = $gpu; zones = $zones; battery = $bat })
