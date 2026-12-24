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
      Start-Process -FilePath $A.node -ArgumentList @("`"$($A.script)`"", '--elevated') -WorkingDirectory $A.cwd -Verb RunAs -ErrorAction Stop
      $res.done++
    }
    default { Add-Fail "Unknown operation: $($A.op)" }
  }
} catch { Add-Fail $_.Exception.Message }
Out-Json ([pscustomobject]$res)
