@echo off
:: 1. Go to your project folder
cd /d "C:\Users\admin\Downloads\automation-projects\pnr-tracker"

:: 2. Run the tracker
node pnr-tracker.js

:: 3. Wait 10 seconds (so you can see if there are errors)
timeout /t 10