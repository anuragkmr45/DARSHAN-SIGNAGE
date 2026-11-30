# Offline administrator provisioning, separate from application installers/rollback.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$ConfigPath,[switch]$Apply,[switch]$ManagedHierarchy,[switch]$ReplaceSitePolicy,[switch]$AllowInitialClockStep)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$root=Join-Path $env:ProgramData 'DARSHAN\site-time';$target=Join-Path $root 'config.json';$collector=Join-Path $root 'Collect-SiteTime.ps1';$taskName='DARSHAN-SiteTime-Collector-v1'
function Assert-ManagedTimePolicy([bool]$Managed,[bool]$ExplicitHierarchy,[string]$Current,[string]$Expected,[string[]]$AllowedSources=@()){
 if($Managed -and !$ExplicitHierarchy){throw 'POLICY_CONFLICT: domain/policy detected; explicitly integrate approved managed hierarchy, never overwrite GPO'}
 $approved=@($Expected)+@($AllowedSources);$normalized=@($approved|Where-Object {$_ -is [string] -and $_}|ForEach-Object {$_.TrimEnd('.').ToLowerInvariant()})
 if($Managed -and $Current.TrimEnd('.').ToLowerInvariant() -notin $normalized){throw 'POLICY_CONFLICT: effective managed source differs; time administrators must configure internal reference chain'}
}
# Accept only the exact prior task when migrating away from its policy override.
# Never run the legacy command; a successful apply replaces it with inherited policy.
function Assert-OwnedCollectorTask($Task,[string]$Collector,[string]$Root,[string]$PowerShell){
 if(!$Task){return}
 $current='-NoProfile -NonInteractive -File "'+$Collector+'"'
 $legacy='-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+$Collector+'"'
 if(@($Task.Actions).Count -ne 1 -or $Task.Actions[0].Arguments -cnotin @($current,$legacy) -or $Task.Principal.UserId -notin @('SYSTEM','S-1-5-18') -or $Task.Actions[0].Execute -ine $PowerShell -or $Task.Actions[0].WorkingDirectory -ine $Root){throw 'Existing collector task ownership/action mismatch; preserved'}
}
$c=[IO.File]::ReadAllText([IO.Path]::GetFullPath($ConfigPath))|ConvertFrom-Json
$policyInput=$ConfigPath;. (Join-Path $PSScriptRoot 'Collect-SiteTime.ps1') -ConfigPath $policyInput -LibraryOnly;$ConfigPath=$policyInput;Assert-SitePolicyExtensions $c
if($c.schema_version -is [bool] -or $c.schema_version -is [string] -or $c.schema_version -ne 1 -or !$c.revision -or !$c.site_id -or $c.expected_source -notmatch '^[A-Za-z0-9_.:-]+$' -or $c.expected_source -match 'REPLACE_'){throw 'Invalid explicit site configuration; no API address inference'}
if($c.health_file -ine (Join-Path $root 'health.json')){throw 'Windows health_file must use protected ProgramData site-time directory'}
foreach($k in @('max_offset_ms','max_error_bound_ms','max_sample_age_ms')){if($c.$k -is [bool] -or $c.$k -is [string] -or !($c.$k -gt 0) -or [double]::IsNaN([double]$c.$k) -or [double]::IsInfinity([double]$c.$k)){throw 'Invalid policy bound'}}
$computer=Get-CimInstance Win32_ComputerSystem;$policyPath='HKLM:\SOFTWARE\Policies\Microsoft\W32Time';$policyPresent=Test-Path $policyPath;$managed=[bool]($computer.PartOfDomain -or $policyPresent)
$currentSource=(& "$env:SystemRoot\System32\w32tm.exe" /query /source 2>&1|Out-String).Trim()
$effectiveExecutionPolicy=[string](Get-ExecutionPolicy)
$summary=@{execution_policy=$effectiveExecutionPolicy;collector_execution_policy='inherited-no-override';execution_policy_blocked=($effectiveExecutionPolicy -eq 'Restricted');schema_version=1;action='plan';domain_member=[bool]$computer.PartOfDomain;domain=$computer.Domain;organisation_policy_present=$policyPresent;managed_hierarchy=$managed;expected_source=$c.expected_source;current_source=$currentSource;configuration_sha256=(Get-FileHash $ConfigPath).Hash;downloads=$false;machine_configuration_separate_from_player=$true;required_tools=@('Windows PowerShell5.1','Windows Time','Task Scheduler');config_path=$target;health_path=$c.health_file}
if(!$Apply){$summary|ConvertTo-Json -Depth 4;exit 0}
if($effectiveExecutionPolicy -eq 'Restricted'){throw 'EXECUTION_POLICY_BLOCKED: approved script execution policy required; no override or policy change attempted'}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent();$principal=New-Object Security.Principal.WindowsPrincipal($identity);if(!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Administrator provisioning required; player must remain normal user'}
if($computer.PartOfDomain -and (!$c.managed_hierarchy -or $c.managed_hierarchy.domain -ine $computer.Domain)){throw 'POLICY_CONFLICT: approved domain hierarchy facts required'}
Assert-ManagedTimePolicy $managed ([bool]$ManagedHierarchy) $currentSource $c.expected_source @($c.managed_hierarchy.allowed_os_sources)
$addresses=@([Net.Dns]::GetHostAddresses($c.expected_source)|Where-Object {$_.AddressFamily -eq [Net.Sockets.AddressFamily]::InterNetwork});if(!$addresses.Count){throw 'Approved LAN IPv4 source unavailable'}
foreach($address in $addresses){$b=$address.GetAddressBytes();if(!(($b[0] -eq 10) -or ($b[0] -eq 172 -and $b[1] -ge 16 -and $b[1] -le 31) -or ($b[0] -eq 192 -and $b[1] -eq 168))){throw 'Public/loopback source refused'}}
function Protect-Directory([string]$p){$acl=New-Object Security.AccessControl.DirectorySecurity;$acl.SetAccessRuleProtection($true,$false);$acl.SetOwner((New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')));foreach($id in @('S-1-5-18','S-1-5-32-544')){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($id)),'FullControl','ContainerInherit,ObjectInherit','None','Allow')))};$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier('S-1-5-32-545')),'ReadAndExecute','ContainerInherit,ObjectInherit','None','Allow')));Set-Acl -LiteralPath $p -AclObject $acl}
function Assert-OwnedRoot([string]$p){if((Get-Item $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked infrastructure root refused'};$acl=Get-Acl $p;$sid=try{(New-Object Security.Principal.NTAccount($acl.Owner)).Translate([Security.Principal.SecurityIdentifier]).Value}catch{$acl.Owner};if($sid -notin @('S-1-5-18','S-1-5-32-544')){throw 'Existing infrastructure root ownership unknown; preserved'};foreach($a in $acl.Access){if($a.AccessControlType -eq 'Allow' -and ([int64]$a.FileSystemRights -band 852310) -and $a.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin @('S-1-5-18','S-1-5-32-544')){throw 'Existing infrastructure parent writable by normal user; explicit migration required'}}}
$parent=Split-Path $root -Parent;if(Test-Path $parent){Assert-OwnedRoot $parent}else{New-Item -ItemType Directory $parent|Out-Null;Protect-Directory $parent}
if(Test-Path $root){Assert-OwnedRoot $root}else{New-Item -ItemType Directory $root|Out-Null;Protect-Directory $root}
if(Test-Path $target){$old=[IO.File]::ReadAllText($target)|ConvertFrom-Json;if($old.schema_version -ne 1){throw 'Unknown existing configuration version preserved'};if((Get-FileHash $target).Hash -ne (Get-FileHash $ConfigPath).Hash -and !$ReplaceSitePolicy){throw 'Existing site policy preserved; application patches cannot replace it'}}
# Validate leaves before overwriting anything or registering a SYSTEM action.
function Assert-OwnedLeaf([string]$p){if(!(Test-Path -LiteralPath $p)){return};if((Get-Item -LiteralPath $p -Force).PSIsContainer){throw 'Infrastructure file is a directory'};Assert-OwnedRoot $p}
foreach($p in @($target,$collector,$c.health_file,(Join-Path $root 'Test-SiteTime.ps1'))){Assert-OwnedLeaf $p}
function Install-ProtectedFile([string]$source,[string]$destination){
 Assert-OwnedLeaf $destination
 $temp=$destination+'.'+[Guid]::NewGuid().ToString('N')+'.tmp'
 try{[IO.File]::Copy([IO.Path]::GetFullPath($source),$temp,$false);$acl=New-Object Security.AccessControl.FileSecurity;$acl.SetAccessRuleProtection($true,$false);$acl.SetOwner((New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')));foreach($id in @('S-1-5-18','S-1-5-32-544')){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($id)),'FullControl','Allow')))};$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier('S-1-5-32-545')),'ReadAndExecute','Allow')));Set-Acl -LiteralPath $temp -AclObject $acl;if(Test-Path $destination){[IO.File]::Replace($temp,$destination,[NullString]::Value)}else{[IO.File]::Move($temp,$destination)};Assert-OwnedLeaf $destination}finally{if(Test-Path $temp){Remove-Item -LiteralPath $temp}}
}
$oldTask=Get-ScheduledTask $taskName -ErrorAction SilentlyContinue
Assert-OwnedCollectorTask $oldTask $collector $root "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$backup=Join-Path $root ('backups\'+[DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffffffZ'));New-Item -ItemType Directory $backup|Out-Null
foreach($p in @($target,$collector)){if(Test-Path $p){Copy-Item $p (Join-Path $backup (Split-Path $p -Leaf))}}
if($oldTask){Export-ScheduledTask $taskName|Set-Content (Join-Path $backup 'task.xml') -Encoding UTF8}
$state=@{w32time_start_mode=(Get-CimInstance Win32_Service -Filter "Name='W32Time'").StartMode;w32time_status=(Get-Service W32Time).Status.ToString();source=$currentSource;managed=$managed;configured_utc=[DateTime]::UtcNow.ToString('o')};[IO.File]::WriteAllText((Join-Path $backup 'before.json'),($state|ConvertTo-Json));& reg.exe export 'HKLM\SYSTEM\CurrentControlSet\Services\W32Time' (Join-Path $backup 'w32time.reg') /y|Out-Null;if($LASTEXITCODE -ne 0){throw 'Cannot backup Windows Time configuration'}
Install-ProtectedFile $ConfigPath $target
Install-ProtectedFile (Join-Path $PSScriptRoot 'Collect-SiteTime.ps1') $collector
Install-ProtectedFile (Join-Path $PSScriptRoot 'Test-SiteTime.ps1') (Join-Path $root 'Test-SiteTime.ps1')
if(!$managed){Set-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Services\W32Time\TimeProviders\NtpClient' -Name SpecialPollInterval -Value 64 -Type DWord;Set-Service W32Time -StartupType Automatic;Start-Service W32Time;& "$env:SystemRoot\System32\w32tm.exe" /config ("/manualpeerlist:"+$c.expected_source+',0x9') /syncfromflags:manual /update|Out-Null;if($LASTEXITCODE -ne 0){throw 'Windows Time config failed'};& "$env:SystemRoot\System32\w32tm.exe" /resync /rediscover|Out-Null; $summary.resync_exit=$LASTEXITCODE}
# Large initial offsets may exceed Windows phase-correction policy. No implicit step,
# no GPO edits, and no caller-controlled elevated helper. Only this admin operation
# can opt in, using a bounded measurement from the protected approved LAN source.
if($AllowInitialClockStep){
 if($managed){throw 'INITIAL_STEP_REFUSED_MANAGED: organisation time administrators own this hierarchy'}
 if(!($c.initial_step_max_ms -gt 0) -or $c.initial_step_max_ms -gt 7776000000){throw 'Explicit initial_step_max_ms up to90days required in approved protected policy'}
 . $collector -LibraryOnly
 $sample=Measure-Ntp $c.expected_source
 if($sample.error_bound_ms -gt $c.max_error_bound_ms -or [Math]::Abs($sample.offset_ms) -gt $c.initial_step_max_ms){throw 'INITIAL_STEP_MEASUREMENT_OUTSIDE_APPROVED_BOUND'}
 $audit=@{before_utc=[DateTime]::UtcNow.ToString('o');offset_ms=$sample.offset_ms;error_bound_ms=$sample.error_bound_ms;source=$c.expected_source;utc_accuracy='site-relative';purpose='authorized initial site synchronization, not independently verified UTC'}
 Set-Date -Date ((Get-Date).AddMilliseconds($sample.offset_ms))|Out-Null
 $audit.after_utc=[DateTime]::UtcNow.ToString('o');[IO.File]::WriteAllText((Join-Path $backup 'initial-step.json'),($audit|ConvertTo-Json))
 & "$env:SystemRoot\System32\w32tm.exe" /resync /rediscover|Out-Null
}
$a=New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument ('-NoProfile -NonInteractive -File "'+$collector+'"') -WorkingDirectory $root
$triggers=@((New-ScheduledTaskTrigger -AtStartup),(New-ScheduledTaskTrigger -AtLogOn),(New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)))
$principal=New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest;$settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Seconds 45) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $taskName -Action $a -Trigger $triggers -Principal $principal -Settings $settings -Force|Out-Null;Start-ScheduledTask $taskName
$summary.action='provisioned-not-qualified';$summary.backup=$backup;$summary.synchronization_verified=$false;$summary.next='Require fresh boot-bound measured health plus independent site acceptance; resync exit is not proof';$summary|ConvertTo-Json -Depth 4
