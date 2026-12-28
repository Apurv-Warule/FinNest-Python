"""
FinNest Local Python Backend
============================

This backend is intentionally beginner-friendly.

Allowed third-party Python libraries:
    1. pandas
    2. numpy

Every other module used here is part of Python's standard library.

The service listens ONLY on 127.0.0.1. It is made for the React dashboard
running on the same computer. It is not a public internet server or a
password-authentication system.
"""

# -------------------------------------------------------------------------
# 1. IMPORTS
# -------------------------------------------------------------------------
# Standard-library imports (they come with Python).
import csv
import hashlib
import io
import json
import logging
import math
import os
import threading
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

# The only two third-party libraries in this Python project.
import numpy as np
import pandas as pd


# -------------------------------------------------------------------------
# 2. APPLICATION SETTINGS
# -------------------------------------------------------------------------
# __file__ means "the path of this Python file".
# We store data inside backend/data, beside this program.
BACKEND_FOLDER = Path(__file__).resolve().parent
DATA_FOLDER = BACKEND_FOLDER / "data"
PROFILE_FOLDER = DATA_FOLDER / "profiles"
BACKUP_FOLDER = DATA_FOLDER / "backups"

# The local server must not listen on a public network interface.
HOST = "127.0.0.1"
PORT = int(os.environ.get("FINNEST_PORT", "8765"))

# Protect the program from extremely large or accidental request bodies.
MAX_REQUEST_BYTES = 15 * 1024 * 1024

# Keep a limited number of snapshots for each local profile.
MAX_BACKUPS_PER_PROFILE = 30

# Create one automatic snapshot per day when the saved data changes.
AUTO_BACKUP_INTERVAL = timedelta(hours=24)

# This lock prevents two requests from writing the same file simultaneously.
FILE_LOCK = threading.RLock()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)s | %(message)s"
)
LOGGER = logging.getLogger("finnest")


# -------------------------------------------------------------------------
# 3. FOLDER AND PROFILE HELPERS
# -------------------------------------------------------------------------
def make_required_folders():
    """Create data folders if they do not exist yet."""
    PROFILE_FOLDER.mkdir(parents=True, exist_ok=True)
    BACKUP_FOLDER.mkdir(parents=True, exist_ok=True)


def profile_id_from_email(email):
    """
    Make a safe folder key from the email label entered on the profile screen.

    We do not put the raw email in a filename. A SHA-256 digest gives us a
    repeatable folder name that does not contain @, spaces or other symbols.

    Important: this is NOT authentication, encryption or password security.
    The local profile screen is only a convenient way to separate files.
    """
    clean_email = str(email).strip().lower()

    if not clean_email or "@" not in clean_email:
        raise ValueError("A valid email label is required.")

    return hashlib.sha256(clean_email.encode("utf-8")).hexdigest()


def get_profile_file(email):
    """Find the JSON file for one profile."""
    profile_id = profile_id_from_email(email)
    return PROFILE_FOLDER / (profile_id + ".json")


def get_profile_backup_folder(email):
    """Find or create the backup folder for one profile."""
    profile_id = profile_id_from_email(email)
    folder = BACKUP_FOLDER / profile_id
    folder.mkdir(parents=True, exist_ok=True)
    return folder


# -------------------------------------------------------------------------
# 4. JSON STORAGE
# -------------------------------------------------------------------------
def read_json_file(file_path, default_value=None):
    """
    Read JSON from disk.

    A JSON file stores dictionaries, lists, strings, numbers and booleans.
    If the file does not exist, return the default value instead of crashing.
    """
    if default_value is None:
        default_value = {}

    if not file_path.exists():
        return default_value

    with file_path.open("r", encoding="utf-8") as file:
        return json.load(file)


def write_json_safely(file_path, data):
    """
    Save JSON without leaving a half-written main file.

    Step 1: write the complete new data to a temporary file.
    Step 2: replace the old file with the temporary file.

    The replace operation is performed on the same drive/folder.
    """
    file_path.parent.mkdir(parents=True, exist_ok=True)
    temporary_file = file_path.with_suffix(file_path.suffix + ".temporary")

    with temporary_file.open("w", encoding="utf-8") as file:
        json.dump(data, file, ensure_ascii=False, indent=2, allow_nan=False)

    temporary_file.replace(file_path)


