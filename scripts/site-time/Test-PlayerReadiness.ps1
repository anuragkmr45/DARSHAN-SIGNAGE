param([Parameter(Mandatory=$true)][string]$ProfilePath)
$ErrorActionPreference='Stop'
# Run in the signed-in desktop using an Interactive/Limited task, never session zero.
# Expected pixels are acceptance data for an assigned test image, not process/heartbeat evidence.
try {
 $p=Get-Content -LiteralPath $ProfilePath -Raw|ConvertFrom-Json
 if(-not [IO.Path]::IsPathRooted($p.executable) -or -not (Test-Path -LiteralPath $p.executable -PathType Leaf)){throw 'EXECUTABLE_REQUIRED'}
 if(-not $p.expected_exe_sha256 -or (Get-FileHash -LiteralPath $p.executable -Algorithm SHA256).Hash.ToLowerInvariant() -ne $p.expected_exe_sha256.ToLowerInvariant()){throw 'EXECUTABLE_HASH_MISMATCH'}
 if(@($p.pixels).Count -lt 3){throw 'THREE_EXPECTED_PIXELS_REQUIRED'}
 Add-Type -AssemblyName System.Drawing
 Add-Type @'
using System;using System.Runtime.InteropServices;
public static class DarshanDesktopProof {
 [StructLayout(LayoutKind.Sequential)]public struct RECT{public int Left,Top,Right,Bottom;}
 [DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll")]public static extern bool GetClientRect(IntPtr h,out RECT rect);
 [DllImport("user32.dll")]public static extern bool ClientToScreen(IntPtr h,ref POINT pt);
 [StructLayout(LayoutKind.Sequential)]public struct POINT{public int X,Y;}
}
'@
 $hwnd=[DarshanDesktopProof]::GetForegroundWindow();[uint32]$processId=0
 [void][DarshanDesktopProof]::GetWindowThreadProcessId($hwnd,[ref]$processId)
 $process=Get-Process -Id $processId
 if($process.SessionId -eq 0 -or $process.SessionId -ne (Get-Process -Id $PID).SessionId){throw 'INTERACTIVE_SESSION_REQUIRED'}
 if([IO.Path]::GetFullPath($process.Path) -ne [IO.Path]::GetFullPath($p.executable)){throw 'PLAYER_NOT_FOREGROUND'}
 $rect=New-Object DarshanDesktopProof+RECT;$point=New-Object DarshanDesktopProof+POINT
 if(-not [DarshanDesktopProof]::GetClientRect($hwnd,[ref]$rect) -or -not [DarshanDesktopProof]::ClientToScreen($hwnd,[ref]$point)){throw 'WINDOW_GEOMETRY_UNAVAILABLE'}
 $width=$rect.Right-$rect.Left;$height=$rect.Bottom-$rect.Top
 if($width -lt 100 -or $height -lt 100){throw 'VISIBLE_WINDOW_REQUIRED'}
 $bitmap=New-Object Drawing.Bitmap($width,$height)
 try {
  $g=[Drawing.Graphics]::FromImage($bitmap)
  try {$g.CopyFromScreen($point.X,$point.Y,0,0,$bitmap.Size)} finally {$g.Dispose()}
  foreach($sample in $p.pixels){
   if($sample.x -lt 0 -or $sample.x -ge 1 -or $sample.y -lt 0 -or $sample.y -ge 1){throw 'NORMALIZED_PIXEL_REQUIRED'}
   $color=$bitmap.GetPixel([int][Math]::Floor($sample.x*$width),[int][Math]::Floor($sample.y*$height))
   $tolerance=if($null -eq $sample.tolerance){10}else{[int]$sample.tolerance}
   if($tolerance -lt 0 -or $tolerance -gt 30){throw 'PIXEL_TOLERANCE_INVALID'}
   if([Math]::Abs($color.R-[int]$sample.r) -gt $tolerance -or [Math]::Abs($color.G-[int]$sample.g) -gt $tolerance -or [Math]::Abs($color.B-[int]$sample.b) -gt $tolerance){throw 'ASSIGNED_CONTENT_PIXEL_MISMATCH'}
  }
 }finally{$bitmap.Dispose()}
 @{status='PASS';application_ready=$true;renderer_ready=$true;interactive_session=$process.SessionId;process_instance=('{0}:{1}' -f $process.Id,$process.StartTime.ToUniversalTime().ToString('o'));physical_display_qualification='NOT RUN';assertion='Foreground exact executable and assigned content pixels'}|ConvertTo-Json -Compress
 exit 0
}catch{
 @{status='FAIL';application_ready=$false;renderer_ready=$false;reason=$_.Exception.Message}|ConvertTo-Json -Compress
 exit 2
}
