"""Releasing to Google Play (android/publish.py) and publishing the store listing
(android/store/publish_listing.py), against a fake Google Play."""
import hashlib
import importlib.util
import json
import sys

import pytest

from conftest import ROOT

sys.path.insert(0, str(ROOT / "android"))
publish = importlib.import_module("publish")
_spec = importlib.util.spec_from_file_location("publish_listing", ROOT / "android" / "store" / "publish_listing.py")
listing = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(listing)


class Answer:
    def __init__(self, status=200, body=None, headers=None):
        self.status_code, self._body, self.headers = status, body or {}, headers or {}
        self.text = json.dumps(self._body)

    def json(self):
        return self._body


class FakePlay:
    """Edits, uploads and tracks, as the Play Developer API answers them."""

    def __init__(self, held=False, refuse_track=None, draft_app=False):
        self.held = held                  # Play Console has changes that weren't sent for review
        self.refuse_track = refuse_track
        self.draft_app = draft_app        # never published: outside internal testing, drafts only
        self.edits, self.committed, self.deleted, self.tracks, self.uploads = 0, [], [], {}, []
        self.images = {}                  # the listing's graphics on Play: kind -> SHA-256 of each, in order

    def post(self, url, params=None, data=None, **kw):
        if url.endswith("/edits"):
            self.edits += 1
            return Answer(body={"id": f"e{self.edits}"})
        if url.endswith(":commit"):
            if self.held and not (params or {}).get("changesNotSentForReview"):
                return Answer(400, {"error": {"message": "Changes cannot be sent for review automatically. "
                                                         "Please set the query parameter changesNotSentForReview to true."}})
            self.committed.append(url.split("/edits/")[1].split(":")[0])
            return Answer()
        if url.endswith("/bundles"):
            return Answer(headers={"Location": "https://upload.example/bundle"})
        kind = url.rsplit("/", 1)[1]   # a listing graphic
        self.uploads.append(kind)
        self.images.setdefault(kind, []).append(hashlib.sha256(data).hexdigest())
        return Answer(body={"image": {}})

    def get(self, url, **kw):
        last = url.rsplit("/", 1)[1]
        if "/tracks/" in url:
            return Answer(body={"track": last, "releases": self.tracks.get(last, {}).get("releases", [])})
        if last == "en-US":   # the listing's words
            return Answer(body=self.tracks["en-US"]) if "en-US" in self.tracks else Answer(404, {"error": {"message": "Not found"}})
        return Answer(body={"images": [{"sha256": h} for h in self.images.get(last, [])]})

    def put(self, url, json=None, data=None, **kw):
        if url == "https://upload.example/bundle":
            return Answer(body={"versionCode": 37})
        track = url.rsplit("/", 1)[1]
        if track == self.refuse_track:
            return Answer(403, {"error": {"message": "The caller does not have permission"}})
        if self.draft_app and track != "internal" and json["releases"][0]["status"] != "draft":
            return Answer(400, {"error": {"message": "Only releases with status draft may be created on draft app."}})
        self.tracks[track] = json
        return Answer(body=json)

    def delete(self, url, **kw):
        self.deleted.append(url)
        self.images.pop(url.rsplit("/", 1)[1], None)
        return Answer()


@pytest.fixture
def bundle(tmp_path):
    f = tmp_path / "app-release.aab"
    f.write_bytes(b"a bundle")
    return str(f)


def test_a_release_goes_to_internal_testing_and_then_to_closed_testing(bundle):
    play = FakePlay()
    code, state = publish.publish(play, "dev.x", bundle, "internal", "37 · A change")
    assert (code, state) == (37, "out")
    assert publish.promote(play, "dev.x", code, "alpha", "37 · A change") == "out"
    for track in ("internal", "alpha"):
        assert play.tracks[track]["releases"] == [{"versionCodes": ["37"], "status": "completed", "name": "37 · A change"}]
    assert play.committed == ["e1", "e2"] and play.deleted == []


