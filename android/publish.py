"""Publish an Android App Bundle to a Google Play track (internal testing unless told otherwise)
through the Google Play Developer API, as a service account.

The release workflow (.github/workflows/android.yml) runs it after building, with an access token
from GitHub's keyless sign-in to Google (PLAY_ACCESS_TOKEN). Elsewhere, a service account's JSON
key works too:

    pip install google-auth requests
    PLAY_SERVICE_ACCOUNT_JSON="$(cat key.json)" python android/publish.py app-release.aab

The service account needs "Release apps to testing tracks" for the app in Play Console, under
Users and permissions (README, "Android app").
"""
import argparse
import json
import os
import re
import sys
from urllib.parse import urlparse

APPS = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications"
UPLOADS = "https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications"


class PlayError(Exception):
    pass


def _ok(r):
    if r.status_code >= 400:
        try:
            msg = r.json()["error"]["message"]
        except Exception:
            msg = r.text[:500]
        raise PlayError(f"Google Play said {r.status_code}{_to(r)}: {msg}")
    return r


def _to(r) -> str:
    """Which call Play refused, e.g. " to PUT edits/.../listings/en-US"."""
    req = getattr(r, "request", None)
    if req is None:
        return ""
    path = re.sub(r"^.*/applications/[^/]+/?", "", urlparse(req.url).path)
    return f" to {req.method} " + re.sub(r"edits/[^/:]+", "edits/...", path or "(the app)")


# Play's answer when a release outside internal testing is for an app that was never published.
DRAFT_APP = "Only releases with status draft may be created on draft app"


def _release(code: int, name: str | None, status: str = "completed") -> dict:
    release = {"versionCodes": [str(code)], "status": status}
    if name:
        release["name"] = name[:50]   # shown in Play Console only
    return release


def _commit(session, app: str, edit: str) -> bool:
    """Commit the edit. True if it went out (or to Google's review) straight away. While Play Console
    holds changes that haven't been sent for review, Play only takes an edit that waits with them
    (changesNotSentForReview): then it's False, and the edit goes out with the rest when someone
    selects "Send for review" in Publishing overview."""
    r = session.post(f"{app}/edits/{edit}:commit", timeout=300)
    if r.status_code == 400 and "changesNotSentForReview" in r.text:
        _ok(session.post(f"{app}/edits/{edit}:commit", params={"changesNotSentForReview": "true"}, timeout=300))
        return False
    _ok(r)
    return True


def _edit(session, app: str, work) -> bool:
    """Run `work(edit)` in a new edit and commit it; if anything fails the edit is thrown away and
    Play is left as it was."""
    edit = _ok(session.post(f"{app}/edits", timeout=60)).json()["id"]
    try:
        work(edit)
        return _commit(session, app, edit)
    except BaseException:
        try:
            session.delete(f"{app}/edits/{edit}", timeout=60)
        except Exception:
            pass
        raise


def publish(session, package: str, bundle: str, track: str = "internal", name: str | None = None) -> tuple[int, str]:
    """Upload `bundle` and release it to everyone on `track`, in one edit. Returns the release's
    version code, and "out" if it went out straight away or "waiting" (see _commit)."""
    app = f"{APPS}/{package}"
    code = 0

    def work(edit):
        nonlocal code
        # A resumable upload: ask where to send the bundle, then send it there.
        size = os.path.getsize(bundle)
        start = _ok(session.post(
            f"{UPLOADS}/{package}/edits/{edit}/bundles", params={"uploadType": "resumable"},
            headers={"X-Upload-Content-Type": "application/octet-stream", "X-Upload-Content-Length": str(size)}, timeout=60))
        with open(bundle, "rb") as f:
            body = f.read()   # in memory (a few MB), so a retry after a token refresh sends it whole
        sent = _ok(session.put(start.headers["Location"], data=body, headers={"Content-Type": "application/octet-stream"}, timeout=900))
        code = int(sent.json()["versionCode"])
        _ok(session.put(f"{app}/edits/{edit}/tracks/{track}", json={"track": track, "releases": [_release(code, name)]}, timeout=60))

    state = "out" if _edit(session, app, work) else "waiting"   # sets code
    return code, state


