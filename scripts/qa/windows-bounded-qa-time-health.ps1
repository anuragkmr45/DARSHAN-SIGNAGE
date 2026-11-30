# Isolated QA fixture only: synthetic time input, never an NTP/UTC accuracy claim.
# Does not configure Windows Time, change clocks, elevate, create tasks or select
# this policy for a player. A coordinator owns those separate QA decisions.
[CmdletBinding()]
param(
 [ValidateSet('Prepare','Run','Healthy','Waiting','Stop','Observe','Restore','BootProbe')][string]$Action='Observe',
 [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$')][string]$FixtureName='receiver2',
 [ValidateRange(1,600)][int]$MaxRuntimeSeconds=300
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
function Get-QaHash([string]$Path){(Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()}
function Assert-QaAdmin{
 $i=[Security.Principal.WindowsIdentity]::GetCurrent()
 if(!(New-Object Security.Principal.WindowsPrincipal($i)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'An authorized elevated fixture operator is required; the player remains read-only'}
}
function Assert-QaPlain([string]$Path){for($p=[IO.Path]::GetFullPath($Path);$p;$p=Split-Path $p -Parent){if((Test-Path -LiteralPath $p) -and ((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Reparse path refused'}}}
function Protect-QaPath([string]$Path){$a=Get-Acl -LiteralPath $Path;$a.SetOwner((New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')));Set-Acl -LiteralPath $Path -AclObject $a}
function Assert-QaProtected([string]$Path){
 $depth=0
 for($p=[IO.Path]::GetFullPath($Path);$p;$p=Split-Path $p -Parent){
  $i=Get-Item -LiteralPath $p -Force;if($i.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Protected fixture link refused'}
  $a=Get-Acl -LiteralPath $p;$trusted=@('S-1-5-18','S-1-5-32-544');if($depth -gt 1){$trusted+='S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'}
  if($a.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted){throw 'Untrusted fixture owner'}
  $mask=if($depth -le 1){[int64]0xD0156}else{[int64]0xD0040}
  foreach($rule in $a.Access){if($rule.AccessControlType -eq 'Allow' -and (($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)-eq 0) -and (([int64]$rule.FileSystemRights -band $mask)-ne 0) -and $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin $trusted){throw 'Untrusted fixture writer'}}
  $parent=Split-Path $p -Parent;if(!$parent -or $parent -eq $p){break};$depth++
 }
}
function Write-QaAtomicJson([string]$Path,$Value,[scriptblock]$Seal={param($p) Protect-QaPath $p}){
 Assert-QaPlain $Path;$temp=$Path+'.'+[Guid]::NewGuid().ToString('N')+'.tmp';$stream=$null
 try{
  $bytes=(New-Object Text.UTF8Encoding($false)).GetBytes(($Value|ConvertTo-Json -Depth 8))
  $stream=New-Object IO.FileStream($temp,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None);$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true);$stream.Dispose();$stream=$null
  & $Seal $temp
  if(Test-Path -LiteralPath $Path){[IO.File]::Replace($temp,$Path,[NullString]::Value)}else{[IO.File]::Move($temp,$Path)}
  & $Seal $Path
 }finally{if($stream){$stream.Dispose()};if(Test-Path -LiteralPath $temp){Remove-Item -LiteralPath $temp}}
}
function Invoke-QaLock([string]$Root,[scriptblock]$Body,[int]$TimeoutMs=2000){
 $lock=Join-Path $Root 'writer.lock';Assert-QaPlain $lock;$lockWaitClock=[Diagnostics.Stopwatch]::StartNew();$handle=$null
 while(!$handle){try{$handle=[IO.File]::Open($lock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)}catch [IO.IOException]{if($lockWaitClock.ElapsedMilliseconds -ge $TimeoutMs){throw 'Owned fixture lock timed out'};Start-Sleep -Milliseconds 20}}
 try{& $Body}finally{$handle.Dispose()}
}
function Get-QaUptime{
 if(!('DarshanBoundedQaUptime' -as [type])){Add-Type 'using System.Runtime.InteropServices;public static class DarshanBoundedQaUptime{[DllImport("kernel32.dll")]public static extern ulong GetTickCount64();}'}
 [double][DarshanBoundedQaUptime]::GetTickCount64()
}
function New-QaHealth([string]$Revision,[string]$Boot,[double]$Uptime,[string]$Kind,[string]$Reason){
 $h=@{schema_version=1;classification='SIMULATED_NOT_NTP';config_revision=$Revision;expected_source='192.0.2.10';actual_source=$null;offset_ms=$null;error_bound_ms=$null;sampled_at_utc=[DateTime]::UtcNow.ToString('o');host_boot_id=$Boot;sampled_uptime_ms=$Uptime;status=$Kind;reason=$Reason;utc_accuracy='unknown'}
 if($Kind -eq 'healthy'){$h.actual_source='192.0.2.10';$h.offset_ms=0;$h.error_bound_ms=1};$h
}
# This step and loop are the actual production fixture lifecycle. Tests inject
# clocks/IO at these boundaries, without providing a writable player policy.
function Invoke-QaHealthStep([scriptblock]$ReadMode,[scriptblock]$Elapsed,[double]$LimitMs,[scriptblock]$Publish){
 $mode=& $ReadMode
 if((& $Elapsed) -ge $LimitMs){return @{Continue=$false;Reason='SIMULATED_NOT_NTP_RUNTIME_LIMIT'}}
 if($mode -eq 'stop'){return @{Continue=$false;Reason='SIMULATED_NOT_NTP_STOPPED'}}
 if($mode -notin @('healthy','waiting')){throw 'Invalid owned fixture mode'}
 & $Publish $mode
 @{Continue=$true;Reason=$null}
}
function Invoke-QaBoundedLoop([ValidateRange(1,600)][int]$Seconds,[scriptblock]$Elapsed,[scriptblock]$Step,[scriptblock]$Pause,[scriptblock]$Finalize){
 $terminal='SIMULATED_NOT_NTP_WRITER_FAILED'
 try{
  while($true){
   if((& $Elapsed) -ge ($Seconds*1000)){$terminal='SIMULATED_NOT_NTP_RUNTIME_LIMIT';break}
   $result=& $Step
   if(!$result.Continue){$terminal=$result.Reason;break}
   $remaining=$Seconds*1000-(& $Elapsed);if($remaining -gt 0){& $Pause ([Math]::Min(1000,$remaining))}
  }
 }finally{& $Finalize $terminal}
}
function Get-QaContext([string]$Name){
 if($env:OS -ne 'Windows_NT' -or !$env:ProgramData){throw 'Windows with an existing ProgramData directory is required'}
 $root=Join-Path $env:ProgramData ('DARSHAN-TDQA-BOUNDED-TIME-'+$Name)
 @{Root=$root;Id=('darshan-bounded-qa-'+$Name);Revision=('bounded-qa-'+$Name+'-v1');Manifest=(Join-Path $root 'ownership.json')}
}
function Assert-QaOwned($Context){
 Assert-QaProtected $Context.Manifest;$m=[IO.File]::ReadAllText($Context.Manifest)|ConvertFrom-Json
 if($m.schema_version -ne 1 -or $m.fixture_id -cne $Context.Id -or $m.root -cne $Context.Root -or $m.classification -cne 'SIMULATED_NOT_NTP' -or !$m.root_previously_absent -or $m.max_runtime_seconds -lt 1 -or $m.max_runtime_seconds -gt 600){throw 'Unknown bounded fixture ownership'}
 $expected=@('ownership.json','config.json','helper.ps1','mode.json','health.json','writer-state.json','writer.lock');if(@($m.owned_files).Count -ne $expected.Count -or @($m.owned_files|Where-Object {$_ -cnotin $expected}).Count){throw 'Unknown owned file manifest'}
 foreach($pair in @(@('helper.ps1',$m.helper_sha256),@('config.json',$m.config_sha256))){$p=Join-Path $Context.Root $pair[0];Assert-QaProtected $p;if((Get-QaHash $p) -cne $pair[1]){throw 'Protected fixture source/configuration changed'}}
 $m
}
function Read-QaJson([string]$Path){Assert-QaProtected $Path;[IO.File]::ReadAllText($Path)|ConvertFrom-Json}
function Test-QaWriterAlive($State){
 if(!$State.pid -or !$State.process_started_utc){return $false}
 $p=Get-Process -Id $State.pid -ErrorAction SilentlyContinue
 $p -and $p.StartTime.ToUniversalTime().ToString('o') -ceq $State.process_started_utc
}
function Publish-QaUnavailable($Context,[string]$Boot,[string]$Reason){Write-QaAtomicJson (Join-Path $Context.Root 'health.json') (New-QaHealth $Context.Revision $Boot (Get-QaUptime) 'unavailable' $Reason)}
function Stop-QaFixture($Context){
 Invoke-QaLock $Context.Root {
  $m=Assert-QaOwned $Context;$state=Read-QaJson (Join-Path $Context.Root 'writer-state.json');if($state.fixture_id -cne $Context.Id){throw 'Wrong writer identity'}
  Write-QaAtomicJson (Join-Path $Context.Root 'mode.json') @{fixture_id=$Context.Id;mode='stop';classification='SIMULATED_NOT_NTP'}
  # Serializes against the writer's mode recheck + publication. No delayed
  # healthy result may overwrite this completed Stop publication.
  Publish-QaUnavailable $Context ([string]$state.boot_id) 'SIMULATED_NOT_NTP_STOPPED'
  if($state.status -eq 'PREPARED'){Write-QaAtomicJson (Join-Path $Context.Root 'writer-state.json') @{fixture_id=$Context.Id;status='STOPPED';reason='SIMULATED_NOT_NTP_STOPPED_BEFORE_RUN';classification='SIMULATED_NOT_NTP'}}
 }
}
# Dot-sourcing defines only functions for isolated, unprivileged lifecycle tests.
if($MyInvocation.InvocationName -eq '.'){return}
$context=Get-QaContext $FixtureName
if($Action -eq 'Prepare'){
 Assert-QaAdmin;Assert-QaPlain $context.Root
 if(Test-Path -LiteralPath $context.Root){throw 'Existing fixture preserved; never overwrite or adopt an unknown root'}
 New-Item -ItemType Directory -Path $context.Root|Out-Null
 $acl=New-Object Security.AccessControl.DirectorySecurity;$admin=New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544');$system=New-Object Security.Principal.SecurityIdentifier('S-1-5-18');$users=New-Object Security.Principal.SecurityIdentifier('S-1-5-32-545');$acl.SetOwner($admin);$acl.SetAccessRuleProtection($true,$false)
 foreach($sid in @($admin,$system)){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))}
 $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($users,'ReadAndExecute','ContainerInherit,ObjectInherit','None','Allow')));Set-Acl -LiteralPath $context.Root -AclObject $acl
 $helper=Join-Path $context.Root 'helper.ps1';[IO.File]::Copy($PSCommandPath,$helper,$false);Protect-QaPath $helper
 $config=Join-Path $context.Root 'config.json';Write-QaAtomicJson $config @{schema_version=1;classification='SIMULATED_NOT_NTP';revision=$context.Revision;site_id='owned-simulated-bounded-qa';expected_source='192.0.2.10';health_file=(Join-Path $context.Root 'health.json');max_offset_ms=500;max_error_bound_ms=500;max_sample_age_ms=90000}
 Write-QaAtomicJson (Join-Path $context.Root 'mode.json') @{fixture_id=$context.Id;mode='waiting';classification='SIMULATED_NOT_NTP'}
 Write-QaAtomicJson (Join-Path $context.Root 'writer-state.json') @{fixture_id=$context.Id;status='PREPARED';boot_id='';classification='SIMULATED_NOT_NTP'}
 Publish-QaUnavailable $context '' 'SIMULATED_NOT_NTP_PREPARED_NOT_STARTED'
 [IO.File]::WriteAllBytes((Join-Path $context.Root 'writer.lock'),[byte[]]@());Protect-QaPath (Join-Path $context.Root 'writer.lock')
 Write-QaAtomicJson $context.Manifest @{schema_version=1;fixture_id=$context.Id;root=$context.Root;classification='SIMULATED_NOT_NTP';root_previously_absent=$true;max_runtime_seconds=$MaxRuntimeSeconds;run_once=$true;created_utc=[DateTime]::UtcNow.ToString('o');helper_sha256=(Get-QaHash $helper);config_sha256=(Get-QaHash $config);owned_files=@('ownership.json','config.json','helper.ps1','mode.json','health.json','writer-state.json','writer.lock');machine_changes='NONE';selector_changes='NONE';task_creation='NONE'}
 Assert-QaOwned $context|Out-Null
 @{status='PREPARED_ONLY';classification='SIMULATED_NOT_NTP';root=$context.Root;config=$config;max_runtime_seconds=$MaxRuntimeSeconds;next='Coordinator schedules protected helper -Action Run separately; normal player requires a process-only protected selector'}|ConvertTo-Json
 return
}
$m=Assert-QaOwned $context
if($Action -eq 'Observe'){@{classification='SIMULATED_NOT_NTP';ownership=$m;health=(Read-QaJson (Join-Path $context.Root 'health.json'));writer=(Read-QaJson (Join-Path $context.Root 'writer-state.json'))}|ConvertTo-Json -Depth 8;return}
if($Action -eq 'BootProbe'){
 $boot='windows:'+(Get-CimInstance Win32_OperatingSystem -OperationTimeoutSec 3).LastBootUpTime.ToUniversalTime().ToString('o')
 @{boot_id=$boot}|ConvertTo-Json -Compress;return
}
Assert-QaAdmin
if($Action -eq 'Run'){
 if([IO.Path]::GetFullPath($PSCommandPath) -ine (Join-Path $context.Root 'helper.ps1')){throw 'Run only the immutable protected helper copy'}
 if($PSBoundParameters.ContainsKey('MaxRuntimeSeconds') -and $MaxRuntimeSeconds -ne $m.max_runtime_seconds){throw 'Prepared runtime limit is immutable'}
 $producerClock=[Diagnostics.Stopwatch]::StartNew();$boot='';$started=[DateTime]::UtcNow.ToString('o');$claimed=$false
 try{
  Invoke-QaLock $context.Root {
   $state=Read-QaJson (Join-Path $context.Root 'writer-state.json');if($state.status -cne 'PREPARED'){throw 'Producer is run-once; preserve prior run evidence'}
   Write-QaAtomicJson (Join-Path $context.Root 'writer-state.json') @{fixture_id=$context.Id;status='RUNNING';pid=$PID;process_started_utc=(Get-Process -Id $PID).StartTime.ToUniversalTime().ToString('o');started_utc=$started;boot_id='';deadline_uptime_ms=((Get-QaUptime)+$m.max_runtime_seconds*1000);classification='SIMULATED_NOT_NTP'}
  };$claimed=$true
  # Bound the one CIM boot lookup in an owned child. Stop/timeout finalization
  # never waits on CIM; it uses the last observed boot and native uptime.
  $psi=New-Object Diagnostics.ProcessStartInfo;$psi.FileName=(Get-Process -Id $PID).Path;$psi.Arguments='-NoProfile -NonInteractive -File "'+(Join-Path $context.Root 'helper.ps1')+'" -Action BootProbe -FixtureName "'+$FixtureName+'"';$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true;$child=New-Object Diagnostics.Process;$child.StartInfo=$psi
  try{if(!$child.Start()){throw 'Boot reader did not start'};$stdout=$child.StandardOutput.ReadToEndAsync();$stderr=$child.StandardError.ReadToEndAsync();$budget=[Math]::Max(1,[Math]::Min(5000,$m.max_runtime_seconds*1000-$producerClock.ElapsedMilliseconds));if(!$child.WaitForExit([int]$budget)){$child.Kill();throw 'Bounded boot reader timed out'};if($child.ExitCode -ne 0){throw 'Protected boot reader failed'};$boot=($stdout.GetAwaiter().GetResult()|ConvertFrom-Json).boot_id;if(!$boot.StartsWith('windows:')){throw 'Invalid boot identity'}}finally{$child.Dispose()}
  Invoke-QaLock $context.Root {$state=Read-QaJson (Join-Path $context.Root 'writer-state.json');$state.boot_id=$boot;Write-QaAtomicJson (Join-Path $context.Root 'writer-state.json') $state}
  $elapsed={$producerClock.ElapsedMilliseconds};$step={Invoke-QaLock $context.Root {
   Invoke-QaHealthStep -ReadMode {$mode=Read-QaJson (Join-Path $context.Root 'mode.json');if($mode.fixture_id -cne $context.Id){throw 'Wrong fixture mode'};$mode.mode} -Elapsed $elapsed -LimitMs ($m.max_runtime_seconds*1000) -Publish {param($mode) $kind=if($mode -eq 'healthy'){'healthy'}else{'waiting'};$reason=if($mode -eq 'healthy'){'SIMULATED_NOT_NTP'}else{'SIMULATED_NOT_NTP_SOURCE_UNAVAILABLE'};Write-QaAtomicJson (Join-Path $context.Root 'health.json') (New-QaHealth $context.Revision $boot (Get-QaUptime) $kind $reason)}
  }}
  Invoke-QaBoundedLoop -Seconds $m.max_runtime_seconds -Elapsed $elapsed -Step $step -Pause {param($ms) Start-Sleep -Milliseconds ([int]$ms)} -Finalize {param($reason) Invoke-QaLock $context.Root {Publish-QaUnavailable $context $boot $reason;Write-QaAtomicJson (Join-Path $context.Root 'writer-state.json') @{fixture_id=$context.Id;status='STOPPED';reason=$reason;pid=$PID;process_started_utc=(Get-Process -Id $PID).StartTime.ToUniversalTime().ToString('o');started_utc=$started;ended_utc=[DateTime]::UtcNow.ToString('o');boot_id=$boot;classification='SIMULATED_NOT_NTP'}}}
 }catch{if($claimed){Invoke-QaLock $context.Root {Publish-QaUnavailable $context $boot 'SIMULATED_NOT_NTP_WRITER_FAILED';Write-QaAtomicJson (Join-Path $context.Root 'writer-state.json') @{fixture_id=$context.Id;status='STOPPED';reason='SIMULATED_NOT_NTP_WRITER_FAILED';pid=$PID;process_started_utc=(Get-Process -Id $PID).StartTime.ToUniversalTime().ToString('o');ended_utc=[DateTime]::UtcNow.ToString('o');classification='SIMULATED_NOT_NTP'}}};throw}
 @{status='STOPPED';classification='SIMULATED_NOT_NTP';max_runtime_seconds=$m.max_runtime_seconds}|ConvertTo-Json;return
}
if($Action -in @('Stop','Restore')){Stop-QaFixture $context}
if($Action -in @('Healthy','Waiting')){
 $requestedMode=if($Action -eq 'Healthy'){'healthy'}else{'waiting'}
 Invoke-QaLock $context.Root {
  $state=Read-QaJson (Join-Path $context.Root 'writer-state.json')
  if($state.status -cne 'RUNNING' -or !(Test-QaWriterAlive $state) -or (Get-QaUptime) -ge $state.deadline_uptime_ms){throw 'No current bounded producer; no mode/authority extension'}
  $mode=$requestedMode;Write-QaAtomicJson (Join-Path $context.Root 'mode.json') @{fixture_id=$context.Id;mode=$mode;classification='SIMULATED_NOT_NTP'}
  if($mode -eq 'waiting'){Write-QaAtomicJson (Join-Path $context.Root 'health.json') (New-QaHealth $context.Revision ([string]$state.boot_id) (Get-QaUptime) 'waiting' 'SIMULATED_NOT_NTP_SOURCE_UNAVAILABLE')}
 };@{status='MODE_SET';classification='SIMULATED_NOT_NTP';mode=$requestedMode}|ConvertTo-Json;return
}
if($Action -eq 'Stop'){@{status='STOP_REQUESTED_UNAVAILABLE_PUBLISHED';classification='SIMULATED_NOT_NTP'}|ConvertTo-Json;return}
if($Action -eq 'Restore'){
 $wait=[Diagnostics.Stopwatch]::StartNew();do{$state=Read-QaJson (Join-Path $context.Root 'writer-state.json');if(!(Test-QaWriterAlive $state)){break};if($wait.ElapsedMilliseconds -ge 5000){throw 'Writer still present; preserve fixture and retry Restore after it exits'};Start-Sleep -Milliseconds 50}while($true)
 if($state.status -cne 'STOPPED'){throw 'Writer not proven terminal; preserve fixture'}
 foreach($item in Get-ChildItem -LiteralPath $context.Root -Force){if($item.Name -notin @($m.owned_files) -or $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unknown fixture content preserved'}}
 foreach($name in @($m.owned_files)){Remove-Item -LiteralPath (Join-Path $context.Root $name)};Remove-Item -LiteralPath $context.Root
 @{status='ORIGINAL_ABSENT_ROOT_RESTORED';classification='SIMULATED_NOT_NTP';machine_changes='NONE';selector_restore='Coordinator must restore its process-only selector before this action';task_restore='Coordinator owns its separately created task'}|ConvertTo-Json
}
