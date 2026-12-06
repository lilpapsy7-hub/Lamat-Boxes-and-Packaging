@echo off
REM Builds ShopSales.exe. Needs Python 3.10+ from python.org (tick "Add python.exe to PATH").
cd /d "%~dp0"
python -m pip install --upgrade pyinstaller || goto :fail
python -m unittest discover -s tests || goto :fail
python -m PyInstaller --noconfirm --onefile --windowed --name ShopSales --version-file version_info.txt main.py || goto :fail
echo.
echo Done. Your app is in the "dist" folder: dist\ShopSales.exe
pause
exit /b 0
:fail
echo.
echo Build failed. See the messages above.
pause
exit /b 1