def validate_workspace_state(state):
    """
    Check the basic structure before saving data.

    The React dashboard stores one profile containing a list of workspaces.
    Every workspace contains lists such as transactions, assets and bills.

    We use plain dictionaries and lists so a beginner can follow the logic.
    """
    if not isinstance(state, dict):
        raise ValueError("Workspace data must be a JSON object.")

    if not isinstance(state.get("spaces"), list):
        raise ValueError("Workspace data must contain a spaces list.")

    for space in state["spaces"]:
        if not isinstance(space, dict):
            raise ValueError("Every workspace must be an object.")

        # A new workspace starts with these lists. Older data may not have all
        # of them, so missing lists are allowed, but wrong data types are not.
        for list_name in ("transactions", "assets", "debts", "bills", "members"):
            value = space.get(list_name, [])

            if not isinstance(value, list):
                raise ValueError(list_name + " must be a list.")

        # Monthly budgets are optional so older saved profiles remain valid.
        # Each key must be YYYY-MM and each amount must be a finite,
        # non-negative number. A budget is a limit, never a transaction.
        monthly_budgets = space.get("monthlyBudgets", {})
        if not isinstance(monthly_budgets, dict):
            raise ValueError("monthlyBudgets must be an object.")

        for month, amount in monthly_budgets.items():
            try:
                datetime.strptime(month, "%Y-%m")
            except (TypeError, ValueError):
                raise ValueError("Monthly budget keys must use YYYY-MM.") from None

            if (
                isinstance(amount, bool)
                or not isinstance(amount, (int, float))
                or not math.isfinite(float(amount))
                or amount < 0
            ):
                raise ValueError("Monthly budget amounts must be finite non-negative numbers.")

    return state


# -------------------------------------------------------------------------
# 5. BACKUP AND RESTORE
# -------------------------------------------------------------------------
def list_backup_files(email):
    """Return all backup files for one profile, newest first."""
    folder = get_profile_backup_folder(email)
    files = list(folder.glob("*.json"))

    # The modification time is used to put the newest backup at the top.
    files.sort(key=lambda item: item.stat().st_mtime, reverse=True)
    return files


def remove_old_backups(email):
    """Delete backups beyond the retention limit."""
    backup_files = list_backup_files(email)

    for old_file in backup_files[MAX_BACKUPS_PER_PROFILE:]:
        try:
            old_file.unlink()
        except OSError:
            LOGGER.warning("Could not remove old backup: %s", old_file.name)


def create_backup(email, state, backup_type="manual"):
    """
    Create a complete snapshot of a profile.

    The backup contains the personal workspace and every family workspace
    stored under this profile. Every profile has its own backup directory.
    """
    validate_workspace_state(state)

    backup_folder = get_profile_backup_folder(email)

    # Microseconds prevent two backups created in the same second clashing.
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
    filename = backup_type + "_" + timestamp + ".json"
    backup_path = backup_folder / filename

    with FILE_LOCK:
        write_json_safely(backup_path, state)

    remove_old_backups(email)
    return filename


def maybe_create_daily_backup(email, old_state):
    """
    Make an automatic backup at most once in 24 hours.

    This runs before replacing an existing saved profile file. That means
    the automatic snapshot contains the previous version of the data.
    """
    previous_backups = list_backup_files(email)

    automatic_backups = [
        file for file in previous_backups
        if file.name.startswith("automatic_")
    ]

    if automatic_backups:
        latest_time = datetime.fromtimestamp(
            automatic_backups[0].stat().st_mtime
        )

        if datetime.now() - latest_time < AUTO_BACKUP_INTERVAL:
            return None

    return create_backup(email, old_state, "automatic")


def restore_backup(email, filename):
    """
    Restore a selected backup.

    Only a plain filename is accepted. Path strings such as ../../file.json
    are rejected so a browser cannot make the server read arbitrary files.
    """
    if not isinstance(filename, str) or not filename:
        raise ValueError("Choose a backup filename.")

    if Path(filename).name != filename or not filename.endswith(".json"):
        raise ValueError("Invalid backup filename.")

    backup_folder = get_profile_backup_folder(email)
    backup_path = backup_folder / filename

    if not backup_path.exists():
        raise FileNotFoundError("That backup does not exist.")

    restored_state = read_json_file(backup_path)
    validate_workspace_state(restored_state)

    # Before replacing the current data, save it as a safety snapshot.
    current_file = get_profile_file(email)

    if current_file.exists():
        current_state = read_json_file(current_file)
        create_backup(email, current_state, "before_restore")

    with FILE_LOCK:
        write_json_safely(current_file, restored_state)

    return restored_state


