@echo off
setlocal
set "VC_SOURCE=%~dp0visual-canvas"
set "VC_CHECK="
if /I "%~1"=="--check" set "VC_CHECK=1"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -Command ^
  "$ErrorActionPreference='Stop'; $cli=Join-Path $env:LOCALAPPDATA 'Programs\orca\resources\bin\orca.exe';" ^
  "if(!(Test-Path -LiteralPath $cli)){$cli=Join-Path $env:ProgramFiles 'Orca\resources\bin\orca.exe'};" ^
  "if(!(Test-Path -LiteralPath $cli)){$cli=(Get-Command orca.exe -CommandType Application).Source};" ^
  "$dir=$env:VC_SOURCE; $m=Get-Content -LiteralPath (Join-Path $dir 'orca-plugin.json') -Raw -Encoding UTF8 | ConvertFrom-Json;" ^
  "if($m.id -ne 'visual-canvas'){throw 'Unexpected package'}; Write-Host ('Visual Canvas '+$m.version);" ^
  "if($env:VC_CHECK){& $cli plugin validate $dir;exit $LASTEXITCODE};" ^
  "function Install-CanvasPackage([string[]]$Extra){$raw= & $cli plugin install $dir --environment local --json @Extra;return ($raw | ConvertFrom-Json)};" ^
  "$r=Install-CanvasPackage; if($r.error.code -eq 'approval_required'){Write-Host $r.error.message;" ^
  "if($r.error.message -notmatch 'ap1-[a-zA-Z0-9_-]+'){throw 'Cannot verify fingerprint'}; $fp=$Matches[0];" ^
  "if((Read-Host 'Trust and install this plugin on this PC? Type YES to approve') -cne 'YES'){Write-Host 'Cancelled';exit 2};" ^
  "$r=Install-CanvasPackage -Extra @('--approve',$fp)};" ^
  "if(!$r.ok){throw ('Install failed. Start Orca and retry. '+$r.error.message)};Write-Host 'Installed. Click Canvas in Orca or run Visual Canvas: Open.'"
set "RESULT=%ERRORLEVEL%"
if not defined VC_CHECK pause
exit /b %RESULT%
