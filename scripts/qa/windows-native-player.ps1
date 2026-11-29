#requires -Version 5.1
<#
Task-owned native QA harness. Run under the Windows user being tested.
prepare requires an exact existing candidate EXE and public TLS CA. No action
installs software, changes machine environment, disables TLS, or deletes an
external Electron profile. launch creates a MANUAL interactive task only.
Example: .\windows-native-player.ps1 prepare -ExePath 'C:\...\DARSHAN-Player.exe' -CaSource 'C:\...\fixture-ca.crt'
#>
[CmdletBinding()]
param(
  [Parameter(Position=0,Mandatory=$true)]
  [ValidateSet('prepare','doctor','pair-request','pair-submit','launch','observe','cleanup')][string]$Action,
  [string]$QaRoot = 'C:\Users\Aayush Kumar\AppData\Local\DARSHAN-TDQA-20261128',
  [string]$ExePath,
  [string]$CaSource,
  [string]$PairingCode,
  [string]$ApiBase = 'https://192.168.1.9:34443',
  [string]$WsUrl = 'wss://192.168.1.9:34443/ws',
  [string]$DeploymentId = 'native-qa-d0407bcbd93a',
  [string]$ExpectedServerId = 'native-qa-api-d0407bcbd93a',
  [string]$EnvironmentName = 'development',
  [switch]$NoDesktopCapture
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $identity.User.Value
$QaRoot = [IO.Path]::GetFullPath($QaRoot).TrimEnd('\')
$localRoot = [IO.Path]::GetFullPath($env:LOCALAPPDATA).TrimEnd('\')
if ((Split-Path $QaRoot -Parent) -ine $localRoot -or (Split-Path $QaRoot -Leaf) -notlike 'DARSHAN-TDQA-*') {
  throw 'QaRoot must be a DARSHAN-TDQA-* direct child of this user LOCALAPPDATA.'
}
$control = Join-Path $QaRoot '.tdqa-control'
$manifestPath = Join-Path $control 'manifest.json'
$utf8 = New-Object Text.UTF8Encoding($false)
$pathEnvironment = [ordered]@{
  DARSHAN_RUNTIME_ROOT = $QaRoot
  DARSHAN_CONFIG_PATH = (Join-Path $QaRoot 'config.json')
  DARSHAN_CACHE_PATH = (Join-Path $QaRoot 'cache')
  DARSHAN_MTLS_CERT_DIR = (Join-Path $QaRoot 'certs')
}

function Assert-PlainPath([string]$Path) {
  $cursor = [IO.Path]::GetFullPath($Path)
  while ($cursor) {
    if (Test-Path -LiteralPath $cursor) {
      if ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Reparse path refused: $cursor" }
    }
    $parent = Split-Path $cursor -Parent
    if ($parent -eq $cursor) { break }
    $cursor = $parent
  }
}
function Write-Json([string]$Path, $Value, [switch]$New) {
  Assert-PlainPath $Path
  $bytes = $utf8.GetBytes(($Value | ConvertTo-Json -Depth 18))
  $mode = [IO.FileMode]::Create
  if ($New) { $mode = [IO.FileMode]::CreateNew }
  $stream = [IO.File]::Open($Path, $mode, [IO.FileAccess]::Write, [IO.FileShare]::None)
  try { $stream.Write($bytes,0,$bytes.Length) } finally { $stream.Dispose() }
}
function Read-RunEntries {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Run')
  if (-not $key) { return @() }
  try {
    return @($key.GetValueNames() | ForEach-Object { [pscustomobject]@{
      Name=$_; Kind=$key.GetValueKind($_).ToString(); Value=$key.GetValue($_,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    } })
  } finally { $key.Dispose() }
}
function Read-AppDataDirectories {
  return @(@($env:APPDATA,$env:LOCALAPPDATA) | Select-Object -Unique | ForEach-Object {
    Get-ChildItem -LiteralPath $_ -Directory -Force | Select-Object FullName,CreationTimeUtc,LastWriteTimeUtc
  })
}
function Assert-Selectors {
  # An explicit site profile still overrides runtime config; never consume one.
  foreach ($name in @('DARSHAN_PLAYER_CONFIG_FILE','SIGNHEX_PLAYER_CONFIG_FILE','DARSHAN_DEV_LIVE_CAPABILITY')) {
    foreach ($scope in @('Process','User','Machine')) {
      if ([Environment]::GetEnvironmentVariable($name,$scope)) { throw "Ambient $name in $scope must be reviewed before isolated QA." }
    }
  }
  foreach ($name in @('DARSHAN_AUTOSTART_ENABLED','HEXMON_AUTOSTART_ENABLED')) {
    foreach ($scope in @('Process','User','Machine')) {
      if ([Environment]::GetEnvironmentVariable($name,$scope) -eq 'false') { throw "$name disables native autostart; review before QA." }
    }
  }
  foreach ($name in @('DARSHAN_RUNTIME_MODE','HEXMON_RUNTIME_MODE')) {
    foreach ($scope in @('Process','User','Machine')) {
      $mode = [Environment]::GetEnvironmentVariable($name,$scope)
      if ($mode -and $mode -ne 'qa') { throw "Ambient $name=$mode overrides QA mode; preserved for review." }
    }
  }
}
function Load-Manifest {
  Assert-PlainPath $manifestPath
  if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw 'No owned QA manifest. Run prepare first.' }
  $value = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  if ($value.Purpose -ne 'darshan-native-player-qa' -or $value.Version -ne 1 -or $value.Sid -ne $sid -or $value.Root -ine $QaRoot) { throw 'QA manifest ownership mismatch.' }
  return $value
}
function Assert-Candidate($Manifest) {
  Assert-PlainPath $Manifest.ExePath
  if (-not (Test-Path -LiteralPath $Manifest.ExePath -PathType Leaf) -or (Get-FileHash -LiteralPath $Manifest.ExePath -Algorithm SHA256).Hash -ne $Manifest.ExeSha256) {
    throw 'Candidate executable changed or is missing; do not silently reuse provenance.'
  }
}
function Invoke-Operator($Manifest,[string[]]$Arguments) {
  Assert-Selectors
  Assert-Candidate $Manifest
  $saved = @{}
  try {
    foreach ($entry in $pathEnvironment.GetEnumerator()) { $saved[$entry.Key]=[Environment]::GetEnvironmentVariable($entry.Key,'Process'); [Environment]::SetEnvironmentVariable($entry.Key,$entry.Value,'Process') }
    $stamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ')
    $stdout = Join-Path $control "$Action-$stamp.stdout.txt"
    $stderr = Join-Path $control "$Action-$stamp.stderr.txt"
    $process = Start-Process -FilePath $Manifest.ExePath -ArgumentList $Arguments -WorkingDirectory (Split-Path $Manifest.ExePath -Parent) -PassThru -Wait -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    [pscustomobject]@{Action=$Action;ExitCode=$process.ExitCode;Stdout=$stdout;Stderr=$stderr} | ConvertTo-Json
    if ($process.ExitCode -ne 0) { throw "Operator action exited $($process.ExitCode); inspect owned output files." }
  } finally {
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name,$saved[$name],'Process') }
  }
}
function Candidate-Processes($Manifest) {
  return @(Get-CimInstance Win32_Process -Filter "Name='DARSHAN-Player.exe'" | Where-Object {
    $_.ExecutablePath -and $_.ExecutablePath -ieq $Manifest.ExePath -and $_.CreationDate.ToUniversalTime() -ge [DateTime]::Parse($Manifest.CreatedUtc).ToUniversalTime()
  } | ForEach-Object {
    $owner = Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid
    if ($owner.Sid -eq $Manifest.Sid) { $_ }
  })
}
function Owned-Tree([string]$Directory) {
  Assert-PlainPath $Directory
  foreach ($item in @(Get-ChildItem -LiteralPath $Directory -Force)) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Owned tree contains a reparse item; preserved: $($item.FullName)" }
    $item
    if ($item.PSIsContainer) { Owned-Tree $item.FullName }
  }
}

