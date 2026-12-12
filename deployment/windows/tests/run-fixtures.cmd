@echo off
setlocal
if "%~1"=="" (
  echo Usage: run-fixtures.cmd NEW_ISOLATED_ABSOLUTE_DIRECTORY
  exit /b 2
)
if exist "%~1" (
  echo Fixture directory must be new. No Player or installer is executed.
  exit /b 2
)
mkdir "%~1"
set "DARSHAN_CSC=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
"%DARSHAN_CSC%" /nologo /optimize+ /warnaserror+ /target:exe /platform:anycpu /main:FixtureTests /reference:System.Web.Extensions.dll /reference:Microsoft.CSharp.dll /out:"%~1\FixtureTests.exe" "%~dp0..\src\DeploymentCore.cs" "%~dp0..\src\DeployPlayer.cs" "%~dp0..\src\OwnedFreshNsis.cs" "%~dp0..\src\PreservationAdmission.cs" "%~dp0..\src\NativePreservation.cs" "%~dp0..\src\OwnedPairedNsis.cs" "%~dp0..\src\NativeDoctorAcceptance.cs" "%~dp0..\src\ManagedTaskLease.cs" "%~dp0..\src\ProfileCheckpoint.cs" "%~dp0..\src\NativeProfileAdoption.cs" "%~dp0..\src\ManagedLaunchResolver.cs" "%~dp0..\src\NativeLaunchSecurity.cs" "%~dp0..\src\NativeLocalAdmission.cs" "%~dp0FixtureTests.cs" "%~dp0PreservationFixtures.cs"
if errorlevel 1 exit /b %errorlevel%
"%~1\FixtureTests.exe" "%~1\cases"
exit /b %errorlevel%
