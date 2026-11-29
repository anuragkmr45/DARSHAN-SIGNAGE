$ErrorActionPreference='Stop'
$r='C:\Users\Aayush Kumar\AppData\Local\DARSHAN-TDQA-20261129-recheck'
$state=Get-Content (Join-Path $r 'gates-integrated-v10-state.json') -Raw|ConvertFrom-Json
if($state.Status -ne 'CANCELED_INVALID_CANDIDATE'){throw 'Expected explicitly canceled Gate10 provenance'}
$cutoff=[DateTime]::Parse($state.CanceledUtc).ToUniversalTime()
$rows=@(Get-CimInstance Win32_Process|Where-Object {$_.ProcessId -in $state.CanceledPids}|ForEach-Object {@{Pid=$_.ProcessId;Name=$_.Name;CreatedUtc=$_.CreationDate.ToUniversalTime().ToString('o');CreatedAfterCancellation=($_.CreationDate.ToUniversalTime() -gt $cutoff);OwnedQAExecutable=([string]$_.ExecutablePath).StartsWith($r,[StringComparison]::OrdinalIgnoreCase);Gate10Command=([string]$_.CommandLine -match 'run-integrated-gates-v10.ps1')}})
@{Time=[DateTime]::UtcNow.ToString('o');CanceledSource=$state.Source;CanceledUtc=$state.CanceledUtc;CanceledPids=@($state.CanceledPids);MatchingCurrentPids=$rows;OriginalWorkerOrPreCancellationPidStillPresent=@($rows|Where-Object {$_.Gate10Command -or -not $_.CreatedAfterCancellation})}|ConvertTo-Json -Depth 5
