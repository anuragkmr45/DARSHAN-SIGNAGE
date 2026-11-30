# Read-only offline behavioral regression: parse production script, execute only its
# task ownership predicate; never invoke provisioning, registry, clock or tasks.
$ErrorActionPreference='Stop'
$source=Join-Path $PSScriptRoot 'Provision-SiteTime.ps1'
$tokens=$null;$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($source,[ref]$tokens,[ref]$errors)
if($errors.Count){throw ($errors|Out-String)}
$function=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-OwnedCollectorTask'},$true)
if(!$function){throw 'Production ownership guard missing'}
. ([scriptblock]::Create($function.Extent.Text))
$root='C:\ProgramData\DARSHAN\site-time';$collector=Join-Path $root 'Collect-SiteTime.ps1';$exe='C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
function Task([string]$arguments){[pscustomobject]@{Actions=@([pscustomobject]@{Arguments=$arguments;Execute=$exe;WorkingDirectory=$root});Principal=[pscustomobject]@{UserId='SYSTEM'}}}
$count=0
foreach($argsText in @(( '-NoProfile -NonInteractive -File "'+$collector+'"'),('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+$collector+'"'))){
 Assert-OwnedCollectorTask (Task $argsText) $collector $root $exe;$count++
}
$good='-NoProfile -NonInteractive -File "'+$collector+'"'
foreach($variant in @('argument','executable','directory','principal','multiple','legacy-extra')){
 $task=Task $good
 switch($variant){
  argument {$task.Actions[0].Arguments='-File "C:\unrelated.ps1"'}
  executable {$task.Actions[0].Execute='C:\unrelated.exe'}
  directory {$task.Actions[0].WorkingDirectory='C:\unrelated'}
  principal {$task.Principal.UserId='ordinary-user'}
  multiple {$task.Actions+= $task.Actions[0]}
  legacy-extra {$task.Actions[0].Arguments='-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+$collector+'" -Extra'}
 }
 $rejected=$false
 try{Assert-OwnedCollectorTask $task $collector $root $exe}catch{$rejected=$true}
 if(!$rejected){throw "Unrelated task accepted: $variant"};$count++
}
$actions=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.CommandAst] -and $n.GetCommandName() -eq 'New-ScheduledTaskAction'},$true))
if($actions.Count -ne 1){throw 'Unexpected task registration shape'}
if($actions[0].Extent.Text -match '(?i)ExecutionPolicy|Bypass'){throw 'New task must inherit approved execution policy'}
if($actions[0].Extent.Text -notmatch [regex]::Escape('-NoProfile -NonInteractive -File')){throw 'Expected inherited-policy command absent'}
$count++
$text=[IO.File]::ReadAllText($source)
if($text -match '(?i)Set-ExecutionPolicy'){throw 'Provisioner must never lower execution policy'}
$blocked=$text.IndexOf("if(`$effectiveExecutionPolicy -eq 'Restricted')")
$mutation=$text.IndexOf('function Protect-Directory')
if($blocked -lt 0 -or $blocked -gt $mutation){throw 'Restricted policy must block before mutation'}
$count++
@{status='PASS';assertions=$count;scope='read-only production AST and exact task ownership guard';provisioned=$false}|ConvertTo-Json