Assert-PlainPath $QaRoot
if ($Action -eq 'prepare') {
  Assert-Selectors
  if (-not $ExePath -or -not $CaSource) { throw 'prepare requires -ExePath and -CaSource.' }
  $ExePath = [IO.Path]::GetFullPath($ExePath)
  $CaSource = [IO.Path]::GetFullPath($CaSource)
  Assert-PlainPath $ExePath; Assert-PlainPath $CaSource
  if ((Split-Path $ExePath -Leaf) -ine 'DARSHAN-Player.exe' -or -not (Test-Path -LiteralPath $ExePath -PathType Leaf)) { throw 'Expected an existing DARSHAN-Player.exe.' }
  if (-not (Test-Path -LiteralPath $CaSource -PathType Leaf)) { throw 'Public TLS CA does not exist.' }
  $caTarget = Join-Path $QaRoot 'fixture-ca.crt'
  Assert-PlainPath $caTarget
  if ((Test-Path -LiteralPath $caTarget) -and (Get-FileHash -LiteralPath $caTarget).Hash -ne (Get-FileHash -LiteralPath $CaSource).Hash) { throw 'Existing fixture-ca.crt differs; preserved.' }
  foreach ($leaf in @('.tdqa-control','config.json','device-state.json','pairing-credential','cache','certs')) {
    if (Test-Path -LiteralPath (Join-Path $QaRoot $leaf)) { throw "Existing reserved path is not adopted or overwritten: $leaf" }
  }
  $rootCreated = -not (Test-Path -LiteralPath $QaRoot)
  if ($rootCreated) { [void](New-Item -ItemType Directory -Path $QaRoot) }
  [void](New-Item -ItemType Directory -Path $control)
  $baseline = [ordered]@{ AppDataDirectories=@(Read-AppDataDirectories); Run=@(Read-RunEntries); Environment=@() }
  foreach ($entry in $pathEnvironment.GetEnumerator()) {
    $baseline.Environment += [pscustomobject]@{ Name=$entry.Key; User=[Environment]::GetEnvironmentVariable($entry.Key,'User'); Process=[Environment]::GetEnvironmentVariable($entry.Key,'Process'); Machine=[Environment]::GetEnvironmentVariable($entry.Key,'Machine') }
  }
  Write-Json (Join-Path $control 'baseline.json') $baseline -New
  [void](New-Item -ItemType Directory -Path (Join-Path $QaRoot 'cache'))
  [void](New-Item -ItemType Directory -Path (Join-Path $QaRoot 'certs'))
  $caCreated = $false
  if (Test-Path -LiteralPath $caTarget) {
    if ((Get-FileHash -LiteralPath $caTarget).Hash -ne (Get-FileHash -LiteralPath $CaSource).Hash) { throw 'Existing fixture-ca.crt differs; preserved.' }
  } else { [IO.File]::Copy($CaSource,$caTarget,$false); $caCreated=$true }
  $config = [ordered]@{
    apiBase=$ApiBase; wsUrl=$WsUrl; deviceId=''; runtime=@{mode='qa'}; livePlayback=@{enabled=$false}
    environment=@{name=$EnvironmentName; compatibilityGeneration=1}
    transportTls=@{enabled=$true;caPath=$caTarget;strictCertificateValidation=$true}
    mtls=@{enabled=$false;certPath=(Join-Path $QaRoot 'certs\client.crt');keyPath=(Join-Path $QaRoot 'certs\client.key');caPath=(Join-Path $QaRoot 'certs\ca.crt');strictCertificateValidation=$true}
    cache=@{path=(Join-Path $QaRoot 'cache');maxBytes=268435456;prefetchConcurrency=2}
    realtime=@{enabled=$true;signedAuthEnabled=$true}
    observability=@{enabled=$true;bindAddress='127.0.0.1';port=33391;allowRemoteAccess=$false;tlsEnabled=$false}
  }
  if ($DeploymentId) { $config.environment.deploymentId=$DeploymentId }
  if ($ExpectedServerId) { $config.environment.expectedServerId=$ExpectedServerId }
  Write-Json (Join-Path $QaRoot 'config.json') $config -New
  $manifest = [ordered]@{Version=1;Purpose='darshan-native-player-qa';Sid=$sid;User=$identity.Name;Root=$QaRoot;RootCreated=$rootCreated;CreatedUtc=[DateTime]::UtcNow.ToString('o');ExePath=$ExePath;ExeSha256=(Get-FileHash -LiteralPath $ExePath).Hash;CaSha256=(Get-FileHash -LiteralPath $caTarget).Hash;CaCreated=$caCreated;TaskName=('DARSHAN-TDQA-'+[Guid]::NewGuid().ToString('N'));ScriptPath=$PSCommandPath;PathEnvironment=$pathEnvironment;OwnedDirectories=@('cache','certs','.tdqa-control');OwnedRootFiles=@('config.json','device-state.json','pairing-credential')}
  if ($caCreated) { $manifest.OwnedRootFiles += 'fixture-ca.crt' }
  # Save recoverable ownership and environment backup before persistent changes.
  Write-Json $manifestPath $manifest -New
  foreach ($entry in $pathEnvironment.GetEnumerator()) { [Environment]::SetEnvironmentVariable($entry.Key,$entry.Value,'User') }
  [pscustomobject]@{Action='prepare';Root=$QaRoot;Manifest=$manifestPath;ExeSha256=$manifest.ExeSha256;EnvironmentBackup=(Join-Path $control 'baseline.json');NativeAutostart='Not yet exercised'} | ConvertTo-Json
  exit 0
}

