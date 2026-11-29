#requires -Version 5.1
<# Uninstall only a previously absent, task-owned per-user QA installation.
NSIS normally relaunches its uninstaller from TEMP: waiting on that launcher
is not waiting on cleanup. Copy it outside INSTDIR and pass _?= last, as the
locked electron-builder uninstallOldVersion implementation does. #>
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$QaRoot)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$QaRoot = [IO.Path]::GetFullPath($QaRoot).TrimEnd('\')
$local = [IO.Path]::GetFullPath($env:LOCALAPPDATA).TrimEnd('\')
if ((Split-Path $QaRoot -Parent) -ine $local -or (Split-Path $QaRoot -Leaf) -notlike 'DARSHAN-TDQA-*') { throw 'Expected an owned QA root under current user LOCALAPPDATA' }
function Assert-PlainPath([string]$Path) {
  for ($p=[IO.Path]::GetFullPath($Path); $p; $p=Split-Path $p -Parent) {
    if ((Test-Path -LiteralPath $p) -and ((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Linked path refused: $p" }
  }
}
Assert-PlainPath $QaRoot
$owner = [IO.File]::ReadAllText((Join-Path $QaRoot 'ownership.json')) | ConvertFrom-Json
$program = Join-Path $local 'Programs\darshan-player'
if ($owner.Root -ine $QaRoot -or $owner.Sid -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -or $owner.Purpose -ne 'uninstall-only-recheck' -or !$owner.InitialProgramDirectoryAbsent -or !$owner.InitialUninstallRegistrationAbsent -or $owner.ProgramDirectory -ine $program) { throw 'Ownership baseline mismatch; installation preserved' }
Assert-PlainPath $program
$exe = Join-Path $program 'DARSHAN-Player.exe'
$uninstaller = Join-Path $program 'Uninstall DARSHAN-Player.exe'
$key = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\c20b989b-ef2d-54a9-92a4-1e90b8a6cdad'
$registration = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($key)
if (!$registration) { throw 'Expected owned uninstall registration' }
try { if ($registration.GetValue('UninstallString') -cne ('"'+$uninstaller+'" /currentuser')) { throw 'Registered uninstaller mismatch' } } finally { $registration.Dispose() }
if ((Get-FileHash -LiteralPath $exe).Hash -ine $owner.ExeSha256 -or (Get-FileHash -LiteralPath (Join-Path $program 'resources\app.asar')).Hash -ine $owner.AsarSha256) { throw 'Installed candidate changed; preserved' }
if (@(Get-Process -Name 'DARSHAN-Player' -ErrorAction SilentlyContinue).Count) { throw 'Close the QA player before uninstalling' }
$runner = Join-Path $QaRoot 'uninstall-runner.exe'
if (Test-Path -LiteralPath $runner) { throw 'Existing runner preserved' }
$hash = (Get-FileHash -LiteralPath $uninstaller).Hash
[IO.File]::Copy($uninstaller,$runner,$false)
if ((Get-FileHash -LiteralPath $runner).Hash -ne $hash) { throw 'Uninstaller copy mismatch' }
if (!('DarshanQaUninstallExit' -as [type])) {
  Add-Type 'using System; using System.Runtime.InteropServices; public static class DarshanQaUninstallExit { [DllImport("kernel32.dll")] public static extern bool GetExitCodeProcess(IntPtr h,out uint c); }'
}
# Do not quote _?= or append arguments after it: NSIS consumes the remaining
# command line as INSTDIR, including spaces. Do not request app-data deletion.
$arguments = '/currentuser /S _?=' + $program
$started = [DateTime]::UtcNow
$p = Start-Process -FilePath $runner -ArgumentList $arguments -WorkingDirectory $QaRoot -PassThru
$handle = $p.Handle
if (!$p.WaitForExit(120000)) { throw 'Uninstaller still running; preserve QA root and process for diagnosis' }
[uint32]$exit = 0
if (![DarshanQaUninstallExit]::GetExitCodeProcess($handle,[ref]$exit) -or $exit -ne 0) { throw ('Uninstall failed: '+$exit) }
$p.Dispose()
# Check completion, not merely disappearance of the first file removed.
$registration = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($key)
$registered = $null -ne $registration
if ($registration) { $registration.Dispose() }
if ((Test-Path -LiteralPath $exe) -or $registered) { throw 'Uninstall incomplete; preserve evidence, do not manually mask remaining entries' }
if ((Get-FileHash -LiteralPath $runner).Hash -ne $hash) { throw 'Runner changed; preserved' }
Remove-Item -LiteralPath $runner
$result = [ordered]@{ Status='PASS'; ExitCode=$exit; StartedUtc=$started.ToString('o'); EndedUtc=[DateTime]::UtcNow.ToString('o'); InstallDirectory=$program; UninstallerSha256=$hash; SynchronousArguments=$arguments; ExecutableAbsent=$true; UninstallRegistrationAbsent=$true; AppDataDeletionRequested=$false }
[IO.File]::WriteAllText((Join-Path $QaRoot 'uninstall-result.json'),($result|ConvertTo-Json -Depth 3))
$result | ConvertTo-Json -Depth 3