# -------------------------------------------------------------------------
# 6. TRANSACTION COLLECTION AND REPORTING
# -------------------------------------------------------------------------
def collect_transactions(state):
    """
    Collect transactions from all workspaces inside a profile.

    A copy of each transaction dictionary is made and the workspace name
    and currency are attached so a report can identify where it came from.
    """
    all_transactions = []

    for space in state.get("spaces", []):
        workspace_name = space.get("name", "Unnamed workspace")
        workspace_currency = space.get("currency", "INR")

        for transaction in space.get("transactions", []):
            row = dict(transaction)
            row["workspace"] = workspace_name
            row["currency"] = workspace_currency
            all_transactions.append(row)

    return all_transactions


def calculate_analytics(state):
    """
    Calculate useful totals with Pandas and NumPy.

    Pandas converts a list of transaction dictionaries into a table.
    NumPy performs the numeric sum and average calculations.

    Transfers are shown separately. A transfer is not income or an expense.
    Currency values are not combined across currencies in this first version.
    """
    transactions = collect_transactions(state)

    if not transactions:
        return {
            "transaction_count": 0,
            "expense_total": 0,
            "income_total": 0,
            "transfer_total": 0,
            "net_cash_flow": 0,
            "average_expense": 0,
            "category_expenses": [],
            "monthly_expenses": []
        }

    # Turn our list of dictionaries into a Pandas table.
    table = pd.DataFrame(transactions)

    # Make sure the amount column exists and contains numeric values.
    if "amount" not in table:
        table["amount"] = 0

    table["amount"] = pd.to_numeric(
        table["amount"],
        errors="coerce"
    ).fillna(0)

    if "type" in table:
        transaction_types = table["type"].fillna("")
    else:
        transaction_types = pd.Series([""] * len(table), index=table.index)

    # Select amounts by transaction type.
    expense_values = table.loc[
        transaction_types == "expense", "amount"
    ].to_numpy(dtype=float)

    income_values = table.loc[
        transaction_types == "income", "amount"
    ].to_numpy(dtype=float)

    transfer_values = table.loc[
        transaction_types == "transfer", "amount"
    ].to_numpy(dtype=float)

    saving_values = table.loc[
        transaction_types == "saving", "amount"
    ].to_numpy(dtype=float)

    investment_values = table.loc[
        transaction_types == "investment", "amount"
    ].to_numpy(dtype=float)

    loan_values = table.loc[
        transaction_types == "loan", "amount"
    ].to_numpy(dtype=float)

    # NumPy performs these basic numeric calculations.
    expense_total = float(np.sum(expense_values))
    income_total = float(np.sum(income_values))
    transfer_total = float(np.sum(transfer_values))

    # Net cash flow is based on real transactions, never the budget limit.
    # Internal transfers are excluded to avoid counting the same money twice.
    net_cash_flow = (
        income_total
        - expense_total
        - float(np.sum(saving_values))
        - float(np.sum(investment_values))
        - float(np.sum(loan_values))
    )

    if len(expense_values) > 0:
        average_expense = float(np.mean(expense_values))
    else:
        average_expense = 0.0

    # Group expenses by category, largest first.
    expense_table = table.loc[
        transaction_types == "expense"
    ].copy()

    if not expense_table.empty:
        if "category" not in expense_table:
            expense_table["category"] = "Other"

        category_table = (
            expense_table.groupby("category")["amount"]
            .sum()
            .sort_values(ascending=False)
        )

        category_expenses = [
            {"category": str(category), "amount": float(amount)}
            for category, amount in category_table.items()
        ]
    else:
        category_expenses = []

    # Group expenses by calendar month for a simple monthly trend.
    if not expense_table.empty and "date" in expense_table:
        expense_table["month"] = (
            expense_table["date"].astype(str).str.slice(0, 7)
        )

        monthly_table = (
            expense_table.groupby("month")["amount"]
            .sum()
            .sort_index()
        )

        monthly_expenses = [
            {"month": str(month), "amount": float(amount)}
            for month, amount in monthly_table.items()
        ]
    else:
        monthly_expenses = []

    return {
        "transaction_count": int(len(table)),
        "expense_total": expense_total,
        "income_total": income_total,
        "transfer_total": transfer_total,
        "net_cash_flow": net_cash_flow,
        "average_expense": average_expense,
        "category_expenses": category_expenses,
        "monthly_expenses": monthly_expenses
    }


def transactions_to_csv(state):
    """
    Create a CSV export with Python's built-in csv module.

    The file can be opened in Excel, Google Sheets or LibreOffice.
    """
    transactions = collect_transactions(state)
    output = io.StringIO()

    columns = [
        "workspace", "date", "title", "type", "category", "amount",
        "currency", "paidBy", "forWhom", "method", "note"
    ]

    writer = csv.DictWriter(
        output,
        fieldnames=columns,
        extrasaction="ignore"
    )

    writer.writeheader()

    for transaction in transactions:
        writer.writerow(transaction)

    return output.getvalue()


