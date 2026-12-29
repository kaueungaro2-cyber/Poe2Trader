@echo off
title ExileVault - PoE 2 Currency Overlay
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
if not exist "node_modules\electron\dist\electron.exe" (
  echo Instalando dependencias pela primeira vez...
  call npm.cmd install
  if not exist "node_modules\electron\dist\electron.exe" (
    node node_modules\electron\install.js
  )
)
start "" "node_modules\electron\dist\electron.exe" .
