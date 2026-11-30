# Unprivileged tests: no Prepare/Run/Healthy/Stop/Restore dispatch, no machine
# policy, clock, protected root, scheduled task or player selector changes.
[CmdletBinding()]
param([string]$Helper,[string]$ResultPath,[string]$ValidatorScript,[string]$NodePath)
if(!$Helper){$Helper=Join-Path (Split-Path -Parent $PSCommandPath) 'windows-bounded-qa-time-health.ps1'}
$ErrorActionPreference='Stop'
$parseTokens=$null;$parseErrors=$null;[void][Management.Automation.Language.Parser]::ParseFile($Helper,[ref]$parseTokens,[ref]$parseErrors)
if($parseErrors.Count){throw ('Helper parser errors: '+$parseErrors.Count)}
. $Helper -Action Observe -FixtureName 'unprivileged-core-tests'
$testRoot=Join-Path ([IO.Path]::GetTempPath()) ('darshan-bounded-qa-core-'+[Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($testRoot)|Out-Null
$results=New-Object Collections.ArrayList
function Assert-Test($Condition,[string]$Message){if(!$Condition){throw $Message}}
function Case([string]$Name,[scriptblock]$Body){$timer=[Diagnostics.Stopwatch]::StartNew();try{& $Body;[void]$results.Add(@{case=$Name;result='PASS';elapsed_ms=$timer.ElapsedMilliseconds})}catch{[void]$results.Add(@{case=$Name;result='FAIL';reason=$_.Exception.Message;elapsed_ms=$timer.ElapsedMilliseconds})}}
function New-CaseState{[pscustomobject]@{elapsed=0.0;mode='healthy';wall=0.0;finals=0;observations=(New-Object Collections.ArrayList)}}
try{
 Case 'rejects zero and601 second budgets before any lifecycle callback' {
  foreach($seconds in @(0,601)){$failed=$false;try{Invoke-QaBoundedLoop -Seconds $seconds -Elapsed {throw 'callback must not run'} -Step {} -Pause {} -Finalize {}}catch [Management.Automation.ParameterBindingException]{$failed=$true};Assert-Test $failed 'Out-of-range budget accepted'}
 }
 Case 'real production loop honors the600second maximum with independent wall-clock jumps' {
  $script:caseState=New-CaseState
  $elapsed={$script:caseState.elapsed};$step={Invoke-QaHealthStep -ReadMode {$script:caseState.mode} -Elapsed $elapsed -LimitMs 600000 -Publish {param($mode) [void]$script:caseState.observations.Add($mode)}}
  Invoke-QaBoundedLoop -Seconds 600 -Elapsed $elapsed -Step $step -Pause {param($ms) $script:caseState.elapsed+=$ms;$script:caseState.wall+=86400000} -Finalize {param($reason) $script:caseState.finals++;[void]$script:caseState.observations.Add($reason)}
  Assert-Test ($script:caseState.elapsed -eq 600000) 'Monotonic maximum changed with wall clock'
  Assert-Test ($script:caseState.observations[-1] -eq 'SIMULATED_NOT_NTP_RUNTIME_LIMIT' -and $script:caseState.finals -eq 1) 'Timeout finalizer missing/duplicated'
 }
 Case 'Stop causes terminal unavailable instead of another healthy publication' {
  $script:caseState=New-CaseState;$elapsed={$script:caseState.elapsed}
  Invoke-QaBoundedLoop -Seconds 10 -Elapsed $elapsed -Step {Invoke-QaHealthStep -ReadMode {$script:caseState.mode} -Elapsed $elapsed -LimitMs 10000 -Publish {param($mode) [void]$script:caseState.observations.Add($mode)}} -Pause {param($ms) $script:caseState.elapsed+=$ms;$script:caseState.mode='stop'} -Finalize {param($reason) $h=New-QaHealth 'test' 'windows:test' 12345 'unavailable' $reason;[void]$script:caseState.observations.Add($h)}
  Assert-Test ($script:caseState.observations.Count -eq 2) 'Stop published another healthy sample'
  $last=$script:caseState.observations[-1];Assert-Test ($last.status -eq 'unavailable' -and $last.reason -eq 'SIMULATED_NOT_NTP_STOPPED' -and $null -eq $last.actual_source) 'Stop terminal health incorrect'
 }
 Case 'expiry during mode read fences a late healthy result' {
  $script:caseState=New-CaseState;$script:caseState.elapsed=999
  $result=Invoke-QaHealthStep -ReadMode {$script:caseState.elapsed=1000;'healthy'} -Elapsed {$script:caseState.elapsed} -LimitMs 1000 -Publish {throw 'Late healthy publication is forbidden'}
  Assert-Test (!$result.Continue -and $result.Reason -eq 'SIMULATED_NOT_NTP_RUNTIME_LIMIT') 'Expired result escaped deadline fence'
 }
 Case 'publisher exception still invokes unavailable finalization once' {
  $script:caseState=New-CaseState;$failed=$false
  try{Invoke-QaBoundedLoop -Seconds 2 -Elapsed {0} -Step {Invoke-QaHealthStep -ReadMode {'healthy'} -Elapsed {0} -LimitMs 2000 -Publish {throw 'Injected storage failure'}} -Pause {} -Finalize {param($reason) $script:caseState.finals++;[void]$script:caseState.observations.Add((New-QaHealth 'test' 'windows:test' 1 'unavailable' $reason))}}catch{$failed=$true}
  Assert-Test ($failed -and $script:caseState.finals -eq 1 -and $script:caseState.observations[-1].status -eq 'unavailable') 'Storage error skipped fail-closed finalization'
 }
 Case 'invalid mode fails closed without a healthy publication' {
  $script:caseState=New-CaseState;$failed=$false
  try{Invoke-QaBoundedLoop -Seconds 2 -Elapsed {0} -Step {Invoke-QaHealthStep -ReadMode {'foreign'} -Elapsed {0} -LimitMs 2000 -Publish {throw 'must not publish'}} -Pause {} -Finalize {param($reason) $script:caseState.finals++}}catch{$failed=$true}
  Assert-Test ($failed -and $script:caseState.finals -eq 1) 'Invalid mode was not terminal'
 }
 Case 'synthetic health never claims independently measured UTC accuracy' {
  $h=New-QaHealth 'test' 'windows:test' 5000 'healthy' 'SIMULATED_NOT_NTP'
  Assert-Test ($h.classification -eq 'SIMULATED_NOT_NTP' -and $h.expected_source -eq '192.0.2.10' -and $h.reason -eq 'SIMULATED_NOT_NTP' -and $h.utc_accuracy -eq 'unknown') 'Synthetic scope was hidden'
  $u=New-QaHealth 'test' 'windows:test' 5000 'unavailable' 'SIMULATED_NOT_NTP_RUNTIME_LIMIT'
  Assert-Test ($u.classification -eq 'SIMULATED_NOT_NTP' -and $null -eq $u.offset_ms -and $null -eq $u.error_bound_ms -and $null -eq $u.actual_source) 'Unavailable health retained positive measurement'
 }
 Case 'atomic publication replaces complete JSON and leaves no staging files' {
  $file=Join-Path $testRoot 'atomic.json';$script:sealCalls=0
  Write-QaAtomicJson $file @{revision=1;body=('x'*100)} -Seal {param($p) $script:sealCalls++}
  Write-QaAtomicJson $file @{revision=2;body=('y'*100)} -Seal {param($p) $script:sealCalls++}
  $data=[IO.File]::ReadAllText($file)|ConvertFrom-Json
  Assert-Test ($data.revision -eq 2 -and $data.body -eq ('y'*100) -and $script:sealCalls -eq 4) 'Atomic replacement/seal callbacks incomplete'
  Assert-Test (@(Get-ChildItem $testRoot -Filter '*.tmp').Count -eq 0) 'Temporary publication left behind'
 }
 Case 'actual exclusive file lock bounds contention and serializes stop before later writer step' {
  [IO.File]::WriteAllBytes((Join-Path $testRoot 'writer.lock'),[byte[]]@());$held=[IO.File]::Open((Join-Path $testRoot 'writer.lock'),[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$blocked=$false
  try{try{Invoke-QaLock $testRoot {throw 'contended callback executed'} 50}catch{$blocked=($_.Exception.Message -eq 'Owned fixture lock timed out')}}finally{$held.Dispose()}
  Assert-Test $blocked 'Contended writer did not stop within bounded lock wait'
  $modeFile=Join-Path $testRoot 'mode.json';$healthFile=Join-Path $testRoot 'health.json'
  Invoke-QaLock $testRoot {Write-QaAtomicJson $modeFile @{mode='stop'} -Seal {};Write-QaAtomicJson $healthFile @{status='unavailable'} -Seal {}}
  $result=Invoke-QaLock $testRoot {Invoke-QaHealthStep -ReadMode {([IO.File]::ReadAllText($modeFile)|ConvertFrom-Json).mode} -Elapsed {0} -LimitMs 10000 -Publish {throw 'Healthy result after Stop'}}
  Assert-Test (!$result.Continue -and ([IO.File]::ReadAllText($healthFile)|ConvertFrom-Json).status -eq 'unavailable') 'Stopped health was revived'
 }
 Case 'native monotonic timeout completes and publishes unavailable without OS clock changes' {
  $timer=[Diagnostics.Stopwatch]::StartNew();$script:terminalReason=$null
  Invoke-QaBoundedLoop -Seconds 1 -Elapsed {$timer.ElapsedMilliseconds} -Step {Invoke-QaHealthStep -ReadMode {'waiting'} -Elapsed {$timer.ElapsedMilliseconds} -LimitMs 1000 -Publish {}} -Pause {param($ms) Start-Sleep -Milliseconds ([int]$ms)} -Finalize {param($reason) $script:terminalReason=$reason}
  Assert-Test ($timer.ElapsedMilliseconds -ge 1000 -and $timer.ElapsedMilliseconds -lt 5000 -and $script:terminalReason -eq 'SIMULATED_NOT_NTP_RUNTIME_LIMIT') 'Native bounded timeout did not finalize'
 }
 if($ValidatorScript -and $NodePath){
  Case 'actual packaged Windows health schema accepts explicit synthetic healthy/unavailable samples without weakening guards' {
   if(!(Test-Path $ValidatorScript) -or !(Test-Path $NodePath)){throw 'Provided offline schema fixture/Node missing'}
   $packet=@{classification='SIMULATED_NOT_NTP';config=@{schema_version=1;classification='SIMULATED_NOT_NTP';revision='schema-fixture';site_id='owned-synthetic-core';expected_source='192.0.2.10';health_file=(Join-Path $testRoot 'health.json');max_offset_ms=500;max_error_bound_ms=500;max_sample_age_ms=90000};healthy=(New-QaHealth 'schema-fixture' 'windows:owned-schema-test' 10000 'healthy' 'SIMULATED_NOT_NTP');unavailable=(New-QaHealth 'schema-fixture' 'windows:owned-schema-test' 10000 'unavailable' 'SIMULATED_NOT_NTP_RUNTIME_LIMIT')}
   $inputPath=Join-Path $testRoot 'schema-input.json';Write-QaAtomicJson $inputPath $packet -Seal {}
   $psi=New-Object Diagnostics.ProcessStartInfo;$psi.FileName=$NodePath;$psi.Arguments='"'+$ValidatorScript+'" "'+$inputPath+'"';$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true;$p=New-Object Diagnostics.Process;$p.StartInfo=$psi
   try{Assert-Test ($p.Start()) 'Native Node schema probe failed to start';$stdout=$p.StandardOutput.ReadToEndAsync();$stderr=$p.StandardError.ReadToEndAsync();if(!$p.WaitForExit(10000)){$p.Kill();throw 'Native schema probe timed out'};$code=$p.ExitCode;$out=$stdout.GetAwaiter().GetResult();$err=$stderr.GetAwaiter().GetResult();Assert-Test ($code -eq 0) ('Native schema probe failed: '+$err);$script:schemaProof=$out|ConvertFrom-Json;Assert-Test ($script:schemaProof.status -eq 'PASS') 'Native schema assertions failed'}finally{$p.Dispose()}
  }
 }else{[void]$results.Add(@{case='actual packaged Windows health schema';result='NOT_RUN';reason='Provide existing offline Node and source-bound validator fixture; no downloads'})}
}finally{if(Test-Path $testRoot){Remove-Item -LiteralPath $testRoot -Recurse -Force}}
$failed=@($results|Where-Object result -eq 'FAIL').Count
$tokenAdmin=(New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$report=@{schema_version=1;token_administrator=$tokenAdmin;PowerShell_version=$PSVersionTable.PSVersion.ToString();status=$(if($failed){'FAIL'}else{'PASS'});cases=$results;passed=@($results|Where-Object result -eq 'PASS').Count;failed=$failed;not_run=@($results|Where-Object result -eq 'NOT_RUN').Count;schema_proof=$script:schemaProof;helper_sha256=(Get-FileHash $Helper).Hash.ToLowerInvariant();scope='SIMULATED lifecycle and actual unprivileged atomic IO/lock/monotonic timer tests; NOT protected provisioning, NTP, UTC, player playback or Live qualification';protected_provisioning_executed=$false;OS_clock_or_policy_changes=$false;utc=[DateTime]::UtcNow.ToString('o')}
if($ResultPath){[IO.File]::WriteAllText([IO.Path]::GetFullPath($ResultPath),($report|ConvertTo-Json -Depth 8),(New-Object Text.UTF8Encoding($false)))}
$report|ConvertTo-Json -Depth 8
if($failed){exit 1}
