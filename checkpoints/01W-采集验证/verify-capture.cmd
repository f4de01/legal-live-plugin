@echo off
rem Checkpoint 1W: compile VerifyCapture.cs with the C# compiler built into Windows (.NET Framework 4.x), then run it.
rem Usage:  verify-capture.cmd                       default process-name keywords
rem         verify-capture.cmd "keyword1|keyword2"   your own keywords
rem See README.md in this folder.
setlocal
set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo .NET Framework 4.x C# compiler not found: %CSC%
  exit /b 1
)
set "BUILD=%TEMP%\verify-capture-w"
if not exist "%BUILD%" mkdir "%BUILD%"
"%CSC%" /nologo /codepage:65001 /optimize+ /out:"%BUILD%\VerifyCapture.exe" /r:System.Management.dll "%~dp0VerifyCapture.cs" "%~dp0..\..\capture\windows\WindowsAudio.cs"
if errorlevel 1 (
  echo Compile failed, see the errors above.
  exit /b 1
)
"%BUILD%\VerifyCapture.exe" %*
exit /b %errorlevel%