$manifest = Load-Manifest
switch ($Action) {
  'doctor' { Invoke-Operator $manifest @('--doctor') }
  'pair-request' { Invoke-Operator $manifest @('--pair-request') }
  'pair-submit' {
    if (-not $PairingCode -or $PairingCode -notmatch '^[A-Za-z0-9-]{4,32}$') { throw 'Provide a bounded pairing code using -PairingCode.' }
    Invoke-Operator $manifest @("--pair=$PairingCode")
  }
  'launch' {
    Assert-Selectors; Assert-Candidate $manifest
    if (@(Candidate-Processes $manifest).Count) { throw 'This owned candidate already has a running process.' }
    # Manual task only: a login trigger would conceal broken native autostart.
    if (Get-ScheduledTask -TaskName $manifest.TaskName -ErrorAction SilentlyContinue) { throw 'Owned launch task already exists; inspect/remove it before launching again.' }
    $wrapper = Join-Path $control 'launch-interactive.ps1'
    $body = @'
$ErrorActionPreference = 'Stop'
$m = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'manifest.json') -Raw | ConvertFrom-Json
foreach ($entry in $m.PathEnvironment.PSObject.Properties) { [Environment]::SetEnvironmentVariable($entry.Name,[string]$entry.Value,'Process') }
Start-Process -FilePath $m.ExePath -WorkingDirectory (Split-Path $m.ExePath -Parent) | Out-Null
Start-Sleep -Seconds 4
& $m.ScriptPath -Action observe -QaRoot $m.Root
'@
    if (Test-Path -LiteralPath $wrapper) { throw 'Existing launch wrapper preserved.' }
    [IO.File]::WriteAllText($wrapper,$body,$utf8)
    $principal = New-ScheduledTaskPrincipal -UserId $manifest.User -LogonType Interactive -RunLevel Limited
    $taskAction = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "'+$wrapper+'"') -WorkingDirectory $QaRoot
    Register-ScheduledTask -TaskName $manifest.TaskName -Action $taskAction -Principal $principal -Description 'Task-owned MANUAL DARSHAN QA first launch; no logon trigger' | Out-Null
    Start-ScheduledTask -TaskName $manifest.TaskName
    [pscustomobject]@{Action='launch';Task=$manifest.TaskName;Trigger='MANUAL only';Requirement='User must already be interactively logged in';Evidence='observe output is written inside .tdqa-control'} | ConvertTo-Json
  }
  'observe' {
    Assert-Candidate $manifest
    $processes = @(Candidate-Processes $manifest)
    $session = (Get-Process -Id $PID).SessionId
    $stamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ')
    $report = [ordered]@{Timestamp=[DateTime]::UtcNow.ToString('o');ObserverSession=$session;UserInteractive=[Environment]::UserInteractive;Processes=@();Run=@(Read-RunEntries);AppDataDirectories=@(Read-AppDataDirectories);DesktopCapture='Not attempted';Health=$null;HealthError=$null}
    foreach ($item in $processes) {
      $p = Get-Process -Id $item.ProcessId -ErrorAction SilentlyContinue
      if ($p) { $report.Processes += [pscustomobject]@{Pid=$p.Id;Session=$p.SessionId;Exe=$item.ExecutablePath;CommandLine=$item.CommandLine;WindowHandle=$p.MainWindowHandle.ToInt64();WindowTitle=$p.MainWindowTitle} }
    }
    if (-not $NoDesktopCapture -and [Environment]::UserInteractive -and @($report.Processes | Where-Object {$_.Session -eq $session -and $_.WindowHandle -ne 0}).Count) {
      Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing
      $bounds = [Windows.Forms.SystemInformation]::VirtualScreen
      $bitmap = New-Object Drawing.Bitmap($bounds.Width,$bounds.Height)
      $graphics = [Drawing.Graphics]::FromImage($bitmap)
      try {
        $graphics.CopyFromScreen($bounds.Left,$bounds.Top,0,0,$bounds.Size)
        $imagePath = Join-Path $control "desktop-$stamp.png"
        $bitmap.Save($imagePath,[Drawing.Imaging.ImageFormat]::Png)
        $report.DesktopCapture=@{Path=$imagePath;Bounds=@{Left=$bounds.Left;Top=$bounds.Top;Width=$bounds.Width;Height=$bounds.Height};Scope='Interactive session desktop pixels; physical panel/audio not proved'}
      } finally { $graphics.Dispose();$bitmap.Dispose() }
    } else { $report.DesktopCapture='Unavailable: no owned visible window in observer interactive session, or capture disabled' }
    try { $report.Health=Invoke-RestMethod -Uri 'http://127.0.0.1:33391/healthz' -TimeoutSec 10 } catch { $report.HealthError=$_.Exception.Message }
    $output = Join-Path $control "observe-$stamp.json"
    Write-Json $output $report -New
    [pscustomobject]@{Action='observe';Evidence=$output;OwnedProcesses=$report.Processes.Count;DesktopCapture=$report.DesktopCapture;ReceiptProof='Correlate backend exact revision/content_epoch phases separately; health is not renderer proof'} | ConvertTo-Json -Depth 6
  }
  'cleanup' {
    $baseline = Get-Content -LiteralPath (Join-Path $control 'baseline.json') -Raw | ConvertFrom-Json
    $conflicts = @()
    $task = Get-ScheduledTask -TaskName $manifest.TaskName -ErrorAction SilentlyContinue
    if ($task) {
      $expectedWrapper = Join-Path $control 'launch-interactive.ps1'
      if (@($task.Actions | Where-Object {$_.Arguments -like ('*"'+$expectedWrapper+'"*')}).Count -ne 1) { throw 'Task action changed; preserved for review.' }
      Stop-ScheduledTask -TaskName $manifest.TaskName -ErrorAction SilentlyContinue
      Unregister-ScheduledTask -TaskName $manifest.TaskName -Confirm:$false
    }
    # Only matching candidate processes created since prepare, owned by this SID.
    $processes = @(Candidate-Processes $manifest)
    if ($processes.Count) { Assert-Candidate $manifest }
    foreach ($p in $processes) {
      # Stopping the main process can also exit children captured above.
      try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop }
      catch {
        if ($_.CategoryInfo.Category -ne [Management.Automation.ErrorCategory]::ObjectNotFound -or
            (Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue)) { throw }
      }
      if (Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue) { Wait-Process -Id $p.ProcessId -Timeout 10 -ErrorAction Stop }
    }
    foreach ($before in $baseline.Environment) {
      $current = [Environment]::GetEnvironmentVariable($before.Name,'User')
      $expected = $manifest.PathEnvironment.($before.Name)
      if ($current -ceq $expected) { [Environment]::SetEnvironmentVariable($before.Name,$before.User,'User') }
      elseif ($current -ceq $before.User) { } # A prior interrupted cleanup already restored it.
      else { $conflicts += "User environment changed externally; preserved: $($before.Name)" }
    }
    $runKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Run',$true)
    if ($runKey) {
      try {
        foreach ($name in $runKey.GetValueNames()) {
          $value = $runKey.GetValue($name,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
          if ($value -isnot [string] -or $value.Trim().Trim('"') -ine $manifest.ExePath) { continue }
          $previous = @($baseline.Run | Where-Object {$_.Name -ceq $name})
          if ($previous.Count -eq 0) { $runKey.DeleteValue($name,$false) }
          elseif ($previous.Count -eq 1) { $runKey.SetValue($name,$previous[0].Value,[Enum]::Parse([Microsoft.Win32.RegistryValueKind],$previous[0].Kind)) }
        }
      } finally { $runKey.Dispose() }
    }
    # Validate all owned trees BEFORE deleting anything. Unknown root siblings
    # and external Electron AppData profiles are never recursively removed.
    $trees = @()
    foreach ($leaf in $manifest.OwnedDirectories) {
      if ($leaf -notin @('cache','certs','.tdqa-control')) { throw 'Unknown owned directory entry.' }
      $directory = Join-Path $QaRoot $leaf
      if (Test-Path -LiteralPath $directory) { $trees += @(Owned-Tree $directory) }
    }
    foreach ($leaf in $manifest.OwnedRootFiles) {
      if ($leaf -notin @('config.json','device-state.json','pairing-credential','fixture-ca.crt')) { throw 'Unknown owned file entry.' }
      Assert-PlainPath (Join-Path $QaRoot $leaf)
    }
    if ($conflicts.Count) { Write-Json (Join-Path $control 'cleanup-conflicts.json') $conflicts; throw 'Cleanup conflicts preserved with ownership evidence; inspect cleanup-conflicts.json.' }
    $controlPrefix = $control.TrimEnd('\') + '\'
    foreach ($item in @($trees | Where-Object {-not $_.PSIsContainer -and -not $_.FullName.StartsWith($controlPrefix,[StringComparison]::OrdinalIgnoreCase)})) { Remove-Item -LiteralPath $item.FullName -Force }
    foreach ($leaf in $manifest.OwnedRootFiles) { $file=Join-Path $QaRoot $leaf; if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force } }
    foreach ($item in @($trees | Where-Object {$_.PSIsContainer -and -not $_.FullName.StartsWith($controlPrefix,[StringComparison]::OrdinalIgnoreCase)} | Sort-Object {$_.FullName.Length} -Descending)) { Remove-Item -LiteralPath $item.FullName -Force }
    foreach ($leaf in @('cache','certs')) { $directory=Join-Path $QaRoot $leaf; if (Test-Path -LiteralPath $directory) { Remove-Item -LiteralPath $directory -Force } }
    # Keep recovery/ownership evidence until every runtime deletion succeeds.
    foreach ($item in @($trees | Where-Object {-not $_.PSIsContainer -and $_.FullName.StartsWith($controlPrefix,[StringComparison]::OrdinalIgnoreCase)})) { Remove-Item -LiteralPath $item.FullName -Force }
    foreach ($item in @($trees | Where-Object {$_.PSIsContainer -and $_.FullName.StartsWith($controlPrefix,[StringComparison]::OrdinalIgnoreCase)} | Sort-Object {$_.FullName.Length} -Descending)) { Remove-Item -LiteralPath $item.FullName -Force }
    Remove-Item -LiteralPath $control -Force
    if ($manifest.RootCreated -and @(Get-ChildItem -LiteralPath $QaRoot -Force).Count -eq 0) { Remove-Item -LiteralPath $QaRoot -Force }
    [pscustomobject]@{Action='cleanup';OwnedRoot=$QaRoot;ExternalAppDataProfiles='Preserved: compare baseline/observe evidence and review separately';CandidateExecutable='Preserved (borrowed artifact)';UserEnvironment='Restored including absent values';NativeLoginItem='Only exact candidate target values restored/removed'} | ConvertTo-Json
  }
}
