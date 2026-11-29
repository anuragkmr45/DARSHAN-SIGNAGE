$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=$PSScriptRoot;$node=Join-Path $r 'node-v20.20.2-win-x64\node.exe';$npm=Join-Path $r 'node-v20.20.2-win-x64\node_modules\npm\bin\npm-cli.js';$player=Join-Path $r 'source\darshan-player'
$env:PATH=(Split-Path $node)+';C:\Program Files\Git\usr\bin;'+$env:PATH
$env:npm_config_cache=Join-Path $r 'npm-cache';$env:ELECTRON_CACHE=Join-Path $r 'electron-cache';$env:ELECTRON_BUILDER_CACHE=Join-Path $r 'builder-cache';$env:NODE_OPTIONS='--max-old-space-size=1536'
$env:APPDATA=Join-Path $r 'test-AppData\Roaming';$env:LOCALAPPDATA=Join-Path $r 'test-AppData\Local';$env:TEMP=Join-Path $r 'test-temp';$env:TMP=$env:TEMP
foreach($p in @($env:APPDATA,$env:LOCALAPPDATA,$env:TEMP)){New-Item -ItemType Directory -Path $p -Force | Out-Null}
foreach($name in @('DARSHAN_RUNTIME_ROOT','DARSHAN_CONFIG_PATH','DARSHAN_CACHE_PATH','DARSHAN_MTLS_CERT_DIR','DARSHAN_PLAYER_CONFIG_FILE','SIGNHEX_PLAYER_CONFIG_FILE','HEXMON_CONFIG_PATH')){[Environment]::SetEnvironmentVariable($name,$null,'Process')}
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class QaGateExit { [DllImport("kernel32.dll")] public static extern bool GetExitCodeProcess(IntPtr h,out uint c); }'
$state=@{HarnessVersion=11;Purpose='darshan-current-windows-recheck';WorkerPid=$PID;Source='19b52ac239318bab945dc01b50e8932b46d9ec7a';StartedUtc=[DateTime]::UtcNow.ToString('o');Steps=@()}
$state.InheritedPassedGates=@((Get-Content (Join-Path $r 'gates-state-harness-v2.json') -Raw | ConvertFrom-Json).Steps | Where-Object {$_.Gate -eq 'ci' -and $_.ExitCode -eq 0})
try {
 foreach($gate in @('build','test:unit','test:integration','test:fault','package:win')){
  $label=$gate.Replace(':','-');$args=@(('"'+$npm+'"'))
  if($gate -eq 'ci'){$args+=@('ci','--no-audit','--no-fund')}else{$args+=@('run',$gate)}
  $step=@{Gate=$gate;StartedUtc=[DateTime]::UtcNow.ToString('o');Stdout=(Join-Path $r ('integrated-v11-'+$label+'.stdout.log'));Stderr=(Join-Path $r ('integrated-v11-'+$label+'.stderr.log'))}
  $state.ActiveGate=$gate;$state | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $r 'gates-integrated-v11-state.json') -Encoding UTF8
  $p=Start-Process -FilePath $node -ArgumentList $args -WorkingDirectory $player -RedirectStandardOutput $step.Stdout -RedirectStandardError $step.Stderr -PassThru
  $nativeHandle=$p.Handle
  $state.ActivePid=$p.Id;$state | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $r 'gates-integrated-v11-state.json') -Encoding UTF8
  $p.WaitForExit();[uint32]$exitCode=0;if(-not [QaGateExit]::GetExitCodeProcess($nativeHandle,[ref]$exitCode)){throw 'Native exit-code query failed'};$step.ExitCode=$exitCode;$step.EndedUtc=[DateTime]::UtcNow.ToString('o');$state.Steps+= $step
  $state | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $r 'gates-integrated-v11-state.json') -Encoding UTF8
  if($exitCode -ne 0){throw ('Gate failed: '+$gate+' exit '+$exitCode)}
 }
 $state.Status='PASS'
}catch{$state.Status='FAIL';$state.Error=$_.Exception.Message}
finally{$state.EndedUtc=[DateTime]::UtcNow.ToString('o');$state | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $r 'gates-integrated-v11-state.json') -Encoding UTF8}
