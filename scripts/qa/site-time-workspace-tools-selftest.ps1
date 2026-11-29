# Functional Windows PowerShell5.1 tests of exact copied staging tools.
# No product source, real credentials, application profiles or network access.
[CmdletBinding()]
param([string]$PayloadDirectory=$PSScriptRoot,[switch]$CleanupOnSuccess)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$payload=[IO.Path]::GetFullPath($PayloadDirectory)
$manifest=[IO.File]::ReadAllText((Join-Path $payload 'payload-manifest.json'))|ConvertFrom-Json
if($manifest.owner -cne 'site-time-workspace-tools-selftest' -or $manifest.schema_version -ne 1){throw 'Unknown QA payload'}
$expectedMembers=@('Verify-Workspace.ps1','Collect-Output.ps1','site-time-workspace-tools-selftest.ps1')
if(@($manifest.files).Count -ne 3 -or @($manifest.files.path|Select-Object -Unique).Count -ne 3 -or @($expectedMembers|Where-Object {$_ -notin $manifest.files.path}).Count){throw 'Incomplete or duplicate QA payload'}
foreach($f in $manifest.files){if($f.path -notin @('Verify-Workspace.ps1','Collect-Output.ps1','site-time-workspace-tools-selftest.ps1')){throw 'Unknown payload member'};if((Get-FileHash -LiteralPath (Join-Path $payload $f.path)).Hash -ine $f.sha256){throw 'Payload hash mismatch'}}
$git=(Get-Command git -ErrorAction Stop).Source
$ps=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if(!(Test-Path -LiteralPath $ps)){throw 'Windows PowerShell required'}
$utf8=New-Object Text.UTF8Encoding($false)
$unicode=([string][char]0x03A9)+([string][char]0x6587)
$run=[Guid]::NewGuid().ToString('N')
$script:ownedRoot=Join-Path ([IO.Path]::GetTempPath()) ('DARSHAN Workspace QA '+$unicode+' '+$run)
if(Test-Path -LiteralPath $script:ownedRoot){throw 'Existing QA directory preserved'}
[IO.Directory]::CreateDirectory($script:ownedRoot)|Out-Null
[IO.File]::WriteAllText((Join-Path $script:ownedRoot '.qa-ownership.json'),(@{owner='site-time-workspace-tools-selftest';run_id=$run;root=$script:ownedRoot}|ConvertTo-Json),$utf8)
$script:cases=@()
function Assert($Condition,[string]$Message){if(!$Condition){throw $Message}}
function WriteText([string]$Path,[string]$Text){[IO.Directory]::CreateDirectory((Split-Path $Path -Parent))|Out-Null;[IO.File]::WriteAllText($Path,$Text,$utf8)}
function Invoke-OwnedProcess([string]$Exe,[string[]]$Arguments){
 $info=New-Object Diagnostics.ProcessStartInfo;$info.FileName=$Exe
 foreach($a in $Arguments){if($a.Contains('"')){throw 'Unexpected quote in owned fixture argument'}}
 $info.Arguments=($Arguments|ForEach-Object {'"'+$_+'"'}) -join ' '
 $info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
 $info.StandardOutputEncoding=$utf8;$info.StandardErrorEncoding=$utf8
 foreach($key in @($info.EnvironmentVariables.Keys)){if($key -like 'GIT_*'){$info.EnvironmentVariables.Remove($key)}}
 $info.EnvironmentVariables['GIT_CONFIG_NOSYSTEM']='1';$info.EnvironmentVariables['GIT_CONFIG_GLOBAL']='NUL';$info.EnvironmentVariables['GIT_ATTR_NOSYSTEM']='1';$info.EnvironmentVariables['GIT_TERMINAL_PROMPT']='0'
 $p=New-Object Diagnostics.Process;$p.StartInfo=$info
 try{
  if(!$p.Start()){throw 'Cannot start owned helper'}
  $stdout=$p.StandardOutput.ReadToEndAsync();$stderr=$p.StandardError.ReadToEndAsync()
  if(!$p.WaitForExit(20000)){try{$p.Kill()}catch{};throw 'Owned helper exceeded20s'}
  return @{exit=$p.ExitCode;out=$stdout.GetAwaiter().GetResult();err=$stderr.GetAwaiter().GetResult()}
 }finally{$p.Dispose()}
}
function Git([string]$Repo,[string[]]$Arguments){$r=Invoke-OwnedProcess $git (@('-C',$Repo)+$Arguments);if($r.exit -ne 0){throw ('Owned git failed: '+($Arguments -join ' '))};return $r.out.Trim()}
function Tool($Fixture,[string]$Name,[string[]]$Arguments=@()) {return Invoke-OwnedProcess $ps (@('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',(Join-Path $Fixture.root ('tools\'+$Name)))+$Arguments)}
function NewFixture([string]$Name){
 $root=Join-Path $script:ownedRoot ($Name+' space '+$unicode);$repo=Join-Path $root 'repo'
 [IO.Directory]::CreateDirectory($repo)|Out-Null;[IO.Directory]::CreateDirectory((Join-Path $root 'tools'))|Out-Null
 foreach($n in @('Verify-Workspace.ps1','Collect-Output.ps1')){[IO.File]::Copy((Join-Path $payload $n),(Join-Path $root ('tools\'+$n)),$false)}
 [void](Git $repo @('init','-q'));[void](Git $repo @('config','user.name','Owned Fixture'));[void](Git $repo @('config','user.email','owned@example.invalid'));[void](Git $repo @('config','core.autocrlf','false'));[void](Git $repo @('config','commit.gpgsign','false'))
 WriteText (Join-Path $repo 'app.ts') "export const value = 1;`n"
 [IO.File]::WriteAllBytes((Join-Path $repo 'binary.dat'),[byte[]](0,1,2,3,4,255))
 [void](Git $repo @('add','.'));[void](Git $repo @('commit','-qm','baseline'))
 $base=Git $repo @('rev-parse','HEAD');WriteText (Join-Path $root 'SNAPSHOT.json') (@{source_commit=$base}|ConvertTo-Json)
 $rows=@();foreach($file in Get-ChildItem -LiteralPath $root -File -Recurse -Force){$relative=$file.FullName.Substring($root.Length+1).Replace([char]92,[char]47);$rows+=@{path=$relative;bytes=$file.Length;sha256=(Get-FileHash -LiteralPath $file.FullName).Hash.ToLowerInvariant()}}
 WriteText (Join-Path $root 'TRANSFER_MANIFEST.json') (@{files=$rows}|ConvertTo-Json -Depth 6)
 return @{root=$root;repo=$repo;base=$base}
}
function Case([string]$CaseName,[scriptblock]$Body){try{& $Body;$script:cases+=@{name=$CaseName;status='PASS'}}catch{$script:cases+=@{name=$CaseName;status='FAIL';reason=$_.Exception.Message};}}
Case 'clean standalone transfer under space/unicode path' {
 $f=NewFixture 'clean';$r=Tool $f 'Verify-Workspace.ps1';Assert ($r.exit -eq 0) 'Clean transfer must verify';Assert (($r.out|ConvertFrom-Json).status -eq 'PASS') 'Missing transfer PASS'
}
Case 'tracked corruption is rejected but explicit repo edits are allowed' {
 $f=NewFixture 'corrupt';WriteText (Join-Path $f.repo 'app.ts') 'changed'
 Assert ((Tool $f 'Verify-Workspace.ps1').exit -ne 0) 'Corrupt transfer was accepted'
 Assert ((Tool $f 'Verify-Workspace.ps1' @('-AllowRepoChanges')).exit -eq 0) 'Explicit expected repo edits rejected'
}
Case 'unexpected root transfer file is rejected' {
 $f=NewFixture 'extra';WriteText (Join-Path $f.root 'unexpected.ps1') '# unlisted owned fixture'
 Assert ((Tool $f 'Verify-Workspace.ps1').exit -ne 0) 'Unlisted transfer file silently accepted'
}
Case 'manifest traversal is rejected' {
 $f=NewFixture 'traversal';WriteText (Join-Path $f.root 'TRANSFER_MANIFEST.json') (@{files=@(@{path='../outside';bytes=0;sha256=('0'*64)})}|ConvertTo-Json -Depth 4)
 Assert ((Tool $f 'Verify-Workspace.ps1').exit -ne 0) 'Manifest traversal was accepted'
}
Case 'repo traversal is rejected even when repo changes are allowed' {
 $f=NewFixture 'repo-traversal';WriteText (Join-Path $f.root 'TRANSFER_MANIFEST.json') (@{files=@(@{path='repo/../outside';bytes=0;sha256=('0'*64)})}|ConvertTo-Json -Depth 4)
 Assert ((Tool $f 'Verify-Workspace.ps1' @('-AllowRepoChanges')).exit -ne 0) 'Repo-change exception bypassed manifest traversal validation'
}
Case 'ASCII source export uses portable return paths' {
 $f=NewFixture 'portable';WriteText (Join-Path $f.repo 'app.ts') "export const value = 5;`n"
 $r=Tool $f 'Collect-Output.ps1';Assert ($r.exit -eq 0) ('ASCII source export failed: '+$r.err)
 $m=Get-Content -LiteralPath (Join-Path $f.root 'OUTPUT\return-manifest.json') -Raw -Encoding UTF8|ConvertFrom-Json
 foreach($entry in $m.files){Assert (!$entry.path.Contains('\')) 'Return manifest retained Windows backslash separator'}
}
Case 'external git object alternates are rejected' {
 $f=NewFixture 'alternates';WriteText (Join-Path $f.repo '.git\objects\info\alternates') (Join-Path $script:ownedRoot 'not-an-object-store')
 Assert ((Tool $f 'Verify-Workspace.ps1' @('-AllowRepoChanges')).exit -ne 0) 'External object store accepted'
}
Case 'committed dirty binary and unicode new source roundtrip with bundle' {
 $f=NewFixture 'roundtrip';WriteText (Join-Path $f.repo 'app.ts') "export const value = 2;`n";[void](Git $f.repo @('add','app.ts'));[void](Git $f.repo @('commit','-qm','staging fix'))
 WriteText (Join-Path $f.repo 'app.ts') "export const value = 3;`n";[IO.File]::WriteAllBytes((Join-Path $f.repo 'binary.dat'),[byte[]](0,5,8,255))
 $new='new source '+$unicode+'.test.ts';WriteText (Join-Path $f.repo $new) "// owned unicode fixture`n"
 $r=Tool $f 'Collect-Output.ps1';Assert ($r.exit -eq 0) ('Complete source export failed: '+$r.err)
 $out=Join-Path $f.root 'OUTPUT';$source=Join-Path $out 'source';$report=Get-Content -LiteralPath (Join-Path $out 'export-status.json') -Raw -Encoding UTF8|ConvertFrom-Json
 Assert ($report.status -eq 'COMPLETE') 'Source export incomplete';Assert (Test-Path -LiteralPath (Join-Path $source ('new-source\'+$new))) 'Unicode source filename was not exported intact'
 $manifest=Get-Content -LiteralPath (Join-Path $out 'return-manifest.json') -Raw -Encoding UTF8|ConvertFrom-Json
 foreach($entry in $manifest.files){Assert (!$entry.path.Contains('\')) 'Return manifest must use portable forward slashes';$file=Join-Path $out $entry.path;Assert ((Get-Item -LiteralPath $file).Length -eq $entry.bytes) 'Returned length mismatch';Assert ((Get-FileHash -LiteralPath $file).Hash -ieq $entry.sha256) 'Returned hash mismatch'}
 Assert (Test-Path -LiteralPath (Join-Path $source 'staging-commits.bundle')) 'Committed source bundle missing'
 $restored=Join-Path $f.root 'restored repo';[void](Invoke-OwnedProcess $git @('clone','-q','--no-hardlinks',$f.repo,$restored));[void](Git $restored @('checkout','-q','--detach',$f.base));[void](Git $restored @('apply',(Join-Path $source 'source-changes.patch')))
 Assert ([IO.File]::ReadAllText((Join-Path $restored 'app.ts')) -ceq "export const value = 3;`n") 'Tracked text did not roundtrip'
 Assert ((Get-FileHash -LiteralPath (Join-Path $restored 'binary.dat')).Hash -eq (Get-FileHash -LiteralPath (Join-Path $f.repo 'binary.dat')).Hash) 'Binary patch did not roundtrip'
 [void](Git $restored @('bundle','verify',(Join-Path $source 'staging-commits.bundle')))
 Assert ((Tool $f 'Collect-Output.ps1').exit -ne 0) 'Existing source export was overwritten'
}
foreach($privateName in @('.env','device.key')){Case ('private filename rejected '+$privateName) {
 $f=NewFixture ('secret-'+$privateName.Replace('.',''));WriteText (Join-Path $f.repo $privateName) 'synthetic-invalid-fixture-content-not-a-key-or-credential'
 Assert ((Tool $f 'Collect-Output.ps1').exit -ne 0) 'Private filename was exported'
}}
Case 'opaque untracked input is explicitly NEEDS_REVIEW' {
 $f=NewFixture 'opaque';[IO.File]::WriteAllBytes((Join-Path $f.repo 'owned.dump'),[byte[]](1,2,3))
 $r=Tool $f 'Collect-Output.ps1';Assert ($r.exit -eq 2) 'Skipped opaque source must be nonzero'
 Assert ((Get-Content -LiteralPath (Join-Path $f.root 'OUTPUT\export-status.json') -Raw -Encoding UTF8|ConvertFrom-Json).status -eq 'NEEDS_REVIEW') 'Skipped input was silently complete'
}
$fail=@($script:cases|Where-Object status -eq 'FAIL')
$result=@{schema_version=1;owner='site-time-workspace-tools-selftest';run_id=$run;status=$(if($fail.Count){'FAIL'}else{'PASS'});powershell=$PSVersionTable.PSVersion.ToString();fixture_root=$script:ownedRoot;cases=$script:cases;passed=@($script:cases|Where-Object status -eq 'PASS').Count;failed=$fail.Count;scope='Actual WindowsPS/Git tiny synthetic fixtures only; no product/identity/network qualification';cleanup='RETAINED_OWNED_FIXTURES'}
if($CleanupOnSuccess -and !$fail.Count){try{$own=Get-Content -LiteralPath (Join-Path $script:ownedRoot '.qa-ownership.json') -Raw -Encoding UTF8|ConvertFrom-Json;if($own.run_id -cne $run -or $own.root -cne $script:ownedRoot){throw 'Cleanup ownership changed'};Remove-Item -LiteralPath $script:ownedRoot -Recurse -Force;$result.cleanup='OWNED_FIXTURES_REMOVED'}catch{$result.status='FAIL';$result.cleanup='FAILED_OWNED_FIXTURES_RETAINED';$result.cleanup_error=$_.Exception.Message}}
$resultPath=Join-Path $payload ('workspace-selftest-result-'+$run+'.json')
[IO.File]::WriteAllText($resultPath,($result|ConvertTo-Json -Depth 6),$utf8)
$result|ConvertTo-Json -Depth 6
if($result.status -ne 'PASS'){exit 1}
