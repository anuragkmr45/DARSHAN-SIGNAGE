$ErrorActionPreference='Stop'
$r='C:\Users\Aayush Kumar\AppData\Local\DARSHAN-TDQA-20261129-recheck'
$state=Get-Content (Join-Path $r 'gates-integrated-v11-state.json') -Raw|ConvertFrom-Json
if($state.Status -ne 'PASS' -or $state.Source -ne '19b52ac239318bab945dc01b50e8932b46d9ec7a'){throw 'Exact Gate11 terminal PASS required'}
$expected=@('build','test:unit','test:integration','test:fault','package:win')
foreach($gate in $expected){$step=@($state.Steps|Where-Object {$_.Gate -eq $gate});if($step.Count -ne 1 -or $step[0].ExitCode -ne 0){throw ('Missing passing gate '+$gate)}}
$player=Join-Path $r 'source\darshan-player'
$build=Join-Path $player 'build'
$setup=@(Get-ChildItem $build -File -Filter '*.exe')
if($setup.Count -ne 1){throw 'Ambiguous final installer'}
$artifacts=@($setup[0],(Get-Item (Join-Path $build 'win-unpacked\resources\app.asar')),(Get-Item (Join-Path $build 'win-unpacked\DARSHAN-Player.exe')))
$records=@($artifacts|ForEach-Object {@{Path=$_.FullName;Length=$_.Length;LastWriteTimeUtc=$_.LastWriteTimeUtc.ToString('o');SHA256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()}})
$manifest=Join-Path $r 'live-integrated-player-source-v11-2026-11-29.sha256'
$count=0;$bad=@()
foreach($line in (Get-Content -LiteralPath $manifest)){
 if($line -notmatch '^([a-f0-9]{64})  (.+)$'){throw 'Invalid source manifest row'}
 $expectedHash=$Matches[1];$relative=$Matches[2];$path=Join-Path $player $relative;$count++
 if(-not(Test-Path -LiteralPath $path -PathType Leaf)){$bad+=$relative;continue}
 if((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expectedHash){$bad+=$relative}
}
@{Time=[DateTime]::UtcNow.ToString('o');Source=$state.Source;GateStatus=$state.Status;WorkerPid=$state.WorkerPid;SourceFiles=$count;SourceMismatches=$bad;SourceManifestSHA256=(Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash.ToLowerInvariant();Artifacts=$records}|ConvertTo-Json -Depth 5