def test_with_changes_waiting_in_play_console_a_release_waits_with_them(bundle):
    play = FakePlay(held=True)
    assert publish.publish(play, "dev.x", bundle) == (37, "waiting")
    assert play.committed == ["e1"]


def test_until_the_app_is_published_closed_testing_gets_a_draft_release(bundle):
    """Play only takes draft releases outside internal testing for an app that was never published;
    the first one is rolled out from Play Console."""
    play = FakePlay(draft_app=True)
    code, state = publish.publish(play, "dev.x", bundle)
    assert state == "out" and play.tracks["internal"]["releases"][0]["status"] == "completed"
    assert publish.promote(play, "dev.x", code, "alpha") == "draft"
    assert play.tracks["alpha"]["releases"] == [{"versionCodes": ["37"], "status": "draft"}]
    assert "roll the release out in Play Console" in publish._said(code, "dev.x", "alpha", "draft")


def test_a_release_in_review_is_not_replaced_by_a_draft(bundle):
    """While the app's first closed-testing release waits for Google's review, a new version's draft
    would replace it (and take it out of the review): the track is left as it is."""
    play = FakePlay(draft_app=True)
    play.tracks["alpha"] = {"track": "alpha", "releases": [{"versionCodes": ["36"], "status": "completed"}]}
    code, _ = publish.publish(play, "dev.x", bundle)
    assert publish.promote(play, "dev.x", code, "alpha") == "kept"
    assert play.tracks["alpha"]["releases"] == [{"versionCodes": ["36"], "status": "completed"}]
    assert play.committed == ["e1"]


def test_a_refused_release_leaves_play_as_it_was(bundle):
    play = FakePlay(refuse_track="alpha")
    code, _ = publish.publish(play, "dev.x", bundle)
    with pytest.raises(publish.PlayError, match="403"):
        publish.promote(play, "dev.x", code, "alpha")
    assert play.tracks == {"internal": play.tracks["internal"]}
    assert play.committed == ["e1"] and play.deleted[-1].endswith("/edits/e2")


def test_the_store_listing_is_published_from_the_repository():
    text = listing.listing_text((ROOT / "android" / "store" / "listing.md").read_text(encoding="utf-8"))
    assert text["App name"] == "Album Viewer"
    assert len(text["Short description"]) <= 80 and len(text["Full description"]) <= 4000
    assert "REVIEW_PASSWORD" not in text["Full description"]   # the reviewers' notes stay out of the listing
    play = FakePlay()
    assert listing.publish_listing(play, "dev.x") == "out"
    assert play.tracks["en-US"]["title"] == "Album Viewer"
    assert play.uploads.count("phoneScreenshots") == 2 and play.uploads.count("tenInchScreenshots") == 2
    assert {"icon", "featureGraphic", "sevenInchScreenshots"} <= set(play.uploads)
    assert sum(u.endswith("/phoneScreenshots") for u in play.deleted) == 1   # what was there is replaced
    with pytest.raises(ValueError, match="Short description is 81"):
        listing.listing_text("## App name (30)\nX\n## Short description (80)\n" + "y" * 81 + "\n## Full description\nZ")


def test_an_unchanged_listing_leaves_play_alone():
    """Sending the same listing again would start a review for nothing: nothing is committed."""
    play = FakePlay()
    assert listing.publish_listing(play, "dev.x") == "out"
    uploads, committed = len(play.uploads), list(play.committed)
    assert listing.publish_listing(play, "dev.x") == "unchanged"
    assert len(play.uploads) == uploads and play.committed == committed and play.deleted[-1].endswith("/edits/e2")
    play.images["featureGraphic"] = ["something else"]   # one graphic differs: only that one goes up
    assert listing.publish_listing(play, "dev.x") == "out"
    assert play.uploads[uploads:] == ["featureGraphic"]
