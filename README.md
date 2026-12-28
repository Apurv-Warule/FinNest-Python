# FinNest — Python Local Edition

FinNest is a personal and family expense tracker. This repository keeps the original FinNest dashboard design and connects it to a small local Python HTTP server.

## Technology limits

Python third-party dependencies are limited to exactly two packages:
- Pandas: arranges transaction rows into tables and groups report data.
- NumPy: calculates numeric totals and averages.

All other backend functionality uses Python's standard library. The React + TypeScript frontend still uses Node.js/npm to build the existing dashboard; these are frontend tools, not Python backend dependencies.

## Included features

- Personal and Family workspaces.
- Income, expenses, transfers, savings, investments and loans.
- Transaction add, view, edit and delete.
- Budget overview and category spending.
- Savings and investment records.
- Loans, debts, bills and subscriptions.
- Transaction CSV export.
- Local JSON storage with a separate file per profile label.
- Browser localStorage recovery copy.
- Automatic daily snapshots when data is saved (maximum one per 24 hours).
- Manual backup, backup listing and restore from the settings page.
- Python CSV export endpoint.
- Pandas and NumPy analytics endpoint.

## Local + cloud sync

The Python edition is a secure local client for the same FinNest account and cloud workspaces used by the online app.

- Sign in with the same verified FinNest account used at https://family-finance-tracker-t4d3.onrender.com.
- Financial data continues to be saved on this computer in JSON files, with browser recovery copies and local backups.
- When online, local changes are sent to the authenticated FinNest API and stored in the existing Neon Postgres database.
- The local app checks for cloud changes every 10 seconds while it is open. Changes made in the online app are pulled into the local copy.
- The local app is an offline-first working copy, not a second cloud workspace. It links to the existing Personal workspace (and matching Family workspaces) by cloud workspace ID. If both local and cloud data changed while disconnected, it asks which version to keep; choosing this PC uploads into the existing cloud workspace instead of creating a “Local copy”.
- Workspace updates use server-side version checks. If two devices edit the same workspace before syncing, the app asks which version to keep.
- Offline edits remain saved locally and are retried automatically when the cloud connection returns.
- If the cloud is unavailable when the app first opens, it retries account connection automatically every 10 seconds.
- The Python HTTP service listens only on 127.0.0.1. Do not expose it to the public internet.
- Local snapshots are stored on the same computer. Keep an additional backup on another drive or trusted cloud storage.
- Currency conversion is not implemented. Do not combine INR and USD amounts as if they were the same currency.
- No payment gateway or bank integration is included. FinNest records financial activity; it does not move money.


## Project structure

    FinNest-Python/
      backend/main.py             Python server, JSON storage, backups and reports
      backend/requirements.txt    Only pandas and numpy
      backend/start_backend.bat   Windows backend launcher
      backend/tests/              Built-in unittest tests
      backend/data/               Created automatically; private local data
      frontend/src/App.tsx        Original FinNest dashboard adapted to Python
      frontend/src/styles.css     Original dashboard styling
      frontend/package.json       React / TypeScript build tools
      start_frontend.bat          Windows frontend launcher
      .gitignore                  Keeps personal data out of Git

## Windows installation

1. Install Python 3.10+ and Node.js LTS. During Python installation, enable Add Python to PATH.

2. From the repository root install the two Python packages:

       py -m pip install -r backend/requirements.txt

3. Start the Python service. Double-click backend/start_backend.bat or run:

       cd backend
       py main.py

The API runs at http://127.0.0.1:8765. Test it at http://127.0.0.1:8765/api/health. Keep this terminal open.

4. Open a second PowerShell terminal and start the dashboard:

       cd frontend
       npm install
       npm run dev

Open the Vite URL shown in the terminal (normally http://127.0.0.1:5173).

5. Sign in with the same verified FinNest account used by the online app. Use that same account on every device you want to sync.

## How local + cloud sync works

1. The React app signs in through the same Neon Auth account as the online FinNest app.
2. The browser loads the local profile from the Python JSON-file backend first, preserving offline access.
3. The authenticated browser requests the user's cloud workspaces from the existing FinNest API.
4. The local app links its saved workspace to the matching cloud workspace. If the cloud version advanced while this PC was offline, the user explicitly chooses the local or cloud version before continuing.
5. Local edits are saved to the Python JSON file and browser recovery copy first, then sent to the same cloud workspace after a short debounce. The last synced cloud version is saved locally so offline edits can resume syncing after reconnecting.
6. The API checks workspace membership and optimistic version numbers before saving to Neon Postgres.
7. While the local app is open, it checks for cloud updates every 10 seconds and pulls newer workspace versions.
8. If a workspace changes on both sides, the app pauses that workspace and asks whether to keep the cloud or local version.
9. Offline API failures leave the local working data intact. The app retries its cloud connection every 10 seconds and uploads queued changes when the connection returns.
10. The settings page can create a local backup, list snapshots, restore a selected snapshot and export transactions.


## API endpoints

All endpoints run at http://127.0.0.1:8765.

| Method | Endpoint | Purpose |
|---|---|---|
| GET | /api/health | Backend health check |
| GET | /api/state/{email} | Load a profile |
| PUT | /api/state/{email} | Save a profile |
| POST | /api/backup/{email} | Create manual backup |
| GET | /api/backups/{email} | List backups |
| POST | /api/restore/{email} | Restore a selected backup |
| GET | /api/analytics/{email} | Pandas / NumPy summary |
| GET | /api/export/{email} | Export transactions as CSV |

## Run tests

From the repository root:

       cd backend
       py -m unittest discover -s tests -v

## Protect your data

Real financial information is stored in backend/data. This folder is excluded by .gitignore. Do not upload it to GitHub. The profile ID is a hash of the email label, not a password hash or security boundary.

## Suggested learning order

Read backend/main.py from top to bottom. Start with profile_id_from_email(), read_json_file(), write_json_safely(), create_backup(), restore_backup(), calculate_analytics(), FinNestRequestHandler and run_server().

Code comments are intentionally detailed for learning. They can be shortened after the project is understood.

## Monthly budget behaviour

Each workspace keeps a separate budget for each selected month (`YYYY-MM`). A saved amount applies only to that month; older saved workspaces continue using their existing base budget as a fallback until a month is edited. Changing a budget does not create an income or expense transaction and does not alter net cash flow. Net cash flow is calculated from recorded income and outflows, independently of the budget limit.
