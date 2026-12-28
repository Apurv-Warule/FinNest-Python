"""Desktop entry point for the FinNest local backend.

The packaged desktop app uses the existing Python API and JSON storage code.
It adds static-file hosting so the React dashboard and local API share one
localhost origin, and moves writable data into the current Windows user's
AppData folder.
"""
from __future__ import annotations

import logging
import mimetypes
import os
import shutil
import sys
from pathlib import Path
from urllib.parse import unquote, urlparse

if not getattr(sys, "frozen", False):
    REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(REPOSITORY_ROOT))

from backend import main as backend  # noqa: E402


def runtime_root() -> Path:
    """Return the folder containing bundled read-only application resources."""
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent))
    return Path(__file__).resolve().parents[1]


def configure_user_storage() -> Path:
    """Use AppData and copy legacy repository data once, without deleting it."""
    if os.environ.get("FINNEST_DATA_DIR"):
        data_dir = Path(os.environ["FINNEST_DATA_DIR"]).expanduser().resolve()
    elif os.name == "nt":
        roaming = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming"))
        data_dir = (roaming / "FinNest" / "data").resolve()
    else:
        data_dir = (Path.home() / ".local" / "share" / "FinNest" / "data").resolve()

    legacy_candidates = []
    configured_legacy = os.environ.get("FINNEST_LEGACY_DATA_DIR")
    if configured_legacy:
        legacy_candidates.append(Path(configured_legacy).expanduser())
    legacy_candidates.extend(
        [
            Path.home() / "FinNest-Python" / "backend" / "data",
            Path.home() / "Downloads" / "FinNest-Python" / "backend" / "data",
            Path.home() / "Desktop" / "FinNest-Python" / "backend" / "data",
        ]
    )

    # Only migrate when the new profile folder has no saved profile JSON.
    existing_profiles = data_dir / "profiles"
    has_new_profile = existing_profiles.exists() and any(existing_profiles.glob("*.json"))
    if not has_new_profile:
        for legacy_dir in legacy_candidates:
            try:
                source = legacy_dir.expanduser().resolve()
                if source == data_dir or not source.is_dir():
                    continue
                source_has_data = any(source.rglob("*.json"))
                if source_has_data:
                    shutil.copytree(source, data_dir, dirs_exist_ok=True)
                    logging.getLogger("finnest.desktop").info(
                        "Copied existing local FinNest data from %s", source
                    )
                    break
            except OSError:
                logging.getLogger("finnest.desktop").exception(
                    "Could not migrate legacy data from %s", legacy_dir
                )

    backend.PORT = int(os.environ.get("FINNEST_PORT", str(backend.PORT)))
    backend.DATA_FOLDER = data_dir
    backend.PROFILE_FOLDER = data_dir / "profiles"
    backend.BACKUP_FOLDER = data_dir / "backups"
    return data_dir


def install_dashboard_routes(frontend_dir: Path) -> None:
    """Serve the built React app beside the Python API on localhost."""
    root = frontend_dir.resolve()
    index_file = root / "index.html"
    if not index_file.is_file():
        raise FileNotFoundError(
            "The FinNest dashboard files are missing: " + str(index_file)
        )

    original_do_get = backend.FinNestRequestHandler.do_GET

    def desktop_do_get(handler) -> None:
        parsed = urlparse(handler.path)
        if parsed.path.startswith("/api/"):
            original_do_get(handler)
            return

        relative = unquote(parsed.path).lstrip("/")
        requested = (root / relative).resolve()
        try:
            requested.relative_to(root)
        except ValueError:
            handler.send_error(403, "Invalid asset path")
            return

        if requested.is_dir():
            requested = requested / "index.html"
        if not requested.is_file():
            # Client-side routes should load the React application shell.
            requested = index_file

        try:
            content = requested.read_bytes()
        except OSError:
            handler.send_error(404, "Dashboard asset not found")
            return

        content_type, _ = mimetypes.guess_type(requested.name)
        if not content_type:
            content_type = "application/octet-stream"
        if content_type.startswith(("text/", "application/javascript")):
            content_type += "; charset=utf-8"

        handler.send_response(200)
        handler.send_header("Content-Type", content_type)
        handler.send_header("Content-Length", str(len(content)))
        if requested.name == "index.html":
            handler.send_header("Cache-Control", "no-cache")
        else:
            handler.send_header("Cache-Control", "public, max-age=31536000, immutable")
        handler.end_headers()
        handler.wfile.write(content)

    backend.FinNestRequestHandler.do_GET = desktop_do_get


def main() -> None:
    """Prepare persistent folders, mount the dashboard, and start the API."""
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s | %(levelname)s | %(message)s",
    )
    data_dir = configure_user_storage()
    bundle_root = runtime_root()
    frontend_dir = Path(
        os.environ.get("FINNEST_FRONTEND_DIST", bundle_root / "frontend" / "dist")
    ).expanduser()
    install_dashboard_routes(frontend_dir)
    backend.make_required_folders()
    logging.getLogger("finnest.desktop").info(
        "FinNest desktop backend starting; user data is stored in %s", data_dir
    )
    backend.run_server()


if __name__ == "__main__":
    main()
