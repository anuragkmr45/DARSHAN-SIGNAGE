#requires -Version 5.1
[CmdletBinding()]
param(
  [string]$ExePath=(Join-Path $env:LOCALAPPDATA 'Programs\darshan-player\DARSHAN-Player.exe'),
  [string]$EvidenceDirectory,
  [switch]$RequireNetwork
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
if(![Environment]::Is64BitOperatingSystem){throw 'A 64-bit Windows operating system is required.'}
$frameworkKey=$null;$frameworkRegistry=$null
try{
  $frameworkRegistry=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine,[Microsoft.Win32.RegistryView]::Registry64)
  $frameworkKey=$frameworkRegistry.OpenSubKey('SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full')
  if(!$frameworkKey -or [int]$frameworkKey.GetValue('Release',0) -lt 394802){throw '.NET Framework 4.6.2 or later (Release >= 394802) is required; player verification has not started.'}
}finally{if($frameworkKey){$frameworkKey.Dispose()};if($frameworkRegistry){$frameworkRegistry.Dispose()}}
$release=Get-Content (Join-Path $PSScriptRoot 'WINDOWS_RELEASE.json') -Raw|ConvertFrom-Json
if([string]$release.native_helper_sha256 -notmatch '^[a-fA-F0-9]{64}$'){throw 'Release must specify the native Windows cache read guard SHA-256.'}
$asar=Join-Path (Split-Path $ExePath -Parent) 'resources\app.asar'
if((Get-FileHash $ExePath -Algorithm SHA256).Hash -ine $release.exe_sha256 -or (Get-FileHash $asar -Algorithm SHA256).Hash -ine $release.asar_sha256){throw 'Installed EXE/ASAR differs from this release.'}
$nativeHelper=Join-Path (Split-Path $ExePath -Parent) 'resources\native\windows-cache-read-guard.exe'
$cursor=[IO.Path]::GetFullPath($nativeHelper)
while($cursor){
  if((Test-Path -LiteralPath $cursor) -and ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Linked native Windows cache read guard path refused; player verification has not started.'}
  $parent=Split-Path $cursor -Parent;if($parent -eq $cursor){break};$cursor=$parent
}
if(!(Test-Path -LiteralPath $nativeHelper -PathType Leaf) -or (Get-FileHash -LiteralPath $nativeHelper -Algorithm SHA256).Hash -ine $release.native_helper_sha256){throw 'Installed native Windows cache read guard differs from this release; player verification has not started.'}
if(!$EvidenceDirectory){$EvidenceDirectory=Join-Path $env:LOCALAPPDATA ('DARSHAN\Sites\'+$release.site+'\verification-'+[DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ'))}
[void](New-Item -ItemType Directory -Force -Path $EvidenceDirectory)
$output=Join-Path $EvidenceDirectory 'doctor.stdout.log';$errors=Join-Path $EvidenceDirectory 'doctor.stderr.log'
$p=Start-Process -FilePath $ExePath -ArgumentList '--doctor' -WorkingDirectory (Split-Path $ExePath -Parent) -Wait -PassThru -RedirectStandardOutput $output -RedirectStandardError $errors
if($p.ExitCode -ne 0){throw "Player doctor failed; inspect $EvidenceDirectory"}
$text=[IO.File]::ReadAllText($output)
$matches=[Regex]::Matches($text,'(?ms)^\{\r?\n\s+"timestamp".*?^\}')
if($matches.Count -ne 1){throw 'Expected one native doctor report; preserved raw output.'}
$report=$matches[0].Value|ConvertFrom-Json
$profileRoot=Join-Path $env:LOCALAPPDATA ('DARSHAN\Sites\'+$release.site)
if($report.paths.runtimeRoot -ine $profileRoot -or $report.config.configFile.loaded -ne $true -or $report.config.configFile.path -ine (Join-Path $profileRoot 'site-config.json')){throw 'Effective native configuration/profile differs from installed site profile.'}
if($report.config.livePlayback.enabled -ne $true -or $report.config.runtime.mode -ne 'production' -or $report.config.transportTls.enabled -ne $true -or $report.config.transportTls.strictCertificateValidation -ne $true){throw 'Effective native Live/HTTPS configuration is incorrect.'}
if($report.config.backend.apiBase -ne ('https://'+$release.address+':'+$release.api_port) -or $report.config.backend.wsUrl -ne ('wss://'+$release.address+':'+$release.api_port)){throw 'Effective native API/WSS endpoint is incorrect.'}
if($report.config.environment.sourceCommit -ne $release.source_commit -or $report.config.environment.deploymentId -ne $release.site){throw 'Effective native source/site identity differs.'}
if($RequireNetwork -and $report.network.apiReachable -ne $true){throw 'Fresh native strict-TLS API measurement failed; doctor exit 0 is not network acceptance. Inspect preserved doctor output.'}
$result=[ordered]@{status='PASS';scope='Installed ASAR and actual Electron effective configuration';live_enabled=$report.config.livePlayback.enabled;runtime_mode=$report.config.runtime.mode;api=$report.config.backend.apiBase;wss=$report.config.backend.wsUrl;strict_tls=$true;native_autostart_enabled=$report.autostart.enabled;authenticated_live_capability='NOT RUN';desktop_playback='NOT RUN';evidence=$EvidenceDirectory}
$result['network_api_reachable']=$report.network.apiReachable
$result['network_acceptance_required']=[bool]$RequireNetwork
$result|ConvertTo-Json -Depth 6
