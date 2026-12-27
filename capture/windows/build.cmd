@echo off
rem Build the Windows live capture tool (#26) with the C# compiler built into Windows (.NET Framework 4.x). No SDK, no Docker.
rem Usage:  capture\windows\build.cmd      (or: npm run capture:build)
rem Output: capture\windows\bin\live-capture.exe
setlocal
set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo .NET Framework 4.x C# compiler not found: %CSC%
  exit /b 1
)
if not exist "%~dp0bin" mkdir "%~dp0bin"
"%CSC%" /nologo /codepage:65001 /optimize+ /out:"%~dp0bin\live-capture.exe" /r:System.Management.dll "%~dp0LiveCapture.cs" "%~dp0SoundingPrograms.cs" "%~dp0UsbLink.cs" "%~dp0WindowsAudio.cs"
if errorlevel 1 (
  echo Compile failed, see the errors above.
  exit /b 1
)
echo Built %~dp0bin\live-capture.exe
