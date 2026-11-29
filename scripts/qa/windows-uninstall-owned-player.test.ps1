#requires -Version 5.1
# Native affected integration check. Caller installs the retained candidate into
# a clean, ownership-recorded user profile; no backend, build or fleet required.
param([Parameter(Mandatory=$true)][string]$QaRoot)
$ErrorActionPreference='Stop'
$profile=Join-Path $env:APPDATA 'darshan-player'
$marker=Join-Path $profile 'uninstall-qa-identity-sentinel.txt'
if (!(Test-Path -LiteralPath $marker)) { throw 'Expected owned data-preservation sentinel' }
$before=(Get-FileHash -LiteralPath $marker).Hash
& (Join-Path $PSScriptRoot 'windows-uninstall-owned-player.ps1') -QaRoot $QaRoot
if ((Get-FileHash -LiteralPath $marker).Hash -ne $before) { throw 'Uninstall altered retained application data' }
$program=Join-Path $env:LOCALAPPDATA 'Programs\darshan-player'
$shell=New-Object -ComObject WScript.Shell
$remaining=@()
foreach($dir in @([Environment]::GetFolderPath('Desktop'),(Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'))) {
  foreach($link in @(Get-ChildItem -LiteralPath $dir -Filter '*DARSHAN*.lnk' -Recurse -File -ErrorAction SilentlyContinue)) {
    $target=[string]$shell.CreateShortcut($link.FullName).TargetPath
    if ($target -ieq (Join-Path $program 'DARSHAN-Player.exe')) { $remaining += [string]$link.FullName }
  }
}
if ($remaining.Count) { throw 'Owned shortcuts remain after synchronous uninstall' }
$r=[ordered]@{Status='PASS'; NativeSynchronousUninstall=$true; ShortcutsAbsent=$true; IdentitySentinelUnchanged=$true; ManualRegistryOrShortcutDeletion=$false}
[IO.File]::WriteAllText((Join-Path $QaRoot 'uninstall-test-result.json'),($r|ConvertTo-Json -Depth 3));$r|ConvertTo-Json -Depth 3
