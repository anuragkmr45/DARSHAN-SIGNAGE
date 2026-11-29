# Offline, per-user ASAR patch. Machine time configuration is never modified.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$ManifestPath,[string]$InstallDirectory=(Join-Path $env:LOCALAPPDATA 'Programs\darshan-player'),[ValidateSet('Verify','Apply','Repair','Rollback')][string]$Action='Verify',[switch]$ClosePlayer,[string]$RollbackState)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
function Plain([string]$p){for($q=[IO.Path]::GetFullPath($p);$q;$q=Split-Path $q -Parent){if((Test-Path $q) -and ((Get-Item -LiteralPath $q -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Linked patch path refused'}}}
$ManifestPath=[IO.Path]::GetFullPath($ManifestPath);Plain $ManifestPath;$m=[IO.File]::ReadAllText($ManifestPath)|ConvertFrom-Json
if($m.schema_version -ne 1 -or !$m.release_id -or $m.release_id -notmatch '^[A-Za-z0-9._-]+$' -or $m.site_time_contract -ne 1 -or $m.asar_sha256 -notmatch '^[a-fA-F0-9]{64}$' -or !@($m.supported_from_asar_sha256).Count){throw 'Invalid patch manifest'}
$InstallDirectory=[IO.Path]::GetFullPath($InstallDirectory);Plain $InstallDirectory;$asar=Join-Path $InstallDirectory 'resources\app.asar';$exe=Join-Path $InstallDirectory 'DARSHAN-Player.exe';$payload=Join-Path (Split-Path $ManifestPath -Parent) 'app.asar';Plain $payload
if(!(Test-Path $exe) -or !(Test-Path $asar) -or (Get-FileHash $payload).Hash -ine $m.asar_sha256){throw 'Installed application or payload hash mismatch'}
if((Get-FileHash $exe).Hash -notin @($m.supported_exe_sha256)){throw 'Unsupported Electron executable; install approved offline base first'}
foreach($file in $m.unpacked_files){$nativeRoot=Join-Path $InstallDirectory 'resources\app.asar.unpacked';$native=[IO.Path]::GetFullPath((Join-Path $nativeRoot $file.path));if(!$native.StartsWith($nativeRoot+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Native payload escapes unpacked root'};Plain $native;if((Get-FileHash $native).Hash -ine $file.sha256){throw 'Native Windows dependency changed'}}
$from=(Get-FileHash $asar).Hash.ToLowerInvariant();$to=$m.asar_sha256.ToLowerInvariant();$source=$payload;$state=$null
if($Action -eq 'Rollback'){
 if(!$RollbackState){throw 'Explicit compatible rollback state required'};Plain $RollbackState;$state=[IO.File]::ReadAllText($RollbackState)|ConvertFrom-Json
 if($state.schema_version -ne 1 -or $state.sid -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -or $state.install_directory -ine $InstallDirectory -or $state.to_sha256 -ine $from -or !$state.rollback_time_contract_compatible){throw 'Unsafe/incompatible rollback refused; pre-time releases cannot regain pairing authority'}
 $source=$state.backup_asar;Plain $source;$to=$state.from_sha256;if((Get-FileHash $source).Hash -ine $to){throw 'Rollback backup mismatch'}
}elseif($from -ne $to -and $from -notin @($m.supported_from_asar_sha256)){throw 'Unsupported installed ASAR; preserve existing state'}
$out=@{schema_version=1;release_id=$m.release_id;action=$Action;from_sha256=$from;to_sha256=$to;site_time_configuration='untouched';profile_cache_settings_identity='untouched';status='VERIFIED'}
if($Action -eq 'Verify'){$out|ConvertTo-Json;exit 0}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent();$bytes=[Text.Encoding]::UTF8.GetBytes($InstallDirectory.ToLowerInvariant());$hasher=[Security.Cryptography.SHA256]::Create();$id=([BitConverter]::ToString($hasher.ComputeHash($bytes))).Replace('-','');$mutex=New-Object Threading.Mutex($false,('Local\DARSHAN-Patch-'+$identity.User.Value+'-'+$id));$held=$false;$temp=$null
try{
 $held=$mutex.WaitOne(0);if(!$held){throw 'Another patch owns this installation'}
 if((Get-FileHash $asar).Hash -ine $from){throw 'Installed ASAR changed after verification'}
 # Repair only journal-named, hash-bound staging files inside this installation.
 $backups=Join-Path $env:LOCALAPPDATA 'DARSHAN\player-patches';Plain $backups;$removed=0
 if(Test-Path $backups){foreach($dir in @(Get-ChildItem -LiteralPath $backups -Directory|Select-Object -First 128)){
  $jp=Join-Path $dir.FullName 'state.json';if(!(Test-Path $jp)){continue};Plain $jp;$j=[IO.File]::ReadAllText($jp)|ConvertFrom-Json
  if($j.sid -ne $identity.User.Value -or $j.install_directory -ine $InstallDirectory -or !$j.staged_path){continue}
  $staged=[IO.Path]::GetFullPath($j.staged_path);if((Split-Path $staged -Parent) -ine (Split-Path $asar -Parent) -or (Split-Path $staged -Leaf) -notmatch '^app\.asar\.[0-9a-f]{32}\.tmp$'){continue};Plain $staged
  if((Test-Path $staged) -and (Get-FileHash $staged).Hash -iin @($j.from_sha256,$j.to_sha256)){Remove-Item -LiteralPath $staged;$removed++;if($removed -ge 20){break}}
  if($from -ieq $j.to_sha256 -and (Test-Path $j.backup_asar) -and (Get-FileHash $j.backup_asar).Hash -ieq $j.from_sha256){$j.stage='APPLIED_PROVEN';[IO.File]::WriteAllText($jp,($j|ConvertTo-Json))}
 }}
 $out.orphaned_staging_removed=$removed
 if($from -eq $to){$out.status='ALREADY_APPLIED';$out|ConvertTo-Json;return}

 $processes=@(Get-CimInstance Win32_Process -Filter "Name='DARSHAN-Player.exe'"|Where-Object {$_.ExecutablePath -ieq $exe})
 if($processes.Count -and !$ClosePlayer){throw 'Close the installed player first; no forced interruption without explicit ClosePlayer'}
 foreach($p in $processes){if((Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid).Sid -ne $identity.User.Value){throw 'Another user owns player; preserve it'}}
 foreach($p in $processes){try{Stop-Process -Id $p.ProcessId -Force}catch{if(Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue){throw}}}
 $backups=Join-Path $env:LOCALAPPDATA 'DARSHAN\player-patches';Plain $backups;New-Item -ItemType Directory $backups -Force|Out-Null;$backupRoot=Join-Path $backups ($m.release_id+'-'+[DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffffffZ'));New-Item -ItemType Directory $backupRoot|Out-Null;$backup=Join-Path $backupRoot 'before.asar';[IO.File]::Copy($asar,$backup,$false);if((Get-FileHash $backup).Hash -ine $from){throw 'Backup hash mismatch'}
 $compatible=$from -in @($m.compatible_rollback_asar_sha256)
 $journal=@{schema_version=1;sid=$identity.User.Value;install_directory=$InstallDirectory;from_sha256=$from;to_sha256=$to;backup_asar=$backup;rollback_time_contract_compatible=$compatible;stage='BACKUP_VERIFIED';release_id=$m.release_id;utc=[DateTime]::UtcNow.ToString('o')};$temp=$asar+'.'+[Guid]::NewGuid().ToString('N')+'.tmp';$journal.staged_path=$temp;$journalPath=Join-Path $backupRoot 'state.json';[IO.File]::WriteAllText($journalPath,($journal|ConvertTo-Json))
 [IO.File]::Copy($source,$temp,$false);if((Get-FileHash $temp).Hash -ine $to -or (Get-FileHash $asar).Hash -ine $from){throw 'Patch changed during staging'};[IO.File]::Replace($temp,$asar,[NullString]::Value);$temp=$null
 if((Get-FileHash $asar).Hash -ine $to){throw 'Installed patch verification failed; retain backup and journal'};$journal.stage='APPLIED';[IO.File]::WriteAllText($journalPath,($journal|ConvertTo-Json));$out.status='PASS';$out.state_file=$journalPath;$out.rollback_compatible=$compatible;$out|ConvertTo-Json
}finally{if($temp -and (Test-Path $temp)){Remove-Item -LiteralPath $temp};if($held){$mutex.ReleaseMutex()};$mutex.Dispose()}
