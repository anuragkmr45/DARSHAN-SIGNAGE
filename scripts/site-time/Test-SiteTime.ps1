# Read-only normal-user acceptance probe. Requires protected collector/config files.
param([string]$ConfigPath=(Join-Path $env:ProgramData 'DARSHAN\site-time\config.json'))
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
try{
 . (Join-Path $PSScriptRoot 'Collect-SiteTime.ps1') -ConfigPath $ConfigPath -LibraryOnly
 Assert-Protected $ConfigPath;$c=[IO.File]::ReadAllText($ConfigPath)|ConvertFrom-Json
 Assert-SitePolicyExtensions $c
 if($c.revision -isnot [string] -or $c.expected_source -isnot [string]){throw 'CONFIG_INVALID'}
 if($c.schema_version -is [bool] -or $c.schema_version -is [string] -or $c.schema_version -ne 1 -or !$c.revision -or !$c.expected_source -or ![IO.Path]::IsPathRooted($c.health_file)){throw 'CONFIG_INVALID'}
 Assert-Protected $c.health_file;$h=[IO.File]::ReadAllText($c.health_file)|ConvertFrom-Json
 if($h.schema_version -is [bool] -or $h.schema_version -is [string] -or $h.schema_version -ne 1 -or $h.config_revision -cne $c.revision -or $h.expected_source -cne $c.expected_source -or $h.actual_source -cne $c.expected_source){throw 'TIME_HEALTH_SOURCE_OR_REVISION'}
 $boot='windows:'+(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o');if($h.host_boot_id -cne $boot){throw 'TIME_HEALTH_BOOT_MISMATCH'}
 foreach($field in @('sampled_uptime_ms','offset_ms','error_bound_ms')){if(!(Test-FiniteNumber $h.$field)){throw 'TIME_MEASUREMENT_INVALID'}}
 foreach($field in @('max_offset_ms','max_error_bound_ms','max_sample_age_ms')){if(!(Test-FiniteNumber $c.$field) -or !($c.$field -gt 0)){throw 'TIME_POLICY_INVALID'}}
 $age=[double][DarshanSiteTimeNative]::GetTickCount64()-[double]$h.sampled_uptime_ms
 if($age -lt 0 -or $age -gt $c.max_sample_age_ms -or [Math]::Abs($h.offset_ms)+$h.error_bound_ms -gt $c.max_offset_ms -or $h.error_bound_ms -lt 0 -or $h.error_bound_ms -gt $c.max_error_bound_ms){throw 'TIME_MEASUREMENT_STALE_OR_OUTSIDE_POLICY'}
 $sample=[DateTime]::Parse($h.sampled_at_utc).ToUniversalTime();if([Math]::Abs(([DateTime]::UtcNow-$sample).TotalMilliseconds-$age) -gt [Math]::Min(500,$c.max_offset_ms)){throw 'CLOCK_CHANGE_REQUIRES_FRESH_SAMPLE'}
 if($h.status -ne 'healthy' -or $h.utc_accuracy -notin @('site-relative','verified','unknown')){throw ('TIME_WAITING: '+$h.reason)}
 if((Get-Service W32Time).Status -ne 'Running'){throw 'WINDOWS_TIME_STOPPED'}
 $h|Add-Member sample_age_ms $age -Force;@{status='PASS';time_health=$h;independently_verified_utc=($h.utc_accuracy -eq 'verified')}|ConvertTo-Json -Depth 6;exit 0
}catch{@{status='FAIL';reason=$_.Exception.Message;activation_allowed=$false}|ConvertTo-Json;exit 2}
