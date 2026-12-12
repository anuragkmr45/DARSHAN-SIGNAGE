@echo off
setlocal
rem Native compiler already supplied by the approved .NET Framework prerequisite.
set "DARSHAN_CSC=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%DARSHAN_CSC%" exit /b 2
if "%~1"=="" (
  echo Usage: build.cmd ABSOLUTE_OUTPUT_DIRECTORY
  exit /b 2
)
if not exist "%~1" mkdir "%~1"
"%DARSHAN_CSC%" /nologo /optimize+ /warnaserror+ /target:exe /platform:anycpu /main:Darshan.Deployment.DeployPlayer /reference:System.Web.Extensions.dll /reference:Microsoft.CSharp.dll /out:"%~1\Deploy-Player.exe" "%~dp0src\DeploymentCore.cs" "%~dp0src\DeployPlayer.cs" "%~dp0src\OwnedFreshNsis.cs" "%~dp0src\PreservationAdmission.cs" "%~dp0src\NativePreservation.cs" "%~dp0src\OwnedPairedNsis.cs" "%~dp0src\NativeDoctorAcceptance.cs" "%~dp0src\ManagedTaskLease.cs" "%~dp0src\ProfileCheckpoint.cs" "%~dp0src\NativeProfileAdoption.cs" "%~dp0src\ManagedLaunchResolver.cs" "%~dp0src\NativeLaunchSecurity.cs" "%~dp0src\NativeLocalAdmission.cs"
exit /b %errorlevel%
