$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$A = $null
if ($env:LD_ARGS) { $A = $env:LD_ARGS | ConvertFrom-Json }
function Test-Admin {
  ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}
function Out-Json($o) { $o | ConvertTo-Json -Depth 6 -Compress }
