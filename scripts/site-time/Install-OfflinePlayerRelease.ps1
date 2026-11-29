# One offline fresh/upgrade/repair entry point. Never downloads or changes machine time policy.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$ReleaseDirectory,[string]$BaseInstaller,[string]$InstallDirectory=(Join-Path $env:LOCALAPPDATA 'Programs\darshan-player'),[switch]$ClosePlayer,[switch]$Repair)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$ReleaseDirectory=[IO.Path]::GetFullPath($ReleaseDirectory);$manifest=Join-Path $ReleaseDirectory 'manifest.json';$patcher=Join-Path $ReleaseDirectory 'Apply-PlayerPatch.ps1';$m=[IO.File]::ReadAllText($manifest)|ConvertFrom-Json
if($m.schema_version -ne 1 -or $m.site_time_contract -ne 1 -or $m.asar_sha256 -notmatch '^[a-f0-9]{64}$' -or (Get-FileHash (Join-Path $ReleaseDirectory 'app.asar')).Hash -ine $m.asar_sha256){throw 'Offline release payload/manifest invalid'}
$exe=Join-Path $InstallDirectory 'DARSHAN-Player.exe'
if(!(Test-Path $exe)){
 if(Test-Path $InstallDirectory){if(@(Get-ChildItem $InstallDirectory -Force).Count){throw 'Unknown nonempty installation preserved'}}
 if(!$BaseInstaller -or (Get-FileHash $BaseInstaller).Hash -ine $m.base_installer_sha256){throw 'Approved retained offline base installer required for fresh installation'}
 $expected=Join-Path $env:LOCALAPPDATA 'Programs\darshan-player';if([IO.Path]::GetFullPath($InstallDirectory) -ine $expected){throw 'Fresh installer uses approved per-user installation path'}
 $p=Start-Process -FilePath $BaseInstaller -ArgumentList '/currentuser /S' -PassThru;if(!$p.WaitForExit(120000)){throw 'Base installer still running; retain staging and retry repair after it finishes'}
 if(!(Test-Path $exe)){throw 'Base installation failed; no patch activation'}
}
$action=if($Repair){'Repair'}else{'Apply'}
& $patcher -ManifestPath $manifest -InstallDirectory $InstallDirectory -Action $action -ClosePlayer:$ClosePlayer
# No implicit launch: normal user starts the exact patched player after verifying the result.
