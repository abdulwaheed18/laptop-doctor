. "$PSScriptRoot\common.ps1"
$os  = Get-CimInstance Win32_OperatingSystem
$cs  = Get-CimInstance Win32_ComputerSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1

$disks = @(Get-PhysicalDisk -ErrorAction SilentlyContinue | ForEach-Object {
  [pscustomobject]@{ name = $_.FriendlyName; media = "$($_.MediaType)"; bus = "$($_.BusType)"; size = [int64]$_.Size; health = "$($_.HealthStatus)" }
})
$vols = @(Get-Volume -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter -and "$($_.DriveType)" -eq 'Fixed' -and $_.Size -gt 0 } | Sort-Object DriveLetter | ForEach-Object {
  [pscustomobject]@{ letter = "$($_.DriveLetter)"; label = $_.FileSystemLabel; size = [int64]$_.Size; free = [int64]$_.SizeRemaining; fs = "$($_.FileSystem)" }
})
$pf = @(Get-CimInstance Win32_PageFileUsage -ErrorAction SilentlyContinue | ForEach-Object {
  [pscustomobject]@{ name = $_.Name; allocMB = $_.AllocatedBaseSize; curMB = $_.CurrentUsage; peakMB = $_.PeakUsage }
})
$mods = @(Get-CimInstance Win32_PhysicalMemory -ErrorAction SilentlyContinue | ForEach-Object {
  [pscustomobject]@{ cap = [int64]$_.Capacity; speed = $_.Speed; slot = $_.DeviceLocator }
})
$arr = Get-CimInstance Win32_PhysicalMemoryArray -ErrorAction SilentlyContinue | Select-Object -First 1
$maxKB = 0; if ($arr) { $maxKB = [int64]$arr.MaxCapacityEx; if (-not $maxKB) { $maxKB = [int64]$arr.MaxCapacity } }
$slots = 0; if ($arr) { $slots = $arr.MemoryDevices }

$plan = ((powercfg /getactivescheme) -join ' ') -replace '^.*\(([^)]*)\).*$', '$1'
$hib = 0
try { $hib = (([IO.DirectoryInfo]"$env:SystemDrive\").GetFiles('hiberfil.sys') | Select-Object -First 1).Length } catch {}

$batt = $null
try {
  $b = Get-CimInstance Win32_Battery -ErrorAction Stop | Select-Object -First 1
  if ($b) {
    $full = (Get-CimInstance -Namespace root\wmi -ClassName BatteryFullChargedCapacity -ErrorAction SilentlyContinue | Select-Object -First 1).FullChargedCapacity
    $des  = (Get-CimInstance -Namespace root\wmi -ClassName BatteryStaticData -ErrorAction SilentlyContinue | Select-Object -First 1).DesignedCapacity
    $batt = [pscustomobject]@{ charge = $b.EstimatedChargeRemaining; status = $b.BatteryStatus; full = $full; design = $des }
  }
} catch {}

Out-Json ([pscustomobject]@{
  model = "$($cs.Manufacturer) $($cs.Model)".Trim()
  os = "$($os.Caption)".Trim(); build = $os.BuildNumber
  cpu = "$($cpu.Name)".Trim(); cores = $cpu.NumberOfCores; threads = $cpu.NumberOfLogicalProcessors; maxMHz = $cpu.MaxClockSpeed
  ramTotal = [int64]$cs.TotalPhysicalMemory
  commitTotalKB = [int64]$os.TotalVirtualMemorySize; commitFreeKB = [int64]$os.FreeVirtualMemory
  disks = $disks; volumes = $vols; pagefile = $pf
  memModules = $mods; maxMemKB = $maxKB; memSlots = $slots
  powerPlan = $plan; hiberfil = [int64]$hib; battery = $batt
  admin = (Test-Admin)
})
