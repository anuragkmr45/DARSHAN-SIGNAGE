#requires -Version 5.1
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedManifestSHA256,
  [string]$InstallDirectory=(Join-Path $env:LOCALAPPDATA 'Programs\darshan-player'),
  [switch]$ClosePlayer,
  [switch]$NoLaunch
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
if(![Environment]::Is64BitOperatingSystem){throw 'A 64-bit Windows operating system is required.'}
$frameworkKey=$null;$frameworkRegistry=$null
try{
  $frameworkRegistry=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine,[Microsoft.Win32.RegistryView]::Registry64)
  $frameworkKey=$frameworkRegistry.OpenSubKey('SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full')
  if(!$frameworkKey -or [int]$frameworkKey.GetValue('Release',0) -lt 394802){throw '.NET Framework 4.6.2 or later (Release >= 394802) is required; installation has not started.'}
}finally{if($frameworkKey){$frameworkKey.Dispose()};if($frameworkRegistry){$frameworkRegistry.Dispose()}}
if($InstallDirectory.Contains('"')){throw 'Installation directory contains an invalid quote.'}
Set-Location $PSScriptRoot
if ((Get-FileHash '.\SHA256SUMS.txt' -Algorithm SHA256).Hash -ine $ExpectedManifestSHA256) {throw 'Windows manifest checksum differs from the release record.'}
$root=[IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\')+'\'
foreach($line in [IO.File]::ReadAllLines((Join-Path $PSScriptRoot 'SHA256SUMS.txt'))){
  if($line -notmatch '^([0-9a-f]{64})  (.+)$'){throw 'Malformed Windows checksum entry'}
  $expected=$Matches[1];$relative=$Matches[2]
  $file=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot $relative))
  if(!$file.StartsWith($root,[StringComparison]::OrdinalIgnoreCase)){throw 'Checksum path escapes package'}
  if((Get-Item -LiteralPath $file -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked package file refused'}
  if((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ine $expected){throw "Windows file checksum mismatch: $relative"}
}
$release=Get-Content '.\WINDOWS_RELEASE.json' -Raw | ConvertFrom-Json
if([string]$release.native_helper_sha256 -notmatch '^[a-fA-F0-9]{64}$'){throw 'Release must specify the native Windows cache read guard SHA-256.'}
$site=[string]$release.site
if($site -notmatch '^[a-z0-9][a-z0-9-]{0,62}$'){throw 'Invalid site identity'}
$profileRoot=Join-Path $env:LOCALAPPDATA ('DARSHAN\Sites\'+$site)
$selected=Join-Path $profileRoot 'site-config.json'
$ca=Join-Path $profileRoot 'transport-ca.crt'
$profile=Get-Content '.\config.windows.json' -Raw | ConvertFrom-Json
if($profile.player.runtime.mode -ne 'production' -or $profile.player.livePlayback.enabled -ne $true -or $profile.player.transportTls.strictCertificateValidation -ne $true){throw 'Package must enable production Live with strict TLS'}
$api=[Uri]$profile.player.backend.baseUrl;$socket=[Uri]$profile.player.backend.socketIoUrl
if($api.Scheme -ne 'https' -or $socket.Scheme -ne 'wss' -or $api.Host -ne $release.address -or $socket.Host -ne $release.address){throw 'Player endpoints do not match this single-VM release'}
foreach($path in @($profileRoot,$InstallDirectory)){
  $cursor=[IO.Path]::GetFullPath($path)
  while($cursor){
    if((Test-Path -LiteralPath $cursor) -and ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw "Linked installation/profile path refused: $cursor"}
    $parent=Split-Path $cursor -Parent;if($parent -eq $cursor){break};$cursor=$parent
  }
}
$exe=Join-Path $InstallDirectory 'DARSHAN-Player.exe'
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$running=@(Get-CimInstance Win32_Process -Filter "Name='DARSHAN-Player.exe'")
foreach($process in $running){
  $owner=Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid
  if($owner.Sid -ne $sid -or $process.ExecutablePath -ine $exe){throw 'A different player installation/account is running; preserve it and close it explicitly before installing.'}
}
if($running.Count -and !$ClosePlayer){throw 'Close the player or use -ClosePlayer.'}
$utf8=New-Object Text.UTF8Encoding($false)
[void](New-Item -ItemType Directory -Force -Path $profileRoot)
$evidence=Join-Path $profileRoot ('installation-'+[DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ'))
[void](New-Item -ItemType Directory -Path $evidence)
$profile.player.transportTls.caPath=$ca
$profileJson=$profile | ConvertTo-Json -Depth 20
if(Test-Path -LiteralPath $selected){
  $existing=Get-Content -LiteralPath $selected -Raw | ConvertFrom-Json
  if(($existing|ConvertTo-Json -Depth 20 -Compress) -cne ($profile|ConvertTo-Json -Depth 20 -Compress)){throw 'Existing site profile differs; preserved. This helper supports fresh installation and identical-release retry.'}
}
if((Test-Path -LiteralPath $ca) -and (Get-FileHash $ca).Hash -ne (Get-FileHash '.\transport-ca.crt').Hash){throw 'Existing site CA differs; preserved.'}
$envUpdates=[ordered]@{
  DARSHAN_PLAYER_CONFIG_FILE=$selected;SIGNHEX_PLAYER_CONFIG_FILE=$selected
  DARSHAN_RUNTIME_ROOT=$profileRoot;DARSHAN_CONFIG_PATH=(Join-Path $profileRoot 'config.json')
  DARSHAN_CACHE_PATH=(Join-Path $profileRoot 'cache');DARSHAN_MTLS_CERT_DIR=(Join-Path $profileRoot 'certs')
  DARSHAN_MTLS_CERT_PATH=(Join-Path $profileRoot 'certs\client.crt');DARSHAN_MTLS_KEY_PATH=(Join-Path $profileRoot 'certs\client.key');DARSHAN_MTLS_CA_PATH=(Join-Path $profileRoot 'certs\ca.crt')
  DARSHAN_API_BASE_URL=$api.AbsoluteUri.TrimEnd('/');DARSHAN_WS_URL=$socket.AbsoluteUri.TrimEnd('/');DARSHAN_REALTIME_WS_URL=$socket.AbsoluteUri.TrimEnd('/')
  DARSHAN_RUNTIME_MODE='production';DARSHAN_LIVE_PLAYBACK_ENABLED='true';DARSHAN_REALTIME_PLAYER_ENABLED='true';DARSHAN_REALTIME_SIGNED_AUTH_ENABLED='true'
  DARSHAN_AUTOSTART_ENABLED='true';HEXMON_AUTOSTART_ENABLED='true'
  DARSHAN_TRANSPORT_TLS_ENABLED='true';DARSHAN_TRANSPORT_TLS_STRICT_CERTIFICATE_VALIDATION='true';DARSHAN_TRANSPORT_TLS_CA_PATH=$ca
  DARSHAN_DEPLOYMENT_ID=[string]$profile.player.environment.deploymentId;DARSHAN_EXPECTED_SERVER_ID=[string]$profile.player.environment.expectedServerId
  DARSHAN_ENVIRONMENT_NAME='production';DARSHAN_RELEASE_ID=[string]$release.release;DARSHAN_SOURCE_COMMIT=[string]$release.source_commit
}
$before=@(foreach($name in $envUpdates.Keys){[pscustomobject]@{Name=$name;User=[Environment]::GetEnvironmentVariable($name,'User');Machine=[Environment]::GetEnvironmentVariable($name,'Machine')}})
[IO.File]::WriteAllText((Join-Path $evidence 'environment-before.json'),($before|ConvertTo-Json -Depth 5),$utf8)
foreach($process in $running){Stop-Process -Id $process.ProcessId -ErrorAction SilentlyContinue}
if(Test-Path -LiteralPath $InstallDirectory){
  $previous=Join-Path $evidence 'previous-runtime'
  $files=@(Get-ChildItem -LiteralPath $InstallDirectory -Recurse -Force)
  if(@($files|Where-Object {$_.Attributes -band [IO.FileAttributes]::ReparsePoint}).Count){throw 'Existing runtime contains a linked path; preserved for review.'}
  Copy-Item -LiteralPath $InstallDirectory -Destination $previous -Recurse
  $prefix=[IO.Path]::GetFullPath($InstallDirectory).TrimEnd('\')+'\'
  $records=@(foreach($file in $files|Where-Object {!$_.PSIsContainer}){
    $relative=$file.FullName.Substring($prefix.Length)
    $hash=(Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
    if((Get-FileHash -LiteralPath (Join-Path $previous $relative) -Algorithm SHA256).Hash -ine $hash){throw 'Previous runtime backup checksum mismatch; original preserved.'}
    [pscustomobject]@{path=$relative;sha256=$hash}
  })
  [IO.File]::WriteAllText((Join-Path $evidence 'previous-runtime-manifest.json'),($records|ConvertTo-Json -Depth 5),$utf8)
}
Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -ErrorAction SilentlyContinue | Export-Clixml (Join-Path $evidence 'run-before.clixml')
[IO.File]::Copy((Join-Path $PSScriptRoot 'transport-ca.crt'),$ca,$true)
if(!(Test-Path $selected)){[IO.File]::WriteAllText($selected,$profileJson,$utf8)}
foreach($name in $envUpdates.Keys){[Environment]::SetEnvironmentVariable($name,$envUpdates[$name],'User');[Environment]::SetEnvironmentVariable($name,$envUpdates[$name],'Process')}
$certificate=New-Object Security.Cryptography.X509Certificates.X509Certificate2($ca)
$wasTrusted=Test-Path ('Cert:\CurrentUser\Root\'+$certificate.Thumbprint)
if(!$wasTrusted){Import-Certificate -FilePath $ca -CertStoreLocation Cert:\CurrentUser\Root | Out-Null}
$installer=Join-Path $PSScriptRoot $release.installer
# electron-builder's StdUtils.GetParameter parses /D independently of NSIS.
# Quote its value so a normal Windows profile name containing spaces stays intact.
$result=Start-Process -FilePath $installer -ArgumentList ('/S /D="'+$InstallDirectory+'"') -Wait -PassThru
if($result.ExitCode -ne 0){throw "Windows installer failed with exit $($result.ExitCode). Evidence/profile retained at $evidence"}
$asar=Join-Path $InstallDirectory 'resources\app.asar'
if(!(Test-Path $exe) -or (Get-FileHash $exe -Algorithm SHA256).Hash -ine $release.exe_sha256 -or (Get-FileHash $asar -Algorithm SHA256).Hash -ine $release.asar_sha256){throw 'Installed EXE/ASAR verification failed; do not launch.'}
$nativeHelper=Join-Path $InstallDirectory 'resources\native\windows-cache-read-guard.exe'
$cursor=[IO.Path]::GetFullPath($nativeHelper)
while($cursor){
  if((Test-Path -LiteralPath $cursor) -and ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Linked native Windows cache read guard path refused; do not launch.'}
  $parent=Split-Path $cursor -Parent;if($parent -eq $cursor){break};$cursor=$parent
}
if(!(Test-Path -LiteralPath $nativeHelper -PathType Leaf) -or (Get-FileHash -LiteralPath $nativeHelper -Algorithm SHA256).Hash -ine $release.native_helper_sha256){throw 'Installed native Windows cache read guard verification failed; do not launch.'}
$record=[ordered]@{status='PASS';scope='Installed payload and selected configuration only';release=$release.release;source_commit=$release.source_commit;exe=$exe;asar_sha256=(Get-FileHash $asar).Hash;profile=$selected;ca_thumbprint=$certificate.Thumbprint;ca_added=(-not $wasTrusted);live_enabled=$true;desktop_playback='NOT RUN';native_autostart='NOT RUN';previous_profiles_preserved=$true}
[IO.File]::WriteAllText((Join-Path $evidence 'installation.json'),($record|ConvertTo-Json -Depth 8),$utf8)
$record|ConvertTo-Json -Depth 8
& (Join-Path $PSScriptRoot 'Test-SingleVmPlayer.ps1') -ExePath $exe -EvidenceDirectory $evidence
if(!$NoLaunch){Start-Process -FilePath $exe -WorkingDirectory $InstallDirectory | Out-Null}
Write-Host 'Pair this fresh site profile in CMS, then verify actual playback, Live and native autostart. No older identity or cache was deleted.'
