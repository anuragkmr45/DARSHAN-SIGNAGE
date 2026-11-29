$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$r=$PSScriptRoot;$owner=[IO.File]::ReadAllText((Join-Path $r 'ownership.json'))|ConvertFrom-Json
$v=[ordered]@{Status='RUNNING';Source='77441dde2a357ba767f0507fe01c5ac9da64ed51';StartedUtc=[DateTime]::UtcNow.ToString('o');Session=(Get-Process -Id $PID).SessionId;Samples=@();Error=$null;PolicyRestored=$false}
function Save {[IO.File]::WriteAllText((Join-Path $r 'idle-result.json'),($v|ConvertTo-Json -Depth 8))}
function Power([string[]]$a){$s=(& "$env:SystemRoot\System32\powercfg.exe" @a 2>&1|Out-String);if($LASTEXITCODE -ne 0){throw ('powercfg failed: '+$s)};return $s}
function Indices($text){$values=@();foreach($kind in @('AC','DC')){$m=[regex]::Match($text,('(?im)^\s*Current '+$kind+' Power Setting Index:\s*0x([0-9a-f]{8})\s*$'));if(!$m.Success){throw ('Missing current '+$kind+' sleep index')};$values+=[Convert]::ToUInt32($m.Groups[1].Value,16)};return $values}
$scheme=$null;$old=$null;$sub='238c9fa8-0aad-41ed-83f4-97be242c8f20';$setting='29f6c1db-86da-48c5-9fdb-f2b67b1f44da'
try {
 if($env:COMPUTERNAME -ne 'ANURAGKMR45' -or $owner.Root -ine $r -or $owner.Sid -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -or $v.Session -eq 0){throw 'Interactive owner mismatch'}
 $exe=Join-Path $owner.ProgramDirectory 'DARSHAN-Player.exe';if((Get-FileHash $exe).Hash -ine $owner.ExeSha256){throw 'Candidate mismatch'}
 $env:DARSHAN_RUNTIME_ROOT=$r;$env:DARSHAN_CONFIG_PATH=Join-Path $r 'config.json';$env:DARSHAN_CACHE_PATH=Join-Path $r 'cache';$env:DARSHAN_MTLS_CERT_DIR=Join-Path $r 'certs'
 $config=@{apiBase='https://127.0.0.1:34443';wsUrl='wss://127.0.0.1:34443/ws';runtime=@{mode='production'};transportTls=@{enabled=$true;caPath=(Join-Path $r 'fixture-ca.crt');strictCertificateValidation=$true};livePlayback=@{enabled=$false};cache=@{path=(Join-Path $r 'cache');maxBytes=268435456};power=@{preventBlanking=$true}}
 [IO.File]::WriteAllText($env:DARSHAN_CONFIG_PATH,($config|ConvertTo-Json -Depth 5));if(!@(Get-Process DARSHAN-Player -ErrorAction SilentlyContinue|Where-Object {$_.Path -ieq $exe -and $_.SessionId -eq $v.Session}).Count){Start-Process $exe|Out-Null}
 $deadline=[DateTime]::UtcNow.AddSeconds(40);do{$main=@(Get-Process DARSHAN-Player -ErrorAction SilentlyContinue|Where-Object {$_.Path -ieq $exe -and $_.SessionId -eq $v.Session -and $_.MainWindowHandle -ne 0});if($main.Count -eq 1){break};Start-Sleep 1}while([DateTime]::UtcNow -lt $deadline)
 if($main.Count -ne 1){throw 'No visible player window in interactive session'};$v.MainPid=$main[0].Id;$v.WindowHandle=$main[0].MainWindowHandle.ToInt64()
 Add-Type 'using System;using System.Runtime.InteropServices;public static class IdleQaNative{[StructLayout(LayoutKind.Sequential)]public struct LASTINPUTINFO{public uint cbSize;public uint dwTime;}[DllImport("user32.dll")]public static extern bool GetLastInputInfo(ref LASTINPUTINFO p);public static uint Last(){LASTINPUTINFO i=new LASTINPUTINFO();i.cbSize=(uint)Marshal.SizeOf(i);if(!GetLastInputInfo(ref i))throw new Exception("GetLastInputInfo");return i.dwTime;}}'
 $scheme=[regex]::Match((Power @('/getactivescheme')),'[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}').Value;if(!$scheme){throw 'Active scheme unresolved'}
 $original=Power @('/query',$scheme,$sub,$setting);$old=Indices $original;$v.OriginalPolicy=@{Scheme=$scheme;AcSeconds=$old[0];DcSeconds=$old[1];Raw=$original};Save
 Power @('/setacvalueindex',$scheme,$sub,$setting,'60')|Out-Null;Power @('/setdcvalueindex',$scheme,$sub,$setting,'60')|Out-Null;Power @('/setactive',$scheme)|Out-Null
 $now=Indices (Power @('/query',$scheme,$sub,$setting));if($now[0] -ne 60 -or $now[1] -ne 60){throw '60-second sleep policy not active'};$v.TestSleepSeconds=60;$v.MeasurementStartedUtc=[DateTime]::UtcNow.ToString('o');$first=[IdleQaNative]::Last();$v.LastInputTick=$first;$clock=[Diagnostics.Stopwatch]::StartNew();Save
 while($clock.Elapsed.TotalSeconds -lt 185){
  $last=[IdleQaNative]::Last();$tick=[uint32]([Environment]::TickCount -band 0xffffffffL);$idle=([long]$tick-[long]$last+4294967296L)%4294967296L
  $req=Power @('/requests');$entries=@($req -split "`r?`n"|Where-Object {$_ -match '^\[(PROCESS|DRIVER|SERVICE)\]'})
  $other=@($entries|Where-Object {$_ -notmatch [regex]::Escape('DARSHAN-Player.exe')})
  $v.Samples+=@{Utc=[DateTime]::UtcNow.ToString('o');ElapsedSeconds=[Math]::Round($clock.Elapsed.TotalSeconds,2);IdleMs=$idle;LastInputTick=$last;PowerRequests=$req;OtherRequestCount=$other.Count;MainAlive=[bool](Get-Process -Id $v.MainPid -ErrorAction SilentlyContinue)};Save;Start-Sleep 10
 }
 $v.ElapsedSeconds=$clock.Elapsed.TotalSeconds;$v.MeasurementEndedUtc=[DateTime]::UtcNow.ToString('o')
 $events=@(Get-WinEvent -FilterHashtable @{LogName='System';ProviderName='Microsoft-Windows-Kernel-Power';Id=42;StartTime=([DateTime]::Parse($v.MeasurementStartedUtc).ToLocalTime())} -ErrorAction SilentlyContinue);$v.SleepEvents=@($events|Select-Object Id,@{N='Utc';E={$_.TimeCreated.ToUniversalTime().ToString('o')}})
 if(@($v.Samples|Where-Object {$_.LastInputTick -ne $first}).Count){$v.Status='INCONCLUSIVE';$v.Error='User input occurred during measurement'}
 elseif(@($v.Samples|Where-Object {$_.OtherRequestCount -gt 0}).Count){$v.Status='INCONCLUSIVE';$v.Error='Another process/service/driver held a power request'}
 elseif($events.Count -or @($v.Samples|Where-Object {!$_.MainAlive -or $_.PowerRequests -notmatch 'DARSHAN-Player.exe'}).Count){$v.Status='FAIL';$v.Error='Sleep or missing player power request/process'}
 elseif($v.Samples[-1].IdleMs -lt 180000){$v.Status='INCONCLUSIVE';$v.Error='Idle duration below180seconds'}else{$v.Status='PASS'}
} catch {$v.Status='FAIL';$v.Error=$_.Exception.Message}
finally {
 if($scheme -and $old){try{Power @('/setacvalueindex',$scheme,$sub,$setting,([string]$old[0]))|Out-Null;Power @('/setdcvalueindex',$scheme,$sub,$setting,([string]$old[1]))|Out-Null;Power @('/setactive',$scheme)|Out-Null;$restored=Indices (Power @('/query',$scheme,$sub,$setting));$v.PolicyRestored=($restored[0] -eq $old[0] -and $restored[1] -eq $old[1]);if(!$v.PolicyRestored){$v.Status='FAIL';$v.Error='Power policy restoration mismatch'}}catch{$v.Status='FAIL';$v.Error='Policy restoration failed: '+$_.Exception.Message}}
 $v.CompletedUtc=[DateTime]::UtcNow.ToString('o');Save
}
