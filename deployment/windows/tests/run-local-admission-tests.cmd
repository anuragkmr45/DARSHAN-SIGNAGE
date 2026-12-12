@echo off
setlocal
rem Read-only native/typed policy checks. No NSIS, Player, task setter or registry
rem setter runs. Output must be new so prior evidence is never overwritten.
if "%~1"=="" exit /b 2
if exist "%~1" exit /b 2
mkdir "%~1"
set "DARSHAN_CSC=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%DARSHAN_CSC%" exit /b 2
"%DARSHAN_CSC%" /nologo /optimize+ /warnaserror+ /target:exe /platform:anycpu /main:NativeLocalAdmissionTests /reference:System.Web.Extensions.dll /reference:Microsoft.CSharp.dll /out:"%~1\NativeLocalAdmissionTests.exe" "%~dp0..\src\DeploymentCore.cs" "%~dp0..\src\DeployPlayer.cs" "%~dp0..\src\OwnedFreshNsis.cs" "%~dp0..\src\PreservationAdmission.cs" "%~dp0..\src\NativePreservation.cs" "%~dp0..\src\OwnedPairedNsis.cs" "%~dp0..\src\NativeDoctorAcceptance.cs" "%~dp0..\src\ManagedTaskLease.cs" "%~dp0..\src\ProfileCheckpoint.cs" "%~dp0..\src\NativeProfileAdoption.cs" "%~dp0..\src\ManagedLaunchResolver.cs" "%~dp0..\src\NativeLaunchSecurity.cs" "%~dp0..\src\NativeLocalAdmission.cs" "%~dp0NativeLocalAdmissionTests.cs"
if errorlevel 1 exit /b %errorlevel%
"%~1\NativeLocalAdmissionTests.exe"
exit /b %errorlevel%