# -------------------------------------------------------------------------
# 7. HTTP SERVER
# -------------------------------------------------------------------------
class FinNestRequestHandler(BaseHTTPRequestHandler):
    """
    A small HTTP request handler built into Python.

    We use this instead of FastAPI or Flask so the request/response flow
    can be read directly without learning a web framework first.
    """

    server_version = "FinNestLocalPython/1.0"

    def log_message(self, format_string, *args):
        """Send web request logs through Python's logger."""
        LOGGER.info(
            "%s - %s",
            self.address_string(),
            format_string % args
        )

    def send_common_headers(self):
        """
        Allow the local React development server to call this backend.

        Only localhost and 127.0.0.1 browser origins are accepted.
        """
        origin = self.headers.get("Origin", "")

        if (
            origin.startswith("http://localhost:")
            or origin.startswith("http://127.0.0.1:")
        ):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")

        self.send_header(
            "Access-Control-Allow-Methods",
            "GET, POST, PUT, OPTIONS"
        )
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Cache-Control", "no-store")

    def send_json(self, status_code, data):
        """Convert a dictionary to JSON and send it to the browser."""
        encoded = json.dumps(
            data,
            ensure_ascii=False,
            allow_nan=False
        ).encode("utf-8")

        self.send_response(status_code)
        self.send_header(
            "Content-Type",
            "application/json; charset=utf-8"
        )
        self.send_header("Content-Length", str(len(encoded)))
        self.send_common_headers()
        self.end_headers()
        self.wfile.write(encoded)

    def send_text(self, status_code, text, content_type):
        """Send plain text or CSV content."""
        encoded = text.encode("utf-8")

        self.send_response(status_code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(encoded)))
        self.send_common_headers()
        self.end_headers()
        self.wfile.write(encoded)

    def read_json_body(self):
        """
        Read a JSON request body.

        Content-Length tells us how many bytes the browser sent. The size
        check prevents accidentally trying to load an enormous request.
        """
        raw_length = self.headers.get("Content-Length", "0")

        try:
            body_length = int(raw_length)
        except ValueError:
            raise ValueError("Invalid request length.")

        if body_length < 0 or body_length > MAX_REQUEST_BYTES:
            raise ValueError("Request body is too large.")

        raw_body = self.rfile.read(body_length)

        if not raw_body:
            return {}

        try:
            return json.loads(raw_body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ValueError("Request body must contain valid JSON.")

    def get_email_from_path(self, path_parts):
        """Read the email label from the third URL segment."""
        if len(path_parts) < 3:
            raise ValueError("A local profile email label is required.")

        return path_parts[2]

    def do_OPTIONS(self):
        """Answer the browser's CORS preflight request."""
        self.send_response(204)
        self.send_common_headers()
        self.end_headers()

    # ---------------------------------------------------------------------
    # GET REQUESTS
    # ---------------------------------------------------------------------
    def do_GET(self):
        """Handle requests that read data but do not change data."""
        try:
            parsed = urlparse(self.path)
            path_parts = [
                unquote(part)
                for part in parsed.path.split("/")
                if part
            ]

            # Simple endpoint used to check whether Python is running.
            if parsed.path == "/api/health":
                self.send_json(200, {
                    "status": "ok",
                    "application": "FinNest",
                    "backend": "Python standard library",
                    "libraries": ["pandas", "numpy"],
                    "storage": "local JSON files"
                })
                return

            # Load one profile's workspace state.
            if path_parts[0:2] == ["api", "state"]:
                email = self.get_email_from_path(path_parts)
                state_file = get_profile_file(email)

                if state_file.exists():
                    state = read_json_file(state_file)
                else:
                    state = None

                self.send_json(200, {"state": state})
                return

            # Return a list of saved backups for this profile.
            if path_parts[0:2] == ["api", "backups"]:
                email = self.get_email_from_path(path_parts)
                backup_files = list_backup_files(email)

                backup_list = []
                for backup_file in backup_files:
                    backup_list.append({
                        "filename": backup_file.name,
                        "modified": datetime.fromtimestamp(
                            backup_file.stat().st_mtime
                        ).isoformat(timespec="seconds")
                    })

                self.send_json(200, {"backups": backup_list})
                return

            # Return summary totals calculated with Pandas and NumPy.
            if path_parts[0:2] == ["api", "analytics"]:
                email = self.get_email_from_path(path_parts)
                state_file = get_profile_file(email)
                state = read_json_file(state_file, {"spaces": []})
                self.send_json(200, calculate_analytics(state))
                return

            # Download every transaction as a CSV file.
            if path_parts[0:2] == ["api", "export"]:
                email = self.get_email_from_path(path_parts)
                state_file = get_profile_file(email)
                state = read_json_file(state_file, {"spaces": []})
                csv_text = transactions_to_csv(state)

                self.send_text(
                    200,
                    csv_text,
                    "text/csv; charset=utf-8"
                )
                return

            self.send_json(404, {"error": "Endpoint not found."})

        except ValueError as error:
            self.send_json(400, {"error": str(error)})
        except Exception:
            LOGGER.exception("Unexpected error while handling GET.")
            self.send_json(
                500,
                {"error": "The local backend could not complete the request."}
            )

    # ---------------------------------------------------------------------
    # PUT REQUESTS
    # ---------------------------------------------------------------------
    def do_PUT(self):
        """Save the latest dashboard data to the profile's JSON file."""
        try:
            parsed = urlparse(self.path)
            path_parts = [
                unquote(part)
                for part in parsed.path.split("/")
                if part
            ]

            if path_parts[0:2] != ["api", "state"]:
                self.send_json(404, {"error": "Endpoint not found."})
                return

            email = self.get_email_from_path(path_parts)
            new_state = validate_workspace_state(self.read_json_body())
            state_file = get_profile_file(email)

            with FILE_LOCK:
                # Preserve the previous saved version before replacing it
                # when a daily automatic backup is due.
                if state_file.exists():
                    old_state = read_json_file(state_file)
                    maybe_create_daily_backup(email, old_state)

                write_json_safely(state_file, new_state)

            self.send_json(200, {
                "saved": True,
                "profile_id": profile_id_from_email(email),
                "saved_at": datetime.now().isoformat(timespec="seconds")
            })

        except ValueError as error:
            self.send_json(400, {"error": str(error)})
        except Exception:
            LOGGER.exception("Unexpected error while saving profile.")
            self.send_json(
                500,
                {"error": "The local backend could not save your data."}
            )

    # ---------------------------------------------------------------------
    # POST REQUESTS
    # ---------------------------------------------------------------------
    def do_POST(self):
        """Handle manual backup creation and backup restoration."""
        try:
            parsed = urlparse(self.path)
            path_parts = [
                unquote(part)
                for part in parsed.path.split("/")
                if part
            ]

            if len(path_parts) < 3:
                self.send_json(404, {"error": "Endpoint not found."})
                return

            action = path_parts[1]
            email = self.get_email_from_path(path_parts)

            if action == "backup":
                state = validate_workspace_state(self.read_json_body())
                filename = create_backup(email, state, "manual")

                self.send_json(201, {
                    "created": True,
                    "filename": filename
                })
                return

            if action == "restore":
                request_data = self.read_json_body()
                filename = request_data.get("filename", "")
                restored_state = restore_backup(email, filename)

                self.send_json(200, {
                    "restored": True,
                    "state": restored_state
                })
                return

            self.send_json(404, {"error": "Endpoint not found."})

        except FileNotFoundError as error:
            self.send_json(404, {"error": str(error)})
        except ValueError as error:
            self.send_json(400, {"error": str(error)})
        except Exception:
            LOGGER.exception("Unexpected error while handling POST.")
            self.send_json(
                500,
                {"error": "The local backend could not complete the request."}
            )


# -------------------------------------------------------------------------
# 8. START THE APPLICATION
# -------------------------------------------------------------------------
def run_server():
    """
    Start the local server and wait for browser requests.

    Press Ctrl+C in this terminal to stop the service.
    Saved JSON and backup files will remain on the computer.
    """
    make_required_folders()

    server = ThreadingHTTPServer(
        (HOST, PORT),
        FinNestRequestHandler
    )
    server.daemon_threads = True

    print("")
    print("============================================")
    print(" FinNest local Python backend is running")
    print("============================================")
    print(" URL       : http://" + HOST + ":" + str(PORT))
    print(" Health    : http://" + HOST + ":" + str(PORT) + "/api/health")
    print(" Data      : " + str(DATA_FOLDER))
    print(" Libraries : pandas, numpy")
    print(" Stop      : Press Ctrl+C")
    print("============================================")
    print("")

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping FinNest. Your JSON files have been kept.")
    finally:
        server.server_close()


# This condition is true when you run: python main.py
# It is false if another Python file imports the functions for testing.
if __name__ == "__main__":
    run_server()