def promote(session, package: str, code: int, track: str, name: str | None = None) -> str:
    """Release version `code`, already uploaded, on `track` too: closed testing, say. Returns "out"
    (to Google's review, for closed testing), "waiting" (see _commit), or "draft": until the app is
    first published, Play only takes draft releases outside internal testing, which are rolled out
    from Play Console."""
    app = f"{APPS}/{package}"

    def put(status):
        return lambda edit: _ok(session.put(f"{app}/edits/{edit}/tracks/{track}",
                                            json={"track": track, "releases": [_release(code, name, status)]}, timeout=60))
    try:
        return "out" if _edit(session, app, put("completed")) else "waiting"
    except PlayError as e:
        if DRAFT_APP not in str(e):
            raise

    def draft(edit):
        # A draft would replace what the track holds: leave a release that's on its way (in Google's review).
        there = _ok(session.get(f"{app}/edits/{edit}/tracks/{track}", timeout=60)).json().get("releases") or []
        if any(r.get("status") != "draft" for r in there):
            raise _Kept
        put("draft")(edit)
    try:
        _edit(session, app, draft)
    except _Kept:
        return "kept"
    return "draft"


class _Kept(Exception):
    """The track holds a release on its way to testers; nothing is changed."""


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("bundle", help="the signed .aab")
    ap.add_argument("--package", default="dev.chirayupatel.music")
    ap.add_argument("--track", default="internal", help="internal, alpha, beta or production")
    ap.add_argument("--also", action="append", default=[], metavar="TRACK",
                    help="release the same version on this track too (alpha is closed testing); repeatable. If that "
                         "fails, the first release stands and this exits with 3")
    ap.add_argument("--name", help="the release's name in Play Console (at most 50 characters)")
    a = ap.parse_args()
    token = os.environ.get("PLAY_ACCESS_TOKEN", "").strip()
    key = os.environ.get("PLAY_SERVICE_ACCOUNT_JSON", "").strip()
    if token:   # already signed in (the release workflow)
        import requests
        session = requests.Session()
        session.headers["Authorization"] = f"Bearer {token}"
    elif key:
        from google.auth.transport.requests import AuthorizedSession
        from google.oauth2 import service_account
        session = AuthorizedSession(service_account.Credentials.from_service_account_info(
            json.loads(key), scopes=["https://www.googleapis.com/auth/androidpublisher"]))
    else:
        print("Set PLAY_ACCESS_TOKEN (a token for the androidpublisher scope) or PLAY_SERVICE_ACCOUNT_JSON "
              "(a service account's JSON key).", file=sys.stderr)
        return 2
    try:
        code, state = publish(session, a.package, a.bundle, a.track, a.name)
    except PlayError as e:
        print(e, file=sys.stderr)
        return 1
    print(_said(code, a.package, a.track, state))
    failed = False
    for track in a.also:
        try:
            print(_said(code, a.package, track, promote(session, a.package, code, track, a.name)))
        except PlayError as e:
            print(f"Version {code} couldn't go on the {track} track too. {e}", file=sys.stderr)
            failed = True
    return 3 if failed else 0


def _said(code: int, package: str, track: str, state: str) -> str:
    if state == "out":
        return f"Version {code} of {package} is out on the {track} track (closed and open tracks: once Google has reviewed it)."
    if state == "draft":
        return (f"Version {code} of {package} is a draft on the {track} track: the app hasn't been published yet, so "
                "roll the release out in Play Console (the track's Edit release), then Send for review.")
    if state == "kept":
        return (f"Version {code} of {package} didn't go on the {track} track: the release there is still on its way "
                "(in Google's review). Once it's out, the next version goes there as usual.")
    return (f"Version {code} of {package} is on the {track} track, waiting with other changes in Play Console: "
            "select Send for review in Publishing overview.")


if __name__ == "__main__":
    sys.exit(main())
