. "$PSScriptRoot\common.ps1"
$res = @{ ok = $true; errors = @(); done = 0 }
function Add-Fail($m) { $res.ok = $false; $res.errors += [string]$m }
try {
  switch ($A.op) {
    'kill' {
      foreach ($id in @($A.ids)) {
        try { Stop-Process -Id ([int]$id) -Force -ErrorAction Stop; $res.done++ } catch { Add-Fail "PID ${id}: $($_.Exception.Message)" }
      }
    }
    'startup' {
      $k = "$($A.aroot)\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\$($A.asub)"
      if (-not (Test-Path -LiteralPath $k)) { New-Item -Path $k -Force -ErrorAction Stop | Out-Null }
      $b = New-Object byte[] 12
      if ($A.enable) { $b[0] = 2 } else {
        $b[0] = 3
        $ft = [BitConverter]::GetBytes([DateTime]::Now.ToFileTime()); [Array]::Copy($ft, 0, $b, 4, 8)
      }
      Set-ItemProperty -LiteralPath $k -Name $A.name -Value $b -Type Binary -ErrorAction Stop
      $res.done++
    }
    'service' {
      Set-Service -Name $A.name -StartupType Manual -ErrorAction Stop
      if ($A.stop) { Stop-Service -Name $A.name -Force -ErrorAction SilentlyContinue }
      $res.done++
    }
    'recycle' {
      Add-Type -AssemblyName Microsoft.VisualBasic
      foreach ($p in @($A.paths)) {
        try {
          if (Test-Path -LiteralPath $p -PathType Container) {
            [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)
          } elseif (Test-Path -LiteralPath $p) {
            [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)
          } else { throw 'Not found' }
          $res.done++
        } catch { Add-Fail "${p}: $($_.Exception.Message)" }
      }
    }
    'uninstall' {
      $cmd = [string]$A.command
      if ($A.msi -and $cmd -match '\{[0-9A-Fa-f-]{36}\}') {
        Start-Process -FilePath 'msiexec.exe' -ArgumentList "/x $($matches[0])" -ErrorAction Stop
      } else {
        if ($cmd -match '^\s*"([^"]+)"\s*(.*)$') { $exe = $matches[1]; $arg = $matches[2] }
        elseif ($cmd -match '^\s*(.+?\.exe)\s*(.*)$') { $exe = $matches[1]; $arg = $matches[2] }
        else { $exe = $cmd.Trim(); $arg = '' }
        if ($arg) { Start-Process -FilePath $exe -ArgumentList $arg -ErrorAction Stop } else { Start-Process -FilePath $exe -ErrorAction Stop }
      }
      $res.done++
    }
    'wslUnregister' {
      $o = wsl.exe --unregister $A.name 2>&1
      if ($LASTEXITCODE -ne 0) { Add-Fail ((($o | Out-String) -replace "`0", '').Trim()) } else { $res.done++ }
    }
    'restorePoint' {
      Checkpoint-Computer -Description 'Before driver/app updates (Laptop Doctor)' -RestorePointType MODIFY_SETTINGS -ErrorAction Stop -WarningVariable w
      if ($w) { Add-Fail (($w | Out-String).Trim()) } else { $res.done++ }
    }
    'serviceAuto' { Set-Service -Name $A.name -StartupType Automatic -ErrorAction Stop; Start-Service -Name $A.name -ErrorAction SilentlyContinue; $res.done++ }
    'hibernateOn' {
      $o = powercfg /hibernate on 2>&1
      if ($LASTEXITCODE -ne 0) { Add-Fail (($o | Out-String).Trim()) } else { $res.done++ }
    }
    'defenderRemove' { Remove-MpPreference -ExclusionPath @($A.paths) -ErrorAction Stop; $res.done++ }
    'restore' {
      # Each recycled item is a $R file plus a $I file that stores the original path.
      $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
      foreach ($g in @($A.paths) | Group-Object { [IO.Path]::GetPathRoot($_) }) {
        $found = @{}
        Get-ChildItem -LiteralPath (Join-Path $g.Name "`$Recycle.Bin\$sid") -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name.StartsWith('$I') } | ForEach-Object {
          try {
            $b = [IO.File]::ReadAllBytes($_.FullName); $off = 24; if ([BitConverter]::ToInt64($b, 0) -eq 2) { $off = 28 }
            $o = [Text.Encoding]::Unicode.GetString($b, $off, $b.Length - $off).Split([char]0)[0]; $t = [BitConverter]::ToInt64($b, 16)
            if (-not $found[$o] -or $found[$o].t -lt $t) { $found[$o] = @{ t = $t; i = $_.FullName } }
          } catch {}
        }
        foreach ($p in $g.Group) {
          try {
            $f = $found[$p]; if (-not $f) { throw 'No longer in the Recycle Bin' }
            if (Test-Path -LiteralPath $p) { throw 'Something with this name exists there now, so it was not overwritten' }
            $r = Join-Path ([IO.Path]::GetDirectoryName($f.i)) ('$R' + [IO.Path]::GetFileName($f.i).Substring(2))
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($p)) | Out-Null
            if ([IO.Directory]::Exists($r)) { [IO.Directory]::Move($r, $p) } elseif ([IO.File]::Exists($r)) { [IO.File]::Move($r, $p) } else { throw 'No longer in the Recycle Bin' }
            [IO.File]::Delete($f.i); $res.done++
          } catch { Add-Fail "${p}: $($_.Exception.Message)" }
        }
      }
    }
    'toast' {
      $id = 'LaptopDoctor'; $k = "HKCU:\Software\Classes\AppUserModelId\$id"
      if (-not (Test-Path $k)) { New-Item -Path $k -Force | Out-Null }
      Set-ItemProperty -Path $k -Name DisplayName -Value 'Laptop Doctor'
      [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
      [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime] | Out-Null
      $e = { param($s) [Security.SecurityElement]::Escape([string]$s) }
      $d = New-Object Windows.Data.Xml.Dom.XmlDocument
      $d.LoadXml("<toast><visual><binding template='ToastGeneric'><text>$(& $e $A.title)</text><text>$(& $e $A.body)</text></binding></visual></toast>")
      $n = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($id)
      $n.Show((New-Object Windows.UI.Notifications.ToastNotification $d)); $res.done++; $res.setting = "$($n.Setting)"
      Start-Sleep -Milliseconds 600
    }
    'scheduleGet' {
      $t = Get-ScheduledTask -TaskName $A.task -ErrorAction SilentlyContinue
      $res.on = [bool]$t; $res.command = ''
      if ($t) { $res.command = "$($t.Actions[0].Arguments)"; $i = $t | Get-ScheduledTaskInfo; if ($i.NextRunTime) { $res.next = $i.NextRunTime.ToString('s') }; $res.lastResult = $i.LastTaskResult }
    }
    'scheduleOn' {
      $act = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" -Argument "--headless `"$($A.node)`" `"$($A.script)`" --check"
      $tr = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Hours ([int]$A.hours))
      $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -Priority 8
      Register-ScheduledTask -TaskName $A.task -Description 'Laptop Doctor: checks disk space, memory and hardware, then shows a notification if something needs attention.' -Action $act -Trigger $tr -Settings $set -Force -ErrorAction Stop | Out-Null
      $res.done++
    }
    'scheduleOff' { Unregister-ScheduledTask -TaskName $A.task -Confirm:$false -ErrorAction Stop; $res.done++ }
    'emptyRecycle' { Clear-RecycleBin -Force -ErrorAction SilentlyContinue; $res.done++ }
    'hibernateOff' {
      $o = powercfg /hibernate off 2>&1
      if ($LASTEXITCODE -ne 0) { Add-Fail (($o | Out-String).Trim()) } else { $res.done++ }
    }
    'defenderList' {
      $p = Get-MpPreference -ErrorAction Stop
      $res.exclusions = @($p.ExclusionPath)
    }
    'defenderAdd' { Add-MpPreference -ExclusionPath @($A.paths) -ErrorAction Stop; $res.done++ }
    'retrim' {
      foreach ($l in @($A.letters)) {
        try { Optimize-Volume -DriveLetter $l -ReTrim -ErrorAction Stop | Out-Null; $res.done++ } catch { Add-Fail "${l}: $($_.Exception.Message)" }
      }
    }
    'elevate' {
      Start-Process -FilePath $A.node -ArgumentList (@("`"$($A.script)`"", '--elevated') + @($A.extra | Where-Object { $_ })) -WorkingDirectory $A.cwd -Verb RunAs -WindowStyle $(if ($A.hidden) { 'Hidden' } else { 'Normal' }) -ErrorAction Stop
      $res.done++
    }
    default { Add-Fail "Unknown operation: $($A.op)" }
  }
} catch { Add-Fail $_.Exception.Message }
Out-Json ([pscustomobject]$res)
