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

## Important limitations

This is a local learning edition, not an online multi-user service.

- The profile screen requests a name and email label only. It is NOT password authentication and does not verify the email. Anyone using this computer can open a profile.
- Family members are names stored inside one local workspace. Remote invitations and cross-device family sharing are not implemented.
- The Python server listens on 127.0.0.1 only. Do not expose it to the internet.
- Automatic backups are stored on the same computer as the main data. They help with accidental edits but do not protect against disk failure or theft. Copy backend/data to another drive regularly.
- Currency conversion is not implemented. Do not add INR and USD amounts together as if they were the same currency.
- No payment gateway or bank integration is included. FinNest records financial activity; it does not move money.
- The dashboard state is stored as one JSON document per local profile. This is intentionally simple and not designed for many concurrent users.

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

Open the Vite URL shown in the terminal (normally http://localhost:5173).

5. Enter a name and email label. Use the same email label next time to open the same local profile. Different email labels create separate local data files.

## How the backend works

1. run_server() starts Python's built-in ThreadingHTTPServer.
2. The browser requests GET /api/state/{email} when a profile opens.
3. Python converts the email label into a SHA-256 folder key and reads that profile's JSON file.
4. When dashboard data changes, React sends a PUT request after a short pause.
5. Python validates the workspace structure and writes a temporary JSON file, then replaces the previous file.
6. Before an existing state is overwritten, Python checks whether an automatic daily backup is due.
7. The settings page can create a manual backup, list snapshots and restore a selected snapshot.
8. The analytics endpoint uses Pandas to group transactions and NumPy for totals and averages.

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
