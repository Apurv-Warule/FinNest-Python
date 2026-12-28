# FinNest Windows Desktop

FinNest Desktop wraps the existing local-first React + Python application in a Windows installer.

## What the installer includes

- The React dashboard, already built into static files.
- The Python backend, packaged as a Windows executable with PyInstaller.
- The two Python runtime libraries used by the backend: Pandas and NumPy.
- Electron, which opens FinNest in a native desktop window.
- A launcher that starts the Python service invisibly and stops it when the desktop app exits.

After installation, launch FinNest from the desktop shortcut or Start menu. No PowerShell windows, Python installation, Node.js installation, npm install, or dependency downloads are required for normal use.

## Local storage

The installed app stores data in:

    %APPDATA%\FinNest\data

The application is installed separately from this folder. Updating or uninstalling the app does not intentionally remove the local data folder.

On first launch, the desktop backend checks the standard FinNest-Python\backend\data folder under the Windows user profile and copies existing JSON data into AppData when the new location does not already contain a profile. The original folder is left untouched.

Local JSON files and backups are not encrypted by this packaging layer. Keep your Windows account protected and maintain an additional backup.

## Offline and cloud use

- Sign in once while online so the local app can cache the last-known account profile.
- The desktop app continues using the local JSON copy when internet is unavailable.
- Cloud synchronization runs while FinNest is open and a connection is available.
- Closing FinNest stops its local service. Your saved JSON files remain on disk.
- If both the PC and cloud copy changed independently, FinNest asks which snapshot to keep.

The app does not need to stay running for the online Render app to work.

## Build and download

The GitHub Actions workflow named **Build FinNest Windows Desktop** runs on pushes to main that change the app, and can also be started manually.

After a successful run:

1. Open the repository's Actions tab.
2. Open the latest successful Build FinNest Windows Desktop run.
3. Download the finnest-windows-installer artifact.
4. Extract the downloaded ZIP and run FinNest-Setup.exe.

The build currently targets 64-bit Windows (x64). The installer is not code-signed, so Windows SmartScreen may show an unknown-publisher warning.

## Developer build

From the repository root on Windows:

    cd frontend
    npm install
    npm run build
    cd ..

    py -m pip install -r backend/requirements.txt pyinstaller
    py -m PyInstaller --noconfirm --clean --onedir --name FinNestBackend --distpath build/backend --workpath build/pyinstaller --paths . --add-data "frontend/dist;frontend/dist" desktop/backend_entry.py

    cd desktop
    npm install
    npm run dist:win

The generated installer is written to desktop\release.
