# Lossless transport expansion only. Does not install, activate, reset or launch anything.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedManifestSHA256,
    [Parameter(Mandatory=$true)][string]$DestinationParent
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$root=$PSScriptRoot
function Assert-Regular([string]$Path) {
    $i=Get-Item -LiteralPath $Path -Force
    if ($i.PSIsContainer -or ($i.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Unsafe input: $Path" }
}
function Assert-NoReparse([string]$Path) {
    $p=[IO.Path]::GetFullPath($Path)
    while ($p) {
        if (Test-Path -LiteralPath $p) {
            $i=Get-Item -LiteralPath $p -Force
            if ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Reparse path refused: $p" }
        }
        $p=[IO.Path]::GetDirectoryName($p)
    }
}
function Assert-Relative([string]$Name) {
    if (!$Name -or $Name.Length -gt 200) { throw 'Unsafe relative path' }
    foreach ($part in $Name.Split('/')) {
        if ($part -notmatch '^[A-Za-z0-9_@.-]+$' -or $part -in @('.','..') -or $part.EndsWith('.') -or $part -match '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)') { throw "Unsafe relative path: $Name" }
    }
}
function Hash([string]$Path) { Assert-Regular $Path; return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
function Verify-Signature([string]$Data,[string]$Signature) {
    Assert-Regular $Data; Assert-Regular $Signature
    $rsa=New-Object Security.Cryptography.RSACryptoServiceProvider
    try {
        $rsa.FromXmlString('@RELEASE_PUBLIC_XML@')
        if (!$rsa.VerifyData([IO.File]::ReadAllBytes($Data),'SHA256',[IO.File]::ReadAllBytes($Signature))) { throw "Invalid release signature: $Data" }
    } finally { $rsa.Dispose() }
}
Assert-NoReparse $root
$sumPath=Join-Path $root 'COMPACT_SHA256SUMS.txt'
if ((Hash $sumPath) -ine $ExpectedManifestSHA256) { throw 'Compact manifest hash mismatch' }
Verify-Signature $sumPath (Join-Path $root 'COMPACT_SHA256SUMS.sig')
$expected=@{}
foreach ($line in [IO.File]::ReadAllLines($sumPath)) {
    if ($line -notmatch '^([a-f0-9]{64})  (.+)$') { throw 'Invalid compact manifest' }
    $sha=$Matches[1]; $name=$Matches[2]; Assert-Relative $name
    if ($expected.ContainsKey($name)) { throw 'Duplicate compact manifest path' }
    $expected.Add($name,$sha)
}
$actual=@{}
foreach ($i in Get-ChildItem -LiteralPath $root -Recurse -Force) {
    if ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Input links refused' }
    if (!$i.PSIsContainer) {
        $name=$i.FullName.Substring($root.Length+1).Replace('\','/')
        if ($actual.ContainsKey($name)) { throw 'Duplicate compact path' }
        $actual.Add($name,$true)
        if ($name -notin @('COMPACT_SHA256SUMS.txt','COMPACT_SHA256SUMS.sig')) {
            if (!$expected.ContainsKey($name) -or (Hash $i.FullName) -cne $expected[$name]) { throw "Compact file mismatch: $name" }
        }
    }
}
if ($actual.Count -ne $expected.Count+2) { throw 'Compact file closure mismatch' }
foreach ($name in $expected.Keys) { if (!$actual.ContainsKey($name)) { throw "Missing file: $name" } }
$map=Get-Content -LiteralPath (Join-Path $root 'COMPACT-MAP.json') -Raw | ConvertFrom-Json
if ($map.kind -cne 'darshan.compact-offline-transport.v1') { throw 'Unsupported transport format' }
Assert-Relative $map.expandedDirectory
if ($map.expandedDirectory.Contains('/')) { throw 'Output directory must be a leaf name' }
$names=@{}; $parents=@{}; $blobs=@{}; [int64]$expandedBytes=0
foreach ($row in $map.files) {
    Assert-Relative $row.path
    if ($names.ContainsKey($row.path) -or $row.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $row.bytes -lt 0) { throw 'Invalid output mapping' }
    $names.Add($row.path,$true)
    $parts=$row.path.Split('/')
    for ($j=1;$j -lt $parts.Count;$j++) { $parents[($parts[0..($j-1)] -join '/')]= $true }
    $blob='blobs/'+$row.sha256
    if (!$expected.ContainsKey($blob) -or $expected[$blob] -cne $row.sha256) { throw 'Unsigned blob reference' }
    if ((Get-Item -LiteralPath (Join-Path $root $blob)).Length -ne $row.bytes) { throw 'Blob size mismatch' }
    $blobs[$blob]=$true; $expandedBytes += [int64]$row.bytes
}
foreach ($name in $names.Keys) { if ($parents.ContainsKey($name)) { throw 'Output file/directory collision' } }
foreach ($name in $expected.Keys) { if ($name.StartsWith('blobs/') -and !$blobs.ContainsKey($name)) { throw 'Unexpected blob' } }
if ($expandedBytes -ne $map.totalExpandedBytes -or $map.originalManifestSHA256 -cnotmatch '^[a-f0-9]{64}$') { throw 'Output size/manifest mismatch' }
$parent=[IO.Path]::GetFullPath($DestinationParent)
if (!(Test-Path -LiteralPath $parent -PathType Container)) { throw 'Existing local destination parent required' }
if ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT -and $parent -notmatch '^[A-Za-z]:\\') { throw 'Local Windows drive required' }
Assert-NoReparse $parent
$destination=Join-Path $parent $map.expandedDirectory
$partial=$destination+'.expanding'
if ((Test-Path -LiteralPath $destination) -or (Test-Path -LiteralPath $partial)) { throw 'Destination or partial expansion already exists; preserve and inspect it. No overwrite performed.' }
$drive=New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($parent))
if ($drive.AvailableFreeSpace -lt ($expandedBytes+1GB)) { throw 'Insufficient disk: expanded bytes plus 1 GiB required' }
New-Item -ItemType Directory -Path $partial | Out-Null
foreach ($row in $map.files) {
    $target=Join-Path $partial $row.path
    $directory=[IO.Path]::GetDirectoryName($target)
    [IO.Directory]::CreateDirectory($directory) | Out-Null
    [IO.File]::Copy((Join-Path $root ('blobs/'+$row.sha256)),$target,$false)
    if ((Hash $target) -cne $row.sha256) { throw "Expanded bytes mismatch: $($row.path). Partial output preserved." }
}
$original=Join-Path $partial 'checksums/PACKAGE_SHA256SUMS.txt'
if ((Hash $original) -cne $map.originalManifestSHA256) { throw 'Original manifest mismatch' }
Verify-Signature $original (Join-Path $partial 'checksums/PACKAGE_SHA256SUMS.sig')
[IO.Directory]::Move($partial,$destination)
[pscustomobject]@{status='PASS';expanded_folder=$destination;original_manifest_sha256=$map.originalManifestSHA256;files=$names.Count;deployment_performed=$false;next='Open FDE-R2-SUPERSESSION.md in the expanded folder; follow existing server/Player commands unchanged'} | ConvertTo-Json
