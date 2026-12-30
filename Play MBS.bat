@echo off
rem Build and launch Modular Battlespace Simulator.
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
call npm run app
