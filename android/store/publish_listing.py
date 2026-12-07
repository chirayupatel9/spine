"""Publish Album Viewer's Google Play store listing from this folder: the words in listing.md, the
icon (../store_icon.png), the feature graphic and the screenshots, in one edit. Only what differs
from what Play has is sent (images are compared by their SHA-256); when nothing does, Play is left
alone, so an unchanged listing never starts a review.

The listing workflow (.github/workflows/play-listing.yml) runs it when any of them change on main, as
the release robot, which needs "Manage store presence" for the app in Play Console. Elsewhere:

    PLAY_ACCESS_TOKEN=<a token for the androidpublisher scope> python android/store/publish_listing.py
"""
from __future__ import annotations

import hashlib
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from publish import APPS, UPLOADS, PlayError, _edit, _ok  # noqa: E402  (android/publish.py)

HERE = Path(__file__).resolve().parent
LANGUAGE = "en-US"
LIMITS = {"App name": 30, "Short description": 80, "Full description": 4000}


def listing_text(md: str) -> dict[str, str]:
    """The sections of listing.md named in LIMITS: the text under each "## <name> (<limit>)" heading."""
    sections, name = {}, None
    for line in md.splitlines():
        heading = re.match(r"##\s+(.+?)\s*(?:\(\d+\))?\s*$", line)
        if heading:
            name = heading.group(1)
            sections[name] = []
        elif name:
            sections[name].append(line)
    text = {k: "\n".join(sections.get(k, [])).strip() for k in LIMITS}
    for k, limit in LIMITS.items():
        if not text[k]:
            raise ValueError(f'listing.md has no "## {k}" section')
        if len(text[k]) > limit:
            raise ValueError(f"{k} is {len(text[k])} characters; Google Play takes {limit}")
    return text


def images() -> dict[str, list[Path]]:
    """Each kind of graphic Play shows, and the files for it. The tablet shots (16:9) do for both sizes."""
    shots = HERE / "screenshots"
    tablet = sorted(shots.glob("tablet-*.png"))
    return {
        "icon": [HERE.parent / "store_icon.png"],
        "featureGraphic": [HERE / "feature-graphic.png"],
        "phoneScreenshots": sorted(shots.glob("phone-*.png")),
        "sevenInchScreenshots": tablet,
        "tenInchScreenshots": tablet,
    }


class _Unchanged(Exception):
    """Play already has it all: the edit is thrown away, nothing is committed."""


def publish_listing(session, package: str) -> str:
    """Make the listing's words and graphics this folder's. Returns "out" (it went out straight
    away), "waiting" (with other changes in Play Console; see publish._commit), or "unchanged"."""
    text = listing_text((HERE / "listing.md").read_text(encoding="utf-8"))
    want = {"title": text["App name"], "shortDescription": text["Short description"], "fullDescription": text["Full description"]}
    app = f"{APPS}/{package}"
    changed = []

    def work(edit):
        listing = f"{app}/edits/{edit}/listings/{LANGUAGE}"
        r = session.get(listing, timeout=60)
        have = r.json() if r.status_code == 200 else {}
        if any(have.get(k) != v for k, v in want.items()):
            _ok(session.put(listing, json={"language": LANGUAGE, **want}, timeout=60))
            changed.append("words")
        for kind, files in images().items():
            if not files or not all(f.exists() for f in files):
                raise PlayError(f"Missing {kind}: {', '.join(str(f) for f in files) or 'no files'}")
            there = [i.get("sha256") for i in (_ok(session.get(f"{listing}/{kind}", timeout=60)).json().get("images") or [])]
            if there == [hashlib.sha256(f.read_bytes()).hexdigest() for f in files]:
                continue
            _ok(session.delete(f"{listing}/{kind}", timeout=60))   # replace, don't add to, what's there
            for f in files:
                _ok(session.post(f"{UPLOADS}/{package}/edits/{edit}/listings/{LANGUAGE}/{kind}",
                                 params={"uploadType": "media"}, data=f.read_bytes(),
                                 headers={"Content-Type": "image/png"}, timeout=120))
            changed.append(kind)
        if not changed:
            raise _Unchanged

    try:
        went_out = _edit(session, app, work)
    except _Unchanged:
        return "unchanged"
    print("Changed: " + ", ".join(changed))
    return "out" if went_out else "waiting"


def main() -> int:
    token = os.environ.get("PLAY_ACCESS_TOKEN", "").strip()
    if not token:
        print("Set PLAY_ACCESS_TOKEN to a token for the androidpublisher scope.", file=sys.stderr)
        return 2
    import requests
    session = requests.Session()
    session.headers["Authorization"] = f"Bearer {token}"
    package = os.environ.get("PLAY_PACKAGE", "dev.chirayupatel.music")
    try:
        state = publish_listing(session, package)
    except (PlayError, ValueError) as e:
        print(e, file=sys.stderr)
        return 1
    print({"out": "The store listing is updated on Google Play.",
           "waiting": "The store listing is saved in Play Console with other changes: select Send for review in Publishing overview.",
           "unchanged": "Google Play already has this listing: nothing to send."}[state])
    return 0


if __name__ == "__main__":
    sys.exit(main())
