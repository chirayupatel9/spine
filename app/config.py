import os
import secrets
from pathlib import Path


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


def _private(path: Path) -> None:
    try:
        os.chmod(path, 0o600)
    except OSError:  # Windows, or a filesystem that ignores modes
        pass


MUSIC_DIR = Path(_env("MUSIC_DIR", "/music"))
DATA_DIR = Path(_env("DATA_DIR", "/data"))
ART_DIR = DATA_DIR / "art"
DB_PATH = DATA_DIR / "albumviewer.db"

# Public base URL the browser uses, e.g. https://albums.example.com or http://127.0.0.1:8000
PUBLIC_URL = _env("PUBLIC_URL", "http://127.0.0.1:8000").rstrip("/")

# Sign in with Google: a Web application OAuth client from console.cloud.google.com, with
# {PUBLIC_URL}/auth/google/callback as its redirect URI. Once set, Google (and Spotify) sign-in
# replace the password. ADMIN_EMAIL is the Google account that runs the server.
GOOGLE_CLIENT_ID = _env("GOOGLE_CLIENT_ID")
GOOGLE_CLIENT_SECRET = _env("GOOGLE_CLIENT_SECRET")
GOOGLE_REDIRECT_URI = f"{PUBLIC_URL}/auth/google/callback"
ADMIN_EMAIL = _env("ADMIN_EMAIL").lower()
PASSWORD_SIGN_IN = not (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET)

# For the people who review the Android app for Google Play: they can't sign in with Google or
# Spotify, so this password signs them in, to an account of their own (never the admin's) that has
# the demo shelf. Ignored if it's shorter than 12 characters.
REVIEW_PASSWORD = _env("REVIEW_PASSWORD") if len(_env("REVIEW_PASSWORD")) >= 12 else ""

# YouTube and YouTube Music: each person can connect theirs (read only). It uses the Google OAuth
# client above, with the YouTube Data API v3 turned on in its Google Cloud project. YOUTUBE=0 hides it.
YOUTUBE = _env("YOUTUBE", "1").lower() not in ("0", "false", "no")

SPOTIFY_CLIENT_ID = _env("SPOTIFY_CLIENT_ID")
SPOTIFY_CLIENT_SECRET = _env("SPOTIFY_CLIENT_SECRET")
SPOTIFY_REDIRECT_URI = f"{PUBLIC_URL}/auth/spotify/callback"

# Look up missing artwork online (iTunes Search, then MusicBrainz / Cover Art Archive)
ART_LOOKUP_ONLINE = _env("ART_LOOKUP_ONLINE", "1") not in ("0", "false", "no")

# Rescan the music folder every N minutes (0 = only on startup / manual rescan)
RESCAN_MINUTES = int(_env("RESCAN_MINUTES", "60") or 0)

# Largest request body accepted (cover uploads are the only big ones)
MAX_UPLOAD_MB = int(_env("MAX_UPLOAD_MB", "15") or 15)

# The Android app (a Trusted Web Activity). Served at /.well-known/assetlinks.json so Android lets
# that app open this site full screen. ANDROID_CERT_SHA256 lists the SHA-256 fingerprints of the
# certificates the app is signed with, comma-separated: Google Play's app-signing key, plus your
# upload key for builds you install yourself.
ANDROID_PACKAGE = _env("ANDROID_PACKAGE")
ANDROID_CERT_SHA256 = [f.strip() for f in _env("ANDROID_CERT_SHA256").split(",") if f.strip()]

AUDIO_EXTS = {".mp3", ".flac", ".m4a", ".mp4", ".aac", ".ogg", ".oga", ".opus", ".wav", ".aif", ".aiff", ".wma", ".alac"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}

try:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ART_DIR.mkdir(parents=True, exist_ok=True)
except PermissionError:
    pass
if not os.access(DATA_DIR, os.W_OK):
    raise SystemExit(
        f"Album Viewer can't write to its data folder {DATA_DIR}. In Docker, make the host folder you mount "
        f"there owned by the user the container runs as (PUID/PGID in .env, 1000 by default), "
        f"e.g. `sudo chown -R 1000:1000 ./data`.")

# Data from before the app was renamed from "Spine"
_old_db = DATA_DIR / "spine.db"
if _old_db.exists() and not DB_PATH.exists():
    for suffix in ("", "-wal", "-shm"):
        old = DATA_DIR / f"spine.db{suffix}"
        if old.exists():
            old.rename(DATA_DIR / f"albumviewer.db{suffix}")

_secret_file = DATA_DIR / ".secret"
SECRET_KEY = _env("SECRET_KEY")
if not SECRET_KEY:
    if _secret_file.exists():
        SECRET_KEY = _secret_file.read_text().strip()
    else:
        SECRET_KEY = secrets.token_hex(32)
        _secret_file.write_text(SECRET_KEY)
        _private(_secret_file)

# Login is always required. APP_PASSWORD sets the password; without it, one is generated on the
# first start and kept in DATA_DIR/password.txt (printed in the log that one time).
PASSWORD_FILE = DATA_DIR / "password.txt"
PASSWORD_GENERATED = False
APP_PASSWORD = _env("APP_PASSWORD")
PASSWORD_FROM_ENV = bool(APP_PASSWORD)
if not APP_PASSWORD:
    if PASSWORD_FILE.exists():
        APP_PASSWORD = PASSWORD_FILE.read_text().strip()
    if not APP_PASSWORD:
        APP_PASSWORD = secrets.token_urlsafe(12)
        PASSWORD_FILE.write_text(APP_PASSWORD + "\n")
        _private(PASSWORD_FILE)
        PASSWORD_GENERATED = True
