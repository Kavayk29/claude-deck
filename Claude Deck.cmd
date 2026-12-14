@echo off
title Claude Deck
cd /d "%~dp0"
if not exist node_modules call npm install
node server.js --open
if errorlevel 1 pause
