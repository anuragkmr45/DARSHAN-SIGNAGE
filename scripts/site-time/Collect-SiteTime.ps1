# Installed by administrator to a protected directory; no caller-selected commands/peers.
param([string]$ConfigPath=(Join-Path $env:ProgramData 'DARSHAN\site-time\config.json'),[switch]$LibraryOnly)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
if(!('DarshanSiteTimeNative' -as [type])){Add-Type 'using System;using System.Runtime.InteropServices;public static class DarshanSiteTimeNative{[DllImport("kernel32.dll")]public static extern ulong GetTickCount64();}'}
function Assert-Protected([string]$Path){
 for($p=[IO.Path]::GetFullPath($Path);$p -and $p -ine ([IO.Path]::GetPathRoot($p));$p=Split-Path $p -Parent){
  $item=Get-Item -LiteralPath $p -Force;if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'UNPROTECTED_REPARSE'}
  $acl=Get-Acl -LiteralPath $p;$owner=try{(New-Object Security.Principal.NTAccount($acl.Owner)).Translate([Security.Principal.SecurityIdentifier]).Value}catch{$acl.Owner}
  if($owner -notin @('S-1-5-18','S-1-5-32-544')){throw 'UNPROTECTED_OWNER'}
  foreach($a in $acl.Access){$id=$a.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value;$write=[int64]$a.FileSystemRights -band 852310;if($a.AccessControlType -eq 'Allow' -and $write -and $id -notin @('S-1-5-18','S-1-5-32-544')){throw 'UNPROTECTED_WRITER'}}
  # ProgramData itself has standard CreatorOwner grants; the site root and files must be protected.
  if($p -ieq (Join-Path $env:ProgramData 'DARSHAN')){break}
 }
}
function Assert-SitePolicyExtensions($Policy){
 if($null -ne $Policy.initial_step_max_ms){$v=$Policy.initial_step_max_ms;if($v -is [string] -or $v -is [bool] -or !($v -is [ValueType]) -or [double]::IsNaN([double]$v) -or [double]::IsInfinity([double]$v) -or $v -le 0 -or $v -gt 7776000000){throw 'INITIAL_STEP_BOUND_INVALID'}}
 if($null -ne $Policy.managed_hierarchy){$h=$Policy.managed_hierarchy;if($h.domain -isnot [string] -or $h.domain -notmatch '^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$' -or $h.allowed_os_sources -isnot [Array] -or !$h.allowed_os_sources.Count){throw 'DOMAIN_HIERARCHY_INVALID'};foreach($source in $h.allowed_os_sources){if($source -isnot [string] -or $source -notmatch '^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$' -or $source.TrimEnd('.').ToLowerInvariant() -in @('localhost','local','locl','local cmos clock','free-running system clock','127.0.0.1','0.0.0.0')){throw 'DOMAIN_SOURCE_INVALID'}}}
 if($null -ne $Policy.dependencies){if($Policy.dependencies -isnot [Array] -or $Policy.dependencies.Count -gt 32){throw 'DEPENDENCY_CONFIG_INVALID'};foreach($d in $Policy.dependencies){foreach($k in @('id','role','health_url','certificate_file')){if($d.$k -isnot [string] -or !$d.$k){throw 'DEPENDENCY_CONFIG_INVALID'}};if(![IO.Path]::IsPathRooted($d.certificate_file)){throw 'DEPENDENCY_CERTIFICATE_PATH_INVALID'}}}
 foreach($role in $Policy.required_dependency_roles){if($role -notin @($Policy.dependencies|ForEach-Object role)){throw 'REQUIRED_DEPENDENCY_ROLE_MISSING'}}
}
function Test-FiniteNumber($Value){return ($null -ne $Value -and $Value -isnot [bool] -and $Value -isnot [string] -and $Value -is [ValueType] -and ![double]::IsNaN([double]$Value) -and ![double]::IsInfinity([double]$Value))}
function Get-SignedDependencyHealth($Policy,$Peer){
 $out=@{id=$Peer.id;role=$Peer.role;status='unavailable';reason='PEER_UNAVAILABLE';sample_age_ms=$null;offset_ms=$null;error_bound_ms=$null;utc_accuracy='unknown'}
 try{
  Assert-Protected $Peer.certificate_file;$uri=[Uri]$Peer.health_url
  if($uri.Scheme -notin @('http','https') -or $uri.UserInfo -or $uri.Query -or $uri.Fragment -or $uri.AbsolutePath -ne '/v1/site-time/health'){throw 'PEER_URL_INVALID'}
  foreach($ip in [Net.Dns]::GetHostAddresses($uri.Host)){$b=$ip.GetAddressBytes();if(!(($b.Length -eq 4 -and (($b[0] -eq 10) -or ($b[0] -eq 172 -and $b[1] -ge 16 -and $b[1] -le 31) -or ($b[0] -eq 192 -and $b[1] -eq 168))) -or ($b.Length -eq 16 -and ($b[0] -band 254) -eq 252))){throw 'PEER_NOT_APPROVED_LAN'}}
  $nonceBytes=New-Object byte[] 32;$rng=[Security.Cryptography.RandomNumberGenerator]::Create();try{$rng.GetBytes($nonceBytes)}finally{$rng.Dispose()};$nonce=([BitConverter]::ToString($nonceBytes)).Replace('-','').ToLowerInvariant();$timer=[Diagnostics.Stopwatch]::StartNew()
  $request=[Net.HttpWebRequest]::Create($Peer.health_url+'?nonce='+$nonce);$request.Proxy=$null;$request.AllowAutoRedirect=$false;$request.Timeout=3000;$request.ReadWriteTimeout=3000;$request.KeepAlive=$false;$response=$null;$reader=$null
  try{$response=$request.GetResponse();$stream=$response.GetResponseStream();$memory=New-Object IO.MemoryStream;$buffer=New-Object byte[] 4096;while(($count=$stream.Read($buffer,0,$buffer.Length)) -gt 0){$memory.Write($buffer,0,$count);if($memory.Length -gt 65536){throw 'REPORT_TOO_LARGE'}};$text=[Text.Encoding]::UTF8.GetString($memory.ToArray());$memory.Dispose()}finally{if($response){$response.Close()}}
  $elapsed=$timer.Elapsed.TotalMilliseconds;$envelope=$text|ConvertFrom-Json;if($envelope.schema_version -ne 1 -or $envelope.algorithm -cne 'SHA256'){throw 'REPORT_VERSION'}
  $raw=[Convert]::FromBase64String($envelope.payload);$signature=[Convert]::FromBase64String($envelope.signature);if($raw.Length -gt 16384 -or $signature.Length -gt 2048){throw 'REPORT_TOO_LARGE'}
  $certText=[IO.File]::ReadAllText($Peer.certificate_file);if($certText -match '-----BEGIN CERTIFICATE-----'){$certBytes=[Convert]::FromBase64String(($certText -replace '-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----|\s',''))}else{$certBytes=[IO.File]::ReadAllBytes($Peer.certificate_file)}
  $cert=New-Object Security.Cryptography.X509Certificates.X509Certificate2(,$certBytes);$rsa=[Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPublicKey($cert)
  try{if(!$rsa.VerifyData($raw,$signature,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)){throw 'REPORT_SIGNATURE'}}finally{$rsa.Dispose();$cert.Dispose()}
  $report=[Text.Encoding]::UTF8.GetString($raw)|ConvertFrom-Json
  if($report.schema_version -ne 1 -or $report.nonce -cne $nonce -or $report.provider_id -cne $Peer.id -or $report.role -cne $Peer.role -or $report.site_id -cne $Policy.site_id){throw 'REPORT_IDENTITY_OR_NONCE'}
  $h=$report.time_health;if(!$h -or $h.status -ne 'healthy'){throw ('PEER_'+$h.reason)}
  foreach($v in @($report.provider_uptime_ms,$h.sampled_uptime_ms,$h.offset_ms,$h.error_bound_ms)){if(!(Test-FiniteNumber $v)){throw 'REPORT_MEASUREMENT_INVALID'}}
  if($report.provider_uptime_ms -lt 0 -or $h.sampled_uptime_ms -lt 0 -or $h.sampled_uptime_ms -gt $report.provider_uptime_ms -or $report.provider_boot_id -isnot [string] -or !$report.provider_boot_id -or $h.host_boot_id -cne $report.provider_boot_id){throw 'REPORT_BOOT_OR_UPTIME'}
  $revision=if($Peer.config_revision){$Peer.config_revision}else{$Policy.revision};$age=$report.provider_uptime_ms-$h.sampled_uptime_ms+$elapsed
  if($h.schema_version -ne 1 -or $h.config_revision -cne $revision -or $h.expected_source -cne $Policy.expected_source -or $h.actual_source -cne $Policy.expected_source -or $age -lt 0 -or $age -gt $Policy.max_sample_age_ms -or [Math]::Abs($h.offset_ms)+$h.error_bound_ms -gt $Policy.max_offset_ms -or $h.error_bound_ms -lt 0 -or $h.error_bound_ms -gt $Policy.max_error_bound_ms -or $h.utc_accuracy -notin @('site-relative','verified','unknown')){throw 'REPORT_TIME_POLICY'}
  $out.status='healthy';$out.reason=$h.reason;$out.sample_age_ms=$age;$out.offset_ms=$h.offset_ms;$out.error_bound_ms=$h.error_bound_ms;$out.utc_accuracy=$h.utc_accuracy
 }catch{$out.reason=$_.Exception.Message.Substring(0,[Math]::Min(160,$_.Exception.Message.Length))}
 return $out
}
function Write-Atomic($path,$value){$temp=$path+'.'+[Guid]::NewGuid().ToString('N')+'.tmp';try{[IO.File]::WriteAllText($temp,($value|ConvertTo-Json -Depth 8));if(Test-Path $path){[IO.File]::Replace($temp,$path,[NullString]::Value)}else{[IO.File]::Move($temp,$path)}}finally{if(Test-Path $temp){Remove-Item -LiteralPath $temp}}}
function Stamp([double]$Unix){$n=$Unix+2208988800.0;$sec=[Math]::Floor($n);$frac=[Math]::Floor(($n-$sec)*4294967296.0);$b=New-Object byte[] 8;[Array]::Copy([BitConverter]::GetBytes([uint32]$sec),0,$b,0,4);[Array]::Copy([BitConverter]::GetBytes([uint32]$frac),0,$b,4,4);[Array]::Reverse($b,0,4);[Array]::Reverse($b,4,4);return ,$b}
function Read-Stamp([byte[]]$Bytes,[int]$At){$s=New-Object byte[] 4;$f=New-Object byte[] 4;[Array]::Copy($Bytes,$At,$s,0,4);[Array]::Copy($Bytes,$At+4,$f,0,4);[Array]::Reverse($s);[Array]::Reverse($f);return [BitConverter]::ToUInt32($s,0)-2208988800.0+[BitConverter]::ToUInt32($f,0)/4294967296.0}
function Unix-Now{return ([DateTime]::UtcNow-[DateTime]'1970-01-01Z').TotalSeconds}
function Measure-Ntp([string]$HostName){
 $addresses=@([Net.Dns]::GetHostAddresses($HostName)|Where-Object {$_.AddressFamily -eq [Net.Sockets.AddressFamily]::InterNetwork});if(!$addresses.Count){throw 'SOURCE_IPV4_UNAVAILABLE'};$address=$addresses[0];$b=$address.GetAddressBytes();if(!(($b[0] -eq 10) -or ($b[0] -eq 172 -and $b[1] -ge 16 -and $b[1] -le 31) -or ($b[0] -eq 192 -and $b[1] -eq 168))){throw 'SOURCE_NOT_APPROVED_LAN'}
 $udp=New-Object Net.Sockets.UdpClient;$udp.Client.ReceiveTimeout=2500
 try{$udp.Connect($address,123);$packet=New-Object byte[] 48;$packet[0]=35;$t1=Unix-Now;$clock=[Diagnostics.Stopwatch]::StartNew();$stamp=Stamp $t1;[Array]::Copy($stamp,0,$packet,40,8);[void]$udp.Send($packet,48);$remote=New-Object Net.IPEndPoint([Net.IPAddress]::Any,0);$response=$udp.Receive([ref]$remote);$elapsed=$clock.Elapsed.TotalSeconds;$t4=Unix-Now
 if([Math]::Abs(($t4-$t1)-$elapsed) -gt .25){throw 'CLOCK_CHANGED_DURING_SAMPLE'}
 if($response.Length -lt 48 -or ($response[0] -band 7) -ne 4 -or (($response[0] -shr 3) -band 7) -notin @(3,4) -or ($response[0] -shr 6) -eq 3 -or $response[1] -lt 1 -or $response[1] -gt 15){throw 'NTP_INVALID_OR_UNSYNCHRONIZED'}
 for($i=0;$i -lt 8;$i++){if($response[24+$i] -ne $stamp[$i]){throw 'NTP_ORIGIN_MISMATCH'}}
 $t2=Read-Stamp $response 32;$t3=Read-Stamp $response 40;if($t3 -lt $t2 -or $t2 -lt 0 -or $elapsed-($t3-$t2) -lt -.002){throw 'NTP_TIMESTAMP_INVALID'}
 return @{offset_ms=(($t2-$t1)+($t3-$t4))*500.0;error_bound_ms=[Math]::Max(0,$elapsed-($t3-$t2))*500.0+1;round_trip_ms=$elapsed*1000;source_ip=$address.ToString();stratum=[int]$response[1]}
 }finally{$udp.Close()}
}
if($LibraryOnly){return}

try{
 Assert-Protected $ConfigPath;$c=[IO.File]::ReadAllText($ConfigPath)|ConvertFrom-Json;Assert-SitePolicyExtensions $c
 if($c.schema_version -is [bool] -or $c.schema_version -is [string] -or $c.schema_version -ne 1 -or !$c.revision -or !$c.site_id -or $c.expected_source -notmatch '^[A-Za-z0-9_.:-]+$' -or $c.expected_source -match 'REPLACE_' -or ![IO.Path]::IsPathRooted($c.health_file)){throw 'CONFIG_INVALID'}
 foreach($k in @('max_offset_ms','max_error_bound_ms','max_sample_age_ms')){if($c.$k -is [bool] -or $c.$k -is [string] -or !($c.$k -gt 0) -or [double]::IsInfinity([double]$c.$k) -or [double]::IsNaN([double]$c.$k)){throw 'CONFIG_BOUND_INVALID'}}
 Assert-Protected (Split-Path $c.health_file -Parent)
 $boot='windows:'+(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o')
 $h=@{schema_version=1;config_revision=$c.revision;expected_source=$c.expected_source;actual_source=$null;offset_ms=$null;error_bound_ms=$null;sampled_at_utc=[DateTime]::UtcNow.ToString('o');host_boot_id=$boot;sampled_uptime_ms=[DarshanSiteTimeNative]::GetTickCount64();status='unavailable';reason='SOURCE_UNAVAILABLE';utc_accuracy='unknown'}
 try{
  if((Get-Service W32Time).Status -ne 'Running'){throw 'WINDOWS_TIME_STOPPED'}
  $source=(& "$env:SystemRoot\System32\w32tm.exe" /query /source 2>&1|Out-String).Trim();if($LASTEXITCODE -ne 0){throw 'WINDOWS_TIME_QUERY_FAILED'}
  $approved=@($c.expected_source);$computer=Get-CimInstance Win32_ComputerSystem
  if($computer.PartOfDomain){if(!$c.managed_hierarchy -or $c.managed_hierarchy.domain -ine $computer.Domain){throw 'POLICY_CONFLICT_DOMAIN'};$approved+=@($c.managed_hierarchy.allowed_os_sources)}
  if($source.TrimEnd('.').ToLowerInvariant() -notin @($approved|ForEach-Object {$_.TrimEnd('.').ToLowerInvariant()})){throw 'WINDOWS_TIME_SOURCE_MISMATCH'}
  $h.os_source=$source
  $status=(& "$env:SystemRoot\System32\w32tm.exe" /query /status /verbose 2>&1|Out-String);if($LASTEXITCODE -ne 0 -or $status -match 'Leap Indicator:\s*3' -or $status -match 'Last Successful Sync Time:\s*(unspecified|never)'){throw 'WINDOWS_TIME_UNSYNCHRONIZED'}
  $m=Measure-Ntp $c.expected_source;foreach($k in $m.Keys){$h[$k]=$m[$k]};$h.actual_source=$c.expected_source;$h.sampled_uptime_ms=[DarshanSiteTimeNative]::GetTickCount64();$h.sampled_at_utc=[DateTime]::UtcNow.ToString('o');$h.utc_accuracy='site-relative'
  if([Math]::Abs($h.offset_ms)+$h.error_bound_ms -gt $c.max_offset_ms -or $h.error_bound_ms -gt $c.max_error_bound_ms){throw 'TIME_OFFSET_OR_ERROR_BOUND'}
  $h.status='healthy';$h.reason='SITE_AGREEMENT_MEASURED'
 }catch{$h.status='waiting';$h.reason=$_.Exception.Message;$h.utc_accuracy='unknown'}
 if($c.dependencies){$reports=@();foreach($peer in $c.dependencies){$reports+=Get-SignedDependencyHealth $c $peer};$h.dependency_health=$reports;$bad=@($reports|Where-Object status -ne 'healthy');if($bad.Count){$h.status='waiting';$h.reason='DEPENDENCY_TIME_UNAVAILABLE:'+ $bad[0].id;$h.utc_accuracy='unknown'}}
 Write-Atomic $c.health_file $h;$h|ConvertTo-Json -Depth 6;if($h.status -ne 'healthy'){exit 2}
}catch{[Console]::Error.WriteLine($_.Exception.Message);exit 2}
