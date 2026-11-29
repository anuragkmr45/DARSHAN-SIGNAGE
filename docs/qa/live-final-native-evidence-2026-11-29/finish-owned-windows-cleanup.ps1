$ErrorActionPreference='Stop';$r=$PSScriptRoot
$o=[IO.File]::ReadAllText((Join-Path $r 'ownership.json'))|ConvertFrom-Json
$b=[IO.File]::ReadAllText((Join-Path $r 'install-baseline.json'))|ConvertFrom-Json
$i=[IO.File]::ReadAllText((Join-Path $r 'install-result.json'))|ConvertFrom-Json
$n=[IO.File]::ReadAllText((Join-Path $r 'native-runtime-cleanup-result.json'))|ConvertFrom-Json
$before=[IO.File]::ReadAllText((Join-Path $r 'final19b-postboot-result.json'))|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($o.Root -ine $r -or $o.Sid -ne $sid -or $b.Sid -ne $sid -or $i.Source -ne '19b52ac239318bab945dc01b50e8932b46d9ec7a' -or $before.Status -ne 'PASS' -or $n.Action -ne 'cleanup' -or $n.OwnedRoot -ine $r -or @($b.ExistingProgramDirectories|Where-Object {$null -ne $_}).Count){throw 'Continuation ownership/phase mismatch'}
if((Get-Item $r).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Root linked; preserved'}
$exe=Join-Path $env:LOCALAPPDATA 'Programs/darshan-player/DARSHAN-Player.exe';$program=Split-Path $exe;$uninstall=Join-Path $program 'Uninstall DARSHAN-Player.exe'
if($i.Executables[0].Path -ine $exe -or (Test-Path $exe) -or (Test-Path $uninstall)){throw 'Expected completed owned executable removal'}
$owned=@(Get-Process|ForEach-Object {try{$p=[string]$_.Path;if($p -and ($p.StartsWith($r,[StringComparison]::OrdinalIgnoreCase) -or $p.StartsWith($program,[StringComparison]::OrdinalIgnoreCase))){$_.Id}}catch{}})
if($owned.Count){throw 'Owned process remains; preserved'}
$taskNames=@($o.GateTask,$o.ObserverTask,$o.FileLockTask,$before.ManualLaunchTasks.TaskName)|Where-Object {$_}
foreach($name in $taskNames){if(Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue){throw 'Owned task remains; preserved'}}
$envResults=@();foreach($name in @('DARSHAN_RUNTIME_ROOT','DARSHAN_CONFIG_PATH','DARSHAN_CACHE_PATH','DARSHAN_MTLS_CERT_DIR')){$value=[Environment]::GetEnvironmentVariable($name,'User');$points=($value -and $value.StartsWith($r,[StringComparison]::OrdinalIgnoreCase));if($points){throw 'Owned environment selector remains'};$envResults+=@{Name=$name;PointsToQaRoot=$false;IsAbsent=($null -eq $value)}}
$key='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\c20b989b-ef2d-54a9-92a4-1e90b8a6cdad';$registrationRemoved=$false
if(Test-Path $key){$v=Get-ItemProperty $key;$expected='"'+$uninstall+'" /currentuser';if($v.DisplayName -ne 'DARSHAN-Player 1.0.0' -or $v.UninstallString -cne $expected -or (Get-Item $key).SubKeyCount){throw 'Uninstall registration changed; preserved'};Remove-Item -LiteralPath $key -Force;$registrationRemoved=$true}
$node=[string](Get-Command node.exe).Source;if($node.StartsWith($r,[StringComparison]::OrdinalIgnoreCase)){throw 'Need preserved system Node'}
$removed=@();foreach($p in @((Join-Path $env:APPDATA 'darshan-player'),(Join-Path $env:LOCALAPPDATA 'darshan-player-updater'),$program)){
 if(!(Test-Path $p)){continue};$item=Get-Item $p;if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked directory preserved'}
 if($p -ne $program -and $item.CreationTimeUtc -lt [DateTime]::Parse($b.StartedUtc).ToUniversalTime()){throw 'External profile/cache predates owned install; preserved'}
 & $node -e "require('fs').rmSync(process.argv[1],{recursive:true,force:false,maxRetries:5,retryDelay:500});" $p
 if($LASTEXITCODE -ne 0 -or (Test-Path $p)){throw 'Exact owned directory removal failed'};$removed+=$p
}
$run=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Run');if($run){try{foreach($name in $run.GetValueNames()){$v=$run.GetValue($name);if($v -is [string] -and $v.Trim().Trim('"') -ieq $exe){throw 'Owned login item remains'}}}finally{$run.Dispose()}}
$result=@{Status='RUNTIME_AND_INSTALL_CLEANED';Source=$i.Source;Time=[DateTime]::UtcNow.ToString('o');InitialUninstallerExit=0;InitialCheck='Uninstaller removed both executables but retained exact owned registration';OwnedRegistrationManuallyRemoved=$registrationRemoved;UninstallRegistrationAbsent=!(Test-Path $key);ExecutableAbsent=!(Test-Path $exe);ChromiumProfileAbsent=!(Test-Path (Join-Path $env:APPDATA 'darshan-player'));UpdaterCacheAbsent=!(Test-Path (Join-Path $env:LOCALAPPDATA 'darshan-player-updater'));ProgramDirectoryAbsent=!(Test-Path $program);NativeUserEnvironment=$n.UserEnvironment;Environment=$envResults;OwnedProcessesAbsent=$true;RemovedDirectories=$removed;SystemNodePreserved=$node;OuterQaRoot='Retained until evidence collected; separate removal follows'}
$json=$result|ConvertTo-Json -Depth 5;[IO.File]::WriteAllText((Join-Path $r 'windows-cleanup-result.json'),$json);Write-Output $json
