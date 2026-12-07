/* Album Viewer — your albums as a row of spines on a wall display. Spotify, a local library, or the demo shelf. */
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const store = {   // settings saved before the rename (under "spine:") are still read
  get(k, d) {
    try { const v = localStorage.getItem("albumviewer:" + k) ?? localStorage.getItem("spine:" + k); return v === null ? d : JSON.parse(v); }
    catch { return d; }
  },
  set(k, v) { try { localStorage.setItem("albumviewer:" + k, JSON.stringify(v)); } catch {} },
};

const S = {
  albums: [],
  byId: new Map(),
  els: new Map(),          // album id -> spine element
  list: [],                // albums currently on the row, in order
  source: store.get("source", "all"),
  sort: store.get("sort", "artist"),
  search: "",
  status: null,
  openId: null,            // album pulled open on the shelf
  sheet: null,             // album shown in the details sheet
  details: new Map(),      // id -> album with track_list
  H: 300,                  // screen height in px
};

async function api(path, opts = {}) {
  const init = { method: opts.method || "GET", headers: {} };
  if (opts.body instanceof FormData) init.body = opts.body;
  else if (opts.body !== undefined) { init.body = JSON.stringify(opts.body); init.headers["Content-Type"] = "application/json"; }
  const r = await fetch(path, init);
  if (r.status === 401 && path.startsWith("/api/") && !path.startsWith("/api/spotify")) { location.href = "/login"; throw new Error("login"); }
  let data = null;
  try { data = await r.json(); } catch {}
  if (!r.ok) throw new Error((data && data.detail) || r.statusText);
  return data;
}

let toastTimer;
function toast(msg, ms = 3200) {
  const t = $("#toast"); t.textContent = msg; reveal(t, true);
  clearTimeout(toastTimer); toastTimer = setTimeout(() => reveal(t, false), ms);
}
const fmt = s => { if (!s && s !== 0) return ""; s = Math.round(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const icon = name => `<svg><use href="#i-${name}"/></svg>`;
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }

/* ======================================================== motion
   The curves and the album-opening duration live in style.css. Scripted motion (scrolling the row,
   the cover flying into the album sheet, neighbours sliding while arranging) reads them from there,
   so it moves in step with the CSS. */

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const cssVal = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const cssMs = name => parseFloat(cssVal(name)) || 0;

function bezier(x1, y1, x2, y2) {   // CSS cubic-bezier() as a function of progress 0..1
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const X = t => ((ax * t + bx) * t + cx) * t, Y = t => ((ay * t + by) * t + cy) * t;
  const dX = t => (3 * ax * t + 2 * bx) * t + cx;
  return x => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {   // Newton, then bisection if it stalls
      const e = X(t) - x;
      if (Math.abs(e) < 1e-5) return Y(t);
      const d = dX(t);
      if (Math.abs(d) < 1e-6) break;
      t -= e / d;
    }
    let lo = 0, hi = 1; t = x;
    while (hi - lo > 1e-5) { if (X(t) < x) lo = t; else hi = t; t = (lo + hi) / 2; }
    return Y(t);
  };
}
const easeCache = new Map();
function cssEase(name) {
  const v = cssVal(name);
  if (!easeCache.has(v)) easeCache.set(v, bezier(...(v.match(/-?[\d.]+/g) || [0, 0, 1, 1]).map(Number)));
  return easeCache.get(v);
}

/* Show or hide an element that starts [hidden], animated by CSS transitions keyed on .in.
   Interruptible: showing it again while it is leaving reverses from wherever it is. */
function reveal(el, show, exitMs = 160) {
  clearTimeout(el._hideT);
  if (show) {
    if (el.hidden) { el.hidden = false; void el.offsetWidth; }
    el.classList.add("in");
  } else if (!el.hidden) {
    el.classList.remove("in");
    el._hideT = setTimeout(() => (el.hidden = true), reduceMotion.matches ? 0 : exitMs);
  }
}

/* The shelf runs left to right, or top to bottom on phones (S.vertical). These read and write
   positions along whichever way it runs, so the rest of the code doesn't care. */
const ROW = document.getElementById("row");
const ax = {
  pos: () => (S.vertical ? ROW.scrollTop : ROW.scrollLeft),
  set: v => { if (S.vertical) ROW.scrollTop = v; else ROW.scrollLeft = v; },
  view: () => (S.vertical ? ROW.clientHeight : ROW.clientWidth),
  total: () => (S.vertical ? ROW.scrollHeight : ROW.scrollWidth),
  start: el => (S.vertical ? el.offsetTop : el.offsetLeft),
  rStart: r => (S.vertical ? r.top : r.left),
  rSize: r => (S.vertical ? r.height : r.width),
  rEnd: r => (S.vertical ? r.bottom : r.right),
  client: e => (S.vertical ? e.clientY : e.clientX),
  shift: d => (S.vertical ? `0 ${d}px` : `${d}px 0`),
};
// A short tick under the finger. Browsers allow it only after the person has touched the page.
const haptic = (ms = 8) => { try { if (navigator.userActivation?.hasBeenActive !== false) navigator.vibrate?.(ms); } catch {} };

/* FLIP: run `mutate` (which moves elements in the layout), then slide each of `els` from where it
   was to where it now is. Uses `translate`, so a `transform` set by CSS (the lifted spine) is kept. */
function flip(els, mutate, ms = 200) {
  if (reduceMotion.matches) return mutate();
  const before = els.map(el => ax.rStart(el.getBoundingClientRect()));
  mutate();
  for (const el of els) for (const an of el.getAnimations()) if (an.id === "flip") an.cancel();
  const after = els.map(el => ax.rStart(el.getBoundingClientRect()));
  const easing = cssVal("--ease-out");
  els.forEach((el, i) => {
    const d = before[i] - after[i];
    if (Math.abs(d) > 0.5) el.animate([{ translate: ax.shift(d) }, { translate: "0 0" }], { duration: ms, easing, id: "flip" });
  });
}

/* ======================================================== arranging */

const artistKey = s => (s || "").replace(/^the\s+/i, "").trim();
/* Who an album is by, for sorting and the A-Z rail. A playlist goes by its own name: the shelf
   doesn't show who made it. */
const byName = a => a.kind === "playlist" ? a.title : a.artist;
const cmp = (a, b) => (a || "").localeCompare(b || "", undefined, { sensitivity: "base", numeric: true });

function hueKey(hex) {
  const n = parseInt((hex || "#333333").slice(1), 16);
  const r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (d < 0.08) return 1000 + (1 - l); // greys after colours, light to dark
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return ((h * 60 + 360) % 360) + (1 - l) * 0.5;
}

const SORTS = {
  artist: (a, b) => cmp(artistKey(byName(a)), artistKey(byName(b))) || cmp(a.year, b.year) || cmp(a.title, b.title),
  decade: (a, b) => cmp(a.year || "9999", b.year || "9999") || cmp(artistKey(byName(a)), artistKey(byName(b))),
  added: (a, b) => (b.added_at || 0) - (a.added_at || 0),
  title: (a, b) => cmp(a.title, b.title),
  color: (a, b) => hueKey(a.color) - hueKey(b.color),
  manual: (a, b) => (a.pos ?? 1e9) - (b.pos ?? 1e9) || SORTS.artist(a, b),
};

const inSource = a => S.source === "all" || (S.source === "playlist" ? a.kind === "playlist" :
  S.source === "local" ? a.source === "local" || a.source === "device" : a.source === S.source);
function visibleAlbums() {
  const q = S.search.trim().toLowerCase();
  return S.albums.filter(a => inSource(a) &&
    (!q || a.title.toLowerCase().includes(q) || (a.kind !== "playlist" && a.artist.toLowerCase().includes(q)))).sort(SORTS[S.sort]);
}

function indexKey(a) {
  if (S.sort === "artist" || S.sort === "title") {
    const c = (S.sort === "artist" ? artistKey(byName(a)) : a.title.replace(/^the\s+/i, "")).normalize("NFKD")[0]?.toUpperCase() || "#";
    return /[A-Z]/.test(c) ? c : "#";
  }
  if (S.sort === "decade") return a.year ? `${a.year.slice(0, 3)}0s` : "Undated";
  return null;
}

/* ======================================================== the display */

function layout() {
  const screen = $("#screen"), device = $("#device"), room = $("#room");
  const shape = store.get("shape", "bar");
  const aspect = shape === "wide" ? 3.2 : 5.33;
  // Phones: the shelf turns 90 degrees and fills the screen; an open album is a square as wide as it.
  S.vertical = matchMedia("(max-width: 600px)").matches;
  document.body.classList.toggle("vertical", S.vertical);
  if (S.vertical) {
    screen.style.height = "";
    S.H = Math.round(screen.clientWidth) || 300;
    document.documentElement.style.setProperty("--screen-h", S.H + "px");
    return;
  }
  if (document.body.classList.contains("wallmode")) {
    // Edge to edge. A stretched-bar display fills naturally; on a tablet the bar is letterboxed
    // unless the shape is "fill".
    const vw = room.clientWidth || innerWidth, vh = room.clientHeight || innerHeight;
    S.H = Math.round(shape === "fill" ? vh : Math.min(vh, vw / aspect));
  } else {
    const pad = parseFloat(getComputedStyle(device).paddingTop) * 2 || 0;
    const width = device.clientWidth - pad;
    const avail = room.clientHeight - 140 - pad;
    const want = shape === "fill" ? avail : width / aspect;
    const floor = Math.min(220, Math.max(130, width * 0.6));   // phones: keep spines wide enough to read
    S.H = Math.round(Math.max(floor, Math.min(want, avail)));
  }
  screen.style.height = S.H + "px";
  document.documentElement.style.setProperty("--screen-h", S.H + "px");
}

function spineWidth(a) {
  const n = a.tracks || 10;
  const f = n <= 6 ? 0.8 : n <= 16 ? 1 : n <= 24 ? 1.4 : 1.8;
  const jitter = 0.92 + (hash(a.id) % 100) / 100 * 0.16;
  return Math.max(9, Math.round(S.H / 12.5 * f * jitter));
}

function makeSpine(a) {
  const w = spineWidth(a), h = hash(a.id + a.title);
  const el = document.createElement("button");
  el.className = "spine" + (h % 3 === 0 ? " band" : "") + (h % 5 === 1 ? " serif" : "") +
    (a.hidden ? " hiddenalb" : "") + (w < 13 ? " tiny" : "") + (a.kind === "playlist" ? " playlist" : "");
  const fs = S.vertical ? clamp(w * 0.42, 9, 15) : clamp(w * 0.37, 7, 13);   // text runs along the spine
  el.style.cssText = `--w:${w}px;--c:${a.color};--t:${a.text_color};--fs:${fs.toFixed(1)}px`;
  el.dataset.id = a.id;
  el.dataset.w = w;
  el.setAttribute("role", "listitem");
  const list = a.kind === "playlist";
  el.setAttribute("aria-label", list ? `${a.title}, playlist` : `${a.artist}, ${a.title}`);
  el.title = list ? a.title : `${a.artist} — ${a.title}${a.year ? ` (${a.year})` : ""}`;
  el.innerHTML = `<span class="lbl">${list ? "" : `<b>${esc(a.artist)}</b>`}<span>${esc(a.title)}</span></span><i class="mark"></i>`;
  return el;
}

function addCover(el, a) {
  if (el.querySelector(".cover")) return;
  el.insertAdjacentHTML("beforeend",
    (a.art ? `<img class="cover" alt="" draggable="false" src="${esc(a.art)}">`
           : `<span class="cover nocover"><b>${esc(a.title)}</b><span>${esc(a.artist)}</span></span>`) +
    `<span class="pill"><span class="eq"><i></i><i></i><i></i></span><span class="pl">Now playing</span></span>` +
    `<span class="putback" title="Put back">${icon("close")}</span>`);
  updatePill();
}

function render() {
  Ghost.hide(true);
  layout();
  document.body.classList.toggle("notext", !store.get("spineNames", true));
  const row = $("#row");
  const list = visibleAlbums();
  const prevScroll = ax.pos();
  S.list = list;
  S.els.clear();
  row.classList.add("instant");
  row.innerHTML = "";
  const frag = document.createDocumentFragment();
  const fresh = S.fresh; S.fresh = null;   // albums that just arrived from a sync, scan or demo load
  let k = 0;
  for (const a of list) {
    const el = makeSpine(a);
    if (fresh?.has(a.id)) { el.classList.add("arrive"); el.style.setProperty("--d", Math.min(k++ * 18, 360) + "ms"); }
    if (a.id === S.openId) {
      el.classList.add("open"); addCover(el, a);
      if (Player.mode && Player.albumId() === a.id) { addVinyl(el, a); el.classList.add("out"); setSpin(el.querySelector(".vinyl .label"), Player.playing(), true); }
    }
    S.els.set(a.id, el);
    frag.appendChild(el);
  }
  row.appendChild(frag);
  $("#empty").hidden = S.albums.length > 0 || !S.loaded;
  renderIndex();
  if (S.openId && S.els.has(S.openId)) centerOn(S.openId, false);
  else ax.set(prevScroll);
  requestAnimationFrame(() => requestAnimationFrame(() => row.classList.remove("instant")));
  updatePill();
  updateHint();
}

function renderIndex() {
  const nav = $("#index");
  nav.innerHTML = "";
  nav.classList.remove("thumb");
  S.keyAt = null; S.thumb = null;
  const firsts = new Map();
  if (S.list.length >= 8) for (const a of S.list) { const k = indexKey(a); if (k !== null && !firsts.has(k)) firsts.set(k, a.id); }
  if (firsts.size < 2) {
    // No letters in this order (manual, recently added, colour). On a phone the rail becomes a
    // handle you drag instead, with a bubble saying where you are.
    if (S.vertical && S.list.length >= 12 && ax.total() > ax.view() * 1.5) {
      nav.classList.add("thumb");
      nav.innerHTML = '<i class="rail-thumb"></i>';
      S.thumb = nav.firstChild;
      placeThumb();
    }
    return;
  }
  S.keyAt = new Map(S.list.map(a => [a.id, indexKey(a)]));
  for (const [k, id] of firsts) {
    const b = document.createElement("button");
    // The phone rail is narrow: decades read '70s there.
    b.textContent = S.vertical && /^\d{4}s$/.test(k) ? "’" + k.slice(2) : k;
    b.dataset.key = k; b.dataset.id = id;
    b.onclick = () => jumpTo(id, true);
    nav.appendChild(b);
  }
  if (S.vertical) {   // fit the rail to the room: one row per letter, never taller than it can be
    const room = $("#room");
    nav.style.setProperty("--ih", Math.max(12, Math.min(24, Math.floor((room.clientHeight - 32) / firsts.size))) + "px");
  }
  markIndex();
}

function jumpTo(id, animate) {
  const el = S.els.get(id);
  if (el) scrollRowTo(clamp(ax.start(el) - 1, 0, ax.total() - ax.view()), animate);
}

/* The spine in the middle of the view. */
function spineAtMiddle() {
  const kids = ROW.children, mid = ax.pos() + ax.view() / 2;
  let lo = 0, hi = kids.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ax.start(kids[m]) <= mid) lo = m; else hi = m - 1; }
  return kids[lo] || null;
}

let idxRaf = 0;
function markIndex() {
  idxRaf = 0;
  Lift.follow();
  if (S.thumb) return void placeThumb();
  if (!S.keyAt) return;
  const key = S.keyAt.get(spineAtMiddle()?.dataset.id);
  $$("#index button").forEach(b => b.classList.toggle("on", b.dataset.key === key));
}

/* The handle's length shows how much of the stack is in view, its place how far down you are. */
function placeThumb() {
  const t = S.thumb, track = rail.clientHeight, total = ax.total(), view = ax.view(), max = total - view;
  const h = Math.round(clamp(track * view / Math.max(1, total), 40, track * 0.5));
  if (t.offsetHeight !== h) t.style.height = h + "px";
  const y = (max > 0 ? clamp(ax.pos() / max, 0, 1) : 0) * (track - h);
  t.style.transform = `translateY(${y.toFixed(1)}px)`;
  return { y, h, track };
}

function updateHint() {
  let t = "";
  if (!S.albums.length) t = "";
  else if (!S.list.length) t = S.search ? `Nothing on the shelf matches “${S.search}”` : "Nothing on the shelf from this source yet";
  else if (S.sort === "manual") t = "Hold a spine, then drag it to a new place";
  else if (S.openId) t = "Tap the cover for tracks · tap another spine to play it";
  else t = "Tap a spine to play it";
  $("#hint").textContent = t;
}

/* ---------------- opening an album on the shelf */

function setOpen(id, animate = true) {
  if (S.openId === id) { if (id) centerOn(id, animate); return; }
  const prev = S.openId && S.els.get(S.openId);
  if (prev) {
    prev.classList.remove("open", "out");
    setSpin(prev.querySelector(".vinyl .label"), false);
    setTimeout(() => { if (!prev.classList.contains("open")) prev.querySelectorAll(".cover,.pill,.vinyl,.putback").forEach(n => n.remove()); }, 700);
  }
  S.openId = id;
  const el = id && S.els.get(id);
  if (el) {
    addCover(el, S.byId.get(id));
    el.classList.remove("lift");
    void el.offsetWidth;
    el.classList.add("open");
    el._openedAt = performance.now();
    centerOn(id, animate);
  }
  setGlow();
  updatePill();
  updateHint();
}

/* Where the row should scroll to so an album sits in the middle, using the widths it will have
   once the open/close transitions finish. */
function centerOn(id, animate) {
  const row = $("#row");
  let x = 0, target = null;
  const out = S.H * (parseFloat(getComputedStyle(document.body).getPropertyValue("--out")) || 1.62);
  for (const el of row.children) {
    const w = el.dataset.id === id || el.classList.contains("open") ? (el.classList.contains("out") ? out : S.H) : +el.dataset.w;
    if (el.dataset.id === id) target = x + w / 2;
    x += w;
  }
  if (target === null) return;
  const left = clamp(target - ax.view() / 2, 0, Math.max(0, x - ax.view()));
  // Same duration and curve as the CSS width transition: every spine's width moves by the same
  // fraction each frame, so the album travels smoothly to the middle instead of drifting past it.
  scrollRowTo(left, animate, { dur: cssMs("--open-dur"), ease: cssEase("--ease-open") });
}

let scrollAnim = 0, scrollTarget = null;
function stopScrollAnim() { cancelAnimationFrame(scrollAnim); scrollAnim = 0; scrollTarget = null; }
function scrollRowTo(left, animate, { dur, ease } = {}) {
  stopScrollAnim();
  const from = ax.pos(), dist = Math.abs(left - from);
  if (!animate || reduceMotion.matches || dur === 0) { ax.set(left); return; }
  if (dist < 1) return;
  dur ??= clamp(220 + Math.sqrt(dist) * 9, 240, 640);   // longer trips take a little longer, never sluggish
  ease ??= cssEase("--ease-out");
  scrollTarget = left;
  let t0 = null;
  const step = now => {
    t0 ??= now;   // start on the same frame as the CSS transitions
    const t = Math.min(1, (now - t0) / dur);
    ax.set(from + (left - from) * ease(t));
    if (t < 1) scrollAnim = requestAnimationFrame(step);
    else { scrollAnim = 0; scrollTarget = null; }
  };
  scrollAnim = requestAnimationFrame(step);
}

function updatePill() {
  const el = S.openId && S.els.get(S.openId);
  if (!el) return;
  syncVinyl(el);
  const pill = el.querySelector(".pill");
  if (!pill) return;
  const isPlayingAlbum = Player.albumId() === S.openId;
  const playing = isPlayingAlbum && Player.playing();
  pill.classList.toggle("paused", !playing);
  pill.querySelector(".pl").textContent = playing ? "Now playing" : isPlayingAlbum ? "Paused" : "Tap for tracks";
  pill.querySelector(".eq").hidden = !isPlayingAlbum;
}

/* The record in the open album's sleeve. When that album is the one playing, the slot widens and
   the record slides out into it, a moment after the album has opened, then spins while it plays. */
function addVinyl(el, a) {
  if (el.querySelector(".vinyl")) return;
  const v = document.createElement("span");
  v.className = "vinyl";
  v.innerHTML = `<span class="label" style="--lc:${esc(a?.color || "#3a3632")}">${a?.art ? `<img alt="" draggable="false" src="${esc(a.art)}">` : ""}</span><span class="sheen"></span>`;
  const cover = el.querySelector(".cover");
  if (cover) cover.before(v); else el.appendChild(v);
}
let outT = 0;
function syncVinyl(el) {
  const mine = !!Player.mode && Player.albumId() === el.dataset.id;
  if (mine !== el.classList.contains("out")) {
    clearTimeout(outT);
    const go = () => {
      if (S.els.get(S.openId) !== el || !el.classList.contains("open")) return;
      const now = !!Player.mode && Player.albumId() === el.dataset.id;
      if (now === el.classList.contains("out")) return;
      if (now) { addVinyl(el, S.byId.get(el.dataset.id)); void el.offsetWidth; }
      el.classList.toggle("out", now);
      centerOn(el.dataset.id, true);
      setSpin(el.querySelector(".vinyl .label"), now && Player.playing());
    };
    const wait = mine && !reduceMotion.matches ? (el._openedAt || 0) + cssMs("--open-dur") * 0.6 - performance.now() : 0;
    if (wait > 0) outT = setTimeout(go, wait); else go();
    return;
  }
  if (mine) setSpin(el.querySelector(".vinyl .label"), Player.playing());
}

/* Spin a record's label like a turntable: it speeds up over half a second when the music starts and
   coasts to a stop when it pauses, rather than freezing mid-turn. 33⅓ rpm is 1.8 s a turn. */
function setSpin(el, on, instant = false) {
  if (!el) return;
  if (reduceMotion.matches) on = false;
  let s = el._spin;
  if (!s) {
    if (!on) return;
    const anim = el.animate([{ transform: "rotate(0turn)" }, { transform: "rotate(1turn)" }], { duration: 1800, iterations: Infinity });
    anim.pause();
    s = el._spin = { anim, rate: 0, target: 0, raf: 0 };
  }
  const target = on ? 1 : 0;
  if (s.target === target && !instant && (s.raf || s.rate === target)) return;
  s.target = target;
  cancelAnimationFrame(s.raf); s.raf = 0;
  const apply = () => {
    if (s.rate <= 0) return s.anim.pause();
    s.anim.playbackRate = s.rate;   // the angle is kept; only the speed changes
    if (s.anim.playState !== "running") s.anim.play();
  };
  if (instant) { s.rate = target; return apply(); }
  let last = performance.now();
  const step = now => {
    const dt = Math.min(50, now - last); last = now;
    s.rate = target > s.rate ? Math.min(target, s.rate + dt / 500) : Math.max(target, s.rate - dt / 1100);
    apply();
    s.raf = s.rate === target ? 0 : requestAnimationFrame(step);
  };
  s.raf = requestAnimationFrame(step);
}

/* Lift: the spine under the cursor rises out of the shelf and its neighbours follow a little, like
   flicking through records in a crate. On a touch screen, the spine under your finger lifts. */
const Lift = {
  els: [], at: null, x: 0, y: 0, mouse: false,
  set(center, wave = true) {
    if (reduceMotion.matches || document.body.classList.contains("arranging")) center = null;
    if (S.vertical) {   // phones: the stack stays clipped to the screen's rounded corners, so a copy lifts instead
      for (const el of this.els) el.classList.remove("lift");
      this.els = [];
      Ghost.show(center && !center.classList.contains("open") ? center : null);
      this.at = center;
      return;
    }
    const next = new Map();
    if (center && !center.classList.contains("open")) {
      next.set(center, 1);
      let a = center.previousElementSibling, b = center.nextElementSibling;
      for (const v of wave ? [0.42, 0.14] : []) {
        if (a) { next.set(a, v); a = a.previousElementSibling; }
        if (b) { next.set(b, v); b = b.nextElementSibling; }
      }
    }
    for (const el of this.els) if (!next.has(el)) el.classList.remove("lift");
    for (const [el, v] of next) { el.style.setProperty("--lift", v); el.classList.add("lift"); }
    this.els = [...next.keys()];
    this.at = center;
  },
  clear() { if (this.els.length || Ghost.el) this.set(null); this.at = null; },
  // The shelf moved under a still cursor: lift whatever is under it now.
  follow() {
    if (!this.mouse) return;
    const el = Drag.moved ? null : document.elementFromPoint(this.x, this.y)?.closest("#row .spine") || null;
    if (el !== this.at) this.set(el);
  },
};

/* Phones: a copy of the lifted strip, laid over it and a little wider, reaching out to the left over
   the frame with a shadow, as the wall shelf's spines rise over theirs. The stack itself keeps its
   rounded corners, which is why the strip can't simply grow out of it. */
const Ghost = {
  el: null, src: null, leaving: [],
  show(src) {
    if (src === this.src) return;
    this.hide();
    if (!src) return;
    const r = src.getBoundingClientRect(), box = $("#screen").getBoundingClientRect();
    if (r.top < box.top - 1 || r.bottom > box.bottom + 1) return;   // only a strip wholly in view
    const reach = Math.round(Math.max(0, Math.min(S.H * 0.06, 18, r.left - 4)));   // out over the frame, not off the screen
    const g = src.cloneNode(true);
    g.classList.remove("lift", "arrive");
    g.classList.add("ghost");
    g.setAttribute("aria-hidden", "true"); g.removeAttribute("title"); g.tabIndex = -1;
    Object.assign(g.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
    g.dataset.left = r.left; g.dataset.width = r.width;
    document.body.appendChild(g);
    void g.offsetWidth;
    g.classList.add("up");
    g.style.left = r.left - reach + "px"; g.style.width = r.width + reach + "px";
    this.el = g; this.src = src;
  },
  hide(now = false) {
    const g = this.el;
    this.el = this.src = null;
    if (now) { this.leaving.forEach(x => x.remove()); this.leaving = []; g?.remove(); return; }
    if (!g) return;
    g.classList.remove("up");
    g.style.left = g.dataset.left + "px"; g.style.width = g.dataset.width + "px";
    this.leaving.push(g);
    setTimeout(() => { g.remove(); this.leaving = this.leaving.filter(x => x !== g); }, 180);
  },
};

/* Cross-fade two glow layers: the new colour is painted once on the hidden layer, then only
   opacity animates, which the compositor handles without repainting. */
function setGlow() {
  const a = S.byId.get(Player.albumId() || S.openId);
  const color = a && store.get("glow", true) ? a.color : "";
  const layers = $$(".glow");
  const cur = layers.find(l => l.classList.contains("on"));
  if ((cur?.dataset.c || "") === color) return;
  cur?.classList.remove("on");
  if (!color) return;
  const next = layers.find(l => l !== cur) || layers[0];
  next.style.setProperty("--glow", color);
  next.dataset.c = color;
  next.classList.add("on");
}

/* ---------------- loading */

/* The last shelf this device saw, kept so the app opens on it instantly (and works offline);
   the server's fresh copy replaces it moments later. Cleared on sign-out. */
const DATA_CACHE = "albumviewer-data";
const dataCache = {
  async get(url) { try { const r = await (await caches.open(DATA_CACHE)).match(url); return r ? await r.json() : null; } catch { return null; } },
  async put(url, json) { try { await (await caches.open(DATA_CACHE)).put(url, new Response(json, { headers: { "Content-Type": "application/json" } })); } catch {} },
  clear() {
    if (typeof caches === "undefined") return Promise.resolve();
    return Promise.all([DATA_CACHE, "albumviewer-art"].map(n => caches.delete(n).catch(() => {})));
  },
};

function applyAlbums(list, animateNew) {
  S.serverAlbums = list;
  list = list.concat(Device.shelf());
  if (animateNew) S.fresh = new Set(list.filter(a => !S.byId.has(a.id)).map(a => a.id));
  S.albums = list;
  S.byId = new Map(list.map(a => [a.id, a]));
  S.loaded = true;
  const hasDemo = list.some(a => a.source === "demo"), hasLists = list.some(a => a.kind === "playlist");
  const hasYt = list.some(a => a.source === "youtube");
  $('#sourceSeg [data-source="demo"]').hidden = !hasDemo;
  $('#sourceSeg [data-source="playlist"]').hidden = !hasLists;
  $('#sourceSeg [data-source="youtube"]').hidden = !hasYt;
  if ((S.source === "demo" && !hasDemo) || (S.source === "playlist" && !hasLists) || (S.source === "youtube" && !hasYt)) setSource("all");
  render();
}

async function loadAlbums() {
  const url = `/api/albums?include_hidden=${store.get("showHidden", false)}`;
  if (!S.loaded) {
    const cached = await dataCache.get(url);
    if (cached?.length) { S.json = JSON.stringify(cached); applyAlbums(cached, false); }
  }
  const list = await api(url);
  const json = JSON.stringify(list);
  dataCache.put(url, json);
  if (S.loaded && json === S.json) return;   // unchanged: don't redraw (no flicker, no lost scroll)
  S.json = json;
  applyAlbums(list, S.loaded);
}

async function detail(id, fresh = false) {
  if (id.startsWith("dev_")) {
    const d = Device.detail(id);
    if (!d) throw new Error("That album isn't in your music folder any more");
    return d;
  }
  if (!fresh && S.details.has(id)) return S.details.get(id);
  const a = await api(`/api/albums/${encodeURIComponent(id)}`);
  S.details.set(id, a);
  return a;
}

/* ======================================================== touching the row */

const row = $("#row");

row.addEventListener("click", e => {
  Ghost.hide(true);   // a tap opens the album: its lifted copy goes at once
  if (Drag.suppressClick) { Drag.suppressClick = false; return; }
  const el = e.target.closest(".spine");
  if (!el) return;
  const id = el.dataset.id;
  if (e.target.closest(".putback")) { haptic(8); putBack(id); return; }
  if (e.target.closest(".vinyl")) { haptic(6); Player.toggle(); return; }   // touch the record to pause it
  if (id === S.openId) openSheet(id, el.querySelector(".cover"));
  else tapToPlay(id);
});

async function tapToPlay(id) {
  haptic(10);
  setOpen(id);
  try { await Player.playAlbum(await detail(id)); }
  catch (err) { toast(err.message); }
}

/* lift: the mouse lifts the spine it is over (and its neighbours); a finger, the one it is on */
row.addEventListener("pointermove", e => {
  if (e.pointerType !== "mouse") return;
  Lift.mouse = true; Lift.x = e.clientX; Lift.y = e.clientY;
  const el = Drag.moved || Arrange.picked ? null : e.target.closest(".spine");
  if (el !== Lift.at) Lift.set(el);
});
row.addEventListener("pointerleave", e => { if (e.pointerType === "mouse") { Lift.mouse = false; Lift.clear(); } });
row.addEventListener("touchstart", e => {
  const el = e.touches.length === 1 ? e.target.closest(".spine") : null;
  Lift.mouse = false;
  Lift.set(el, false);
}, { passive: true });
row.addEventListener("touchend", () => Lift.clear(), { passive: true });
row.addEventListener("touchcancel", () => Lift.clear(), { passive: true });

/* mouse: drag to scroll with a little momentum (touch screens scroll natively) */
const Drag = { active: false, moved: false, startX: 0, startScroll: 0, lastX: 0, lastT: 0, v: 0, suppressClick: false };
let glideRaf = 0;
function glide(v) {
  cancelAnimationFrame(glideRaf);
  let last = performance.now();
  const step = now => {
    const dt = now - last; last = now;
    ax.set(ax.pos() + v * dt);
    v *= Math.pow(0.94, dt / 16);
    if (Math.abs(v) > 0.02) glideRaf = requestAnimationFrame(step);
  };
  glideRaf = requestAnimationFrame(step);
}

row.addEventListener("pointerdown", e => {
  stopScrollAnim(); cancelAnimationFrame(glideRaf);
  Arrange.down(e);
  if (e.pointerType !== "mouse" || e.button !== 0) return;
  const c = ax.client(e);
  Object.assign(Drag, { active: true, moved: false, startX: c, startScroll: ax.pos(), lastX: c, lastT: e.timeStamp, v: 0 });
});
addEventListener("pointermove", e => {
  if (Arrange.move(e)) return;
  if (!Drag.active) return;
  const c = ax.client(e), dx = c - Drag.startX;
  if (!Drag.moved && Math.abs(dx) > 5) { Drag.moved = true; row.classList.add("dragging"); }
  if (!Drag.moved) return;
  ax.set(Drag.startScroll - dx);
  const dt = e.timeStamp - Drag.lastT;
  if (dt > 0) Drag.v = 0.7 * ((Drag.lastX - c) / dt) + 0.3 * Drag.v;
  Drag.lastX = c; Drag.lastT = e.timeStamp;
});
addEventListener("pointerup", e => {
  if (Arrange.up(e)) return;
  if (!Drag.active) return;
  Drag.active = false;
  if (Drag.moved) {
    row.classList.remove("dragging");
    Drag.suppressClick = true;
    setTimeout(() => (Drag.suppressClick = false), 50);
    if (e.timeStamp - Drag.lastT < 80) glide(clamp(Drag.v, -4, 4));
  }
});
addEventListener("pointercancel", e => { Arrange.cancel(e); Drag.active = false; row.classList.remove("dragging"); });

row.addEventListener("wheel", e => {
  if (S.vertical || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;   // a vertical stack scrolls natively
  e.preventDefault();
  stopScrollAnim(); cancelAnimationFrame(glideRaf);
  row.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 32 : 1);
}, { passive: false });

row.addEventListener("scroll", () => {
  if (Ghost.el) { Ghost.hide(); Lift.at = null; }   // the strip moves on; the copy doesn't follow it
  if (!idxRaf) idxRaf = requestAnimationFrame(markIndex);
}, { passive: true });
row.addEventListener("contextmenu", e => { if (S.sort === "manual") e.preventDefault(); });
row.addEventListener("keydown", e => {
  const fwd = S.vertical ? "ArrowDown" : "ArrowRight", back = S.vertical ? "ArrowUp" : "ArrowLeft";
  if (e.key === fwd || e.key === back) {
    e.preventDefault();
    // Held or repeated keys add up from where the last press was heading, and stay quick.
    const base = scrollTarget ?? ax.pos();
    const to = clamp(base + (e.key === fwd ? 1 : -1) * ax.view() * 0.4, 0, ax.total() - ax.view());
    scrollRowTo(to, true, { dur: 220 });
  }
});

/* Phones: the A-Z rail on the right. Touch it and slide: the stack jumps letter by letter under
   your thumb, with a tick for each letter and a large one showing where you are. In an order
   without letters the rail is a handle: drag it and the bubble shows the artist's initial, the
   month the album arrived, or its colour. */
const Scrub = { on: false, key: null, grab: 0 };
const rail = $("#index"), bubble = $("#scrubBubble");
function showBubble(y, { text = "", wide = false, swatch = null }) {
  bubble.textContent = text;
  bubble.classList.toggle("wide", wide);
  bubble.classList.toggle("swatch", !!swatch);
  if (swatch) bubble.style.setProperty("--sw", swatch);
  bubble.style.top = (y - $("#room").getBoundingClientRect().top) + "px";
  bubble.classList.add("on");
}
function bubbleFor(a) {
  if (S.sort === "color") return { swatch: a.color };
  if (S.sort === "added" && a.added_at) return { text: new Date(a.added_at * 1000).toLocaleDateString(undefined, { month: "short", year: "numeric" }), wide: true };
  const c = artistKey(a.artist).normalize("NFKD")[0]?.toUpperCase() || "#";
  return { text: /[A-Z]/.test(c) ? c : "#" };
}
function scrubAt(e) {
  const b = [...rail.children].find(x => { const r = x.getBoundingClientRect(); return e.clientY >= r.top && e.clientY < r.bottom; });
  if (!b || b.dataset.key === Scrub.key) return;
  Scrub.key = b.dataset.key;
  jumpTo(b.dataset.id, false);
  markIndex();
  haptic(4);
  const r = b.getBoundingClientRect();
  showBubble(r.top + r.height / 2, { text: b.textContent });
}
function scrubThumb(e) {
  const r = rail.getBoundingClientRect(), h = S.thumb.offsetHeight;
  const f = clamp((e.clientY - r.top - Scrub.grab) / Math.max(1, r.height - h), 0, 1);
  ax.set(f * (ax.total() - ax.view()));
  const { y } = placeThumb();
  const a = S.byId.get(spineAtMiddle()?.dataset.id);
  if (!a) return;
  const b = bubbleFor(a), key = b.swatch || b.text;
  if (key !== Scrub.key) { if (Scrub.key !== null) haptic(3); Scrub.key = key; }
  showBubble(r.top + y + h / 2, b);
}
function endScrub() { Scrub.on = false; Scrub.key = null; rail.classList.remove("scrubbing"); bubble.classList.remove("on"); }
rail.addEventListener("pointerdown", e => {
  if (!S.vertical || (!S.thumb && !e.target.closest("button"))) return;
  e.preventDefault();
  stopScrollAnim();
  Scrub.on = true;
  try { rail.setPointerCapture(e.pointerId); } catch {}
  rail.classList.add("scrubbing");
  if (S.thumb) {   // hold the handle where you took it; a touch elsewhere brings it under your finger
    const t = S.thumb.getBoundingClientRect();
    Scrub.grab = e.clientY >= t.top && e.clientY <= t.bottom ? e.clientY - t.top : t.height / 2;
    scrubThumb(e);
  } else scrubAt(e);
});
rail.addEventListener("pointermove", e => { if (Scrub.on) (S.thumb ? scrubThumb : scrubAt)(e); });
rail.addEventListener("pointerup", endScrub);
rail.addEventListener("pointercancel", endScrub);
rail.addEventListener("click", e => { if (S.vertical && e.detail > 0) e.stopPropagation(); }, true);   // the press already jumped (keyboard clicks still work)

/* manual order: hold a spine, then drag it along the row */
const Arrange = {
  timer: 0, el: null, picked: false, sx: 0, sy: 0, x: 0, edgeRaf: 0,
  down(e) {
    clearTimeout(this.timer);
    if (S.sort !== "manual") return;
    const el = e.target.closest(".spine");
    if (!el) return;
    this.el = el; this.sx = e.clientX; this.sy = e.clientY; this.x = ax.client(e);
    this.timer = setTimeout(() => this.pick(e.pointerId), e.pointerType === "mouse" ? 260 : 380);
  },
  pick(pointerId) {
    this.timer = 0;
    this.picked = true;
    Lift.clear();
    Drag.active = false; row.classList.remove("dragging");
    this.el.classList.add("picked");
    document.body.classList.add("arranging");
    try { row.setPointerCapture(pointerId); } catch {}
    haptic(12);
    this.edge();
  },
  move(e) {
    if (this.timer && Math.hypot(e.clientX - this.sx, e.clientY - this.sy) > 6) { clearTimeout(this.timer); this.timer = 0; }
    if (!this.picked) return false;
    this.x = ax.client(e);
    this.place();
    return true;
  },
  place() {
    const all = [...row.children], kids = all.filter(k => k !== this.el);
    let before = null;
    for (const k of kids) { const r = k.getBoundingClientRect(); if (this.x < ax.rStart(r) + ax.rSize(r) / 2) { before = k; break; } }
    if (before ? this.el.nextElementSibling === before : row.lastElementChild === this.el) return;
    // Only the spines between the old and new slot move: slide them aside rather than jump.
    const i = all.indexOf(this.el), j = before ? all.indexOf(before) : all.length;
    const moved = i < j ? all.slice(i, j) : all.slice(j, i + 1);
    flip(moved, () => row.insertBefore(this.el, before), 180);
  },
  edge() { // scroll while the picked spine is held near either end
    if (!this.picked) return;
    const r = row.getBoundingClientRect(), zone = Math.min(80, ax.rSize(r) * 0.12);
    const v = this.x < ax.rStart(r) + zone ? -1 : this.x > ax.rEnd(r) - zone ? 1 : 0;
    if (v) { ax.set(ax.pos() + v * 9); this.place(); }
    this.edgeRaf = requestAnimationFrame(() => this.edge());
  },
  up() {
    clearTimeout(this.timer); this.timer = 0;
    if (!this.picked) return false;
    this.drop();
    Drag.suppressClick = true;
    setTimeout(() => (Drag.suppressClick = false), 50);
    return true;
  },
  cancel() { clearTimeout(this.timer); this.timer = 0; if (this.picked) this.drop(); },
  drop() {
    this.picked = false;
    cancelAnimationFrame(this.edgeRaf);
    this.el.classList.remove("picked");
    document.body.classList.remove("arranging");
    saveOrder();
  },
};
row.addEventListener("touchmove", e => { if (Arrange.picked) e.preventDefault(); }, { passive: false });

async function saveOrder() {
  const shown = [...row.children].map(el => el.dataset.id);
  const shownSet = new Set(shown);
  const full = S.albums.slice().sort(SORTS.manual).map(a => a.id);
  let k = 0;
  const ids = full.map(id => (shownSet.has(id) ? shown[k++] : id));
  ids.forEach((id, i) => { const a = S.byId.get(id); if (a) a.pos = i; });
  S.list = shown.map(id => S.byId.get(id));
  S.orderIds = ids;
  renderIndex();
  try { await api("/api/order", { method: "PUT", body: { ids } }); }
  catch (err) { toast("Couldn't save the order: " + err.message); }
}

/* ======================================================== album details */

/* The cover image flying between the shelf (or the mini player) and the album sheet. */
let flight = null;
function cancelFlight() {
  if (!flight) return;
  flight.anim.cancel(); flight.img.remove();
  if (flight.hide) flight.hide.style.visibility = "";
  flight = null;
}
function fly(src, from, to, { dur, easing, hide }) {
  cancelFlight();
  const img = new Image();
  img.className = "flyer"; img.alt = ""; img.src = src;
  Object.assign(img.style, { left: to.left + "px", top: to.top + "px", width: to.width + "px", height: to.height + "px" });
  document.body.appendChild(img);
  const scale = from.width / to.width;
  const anim = img.animate([
    { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${scale})` },
    { transform: "none" },
  ], { duration: dur, easing, fill: "forwards" });
  if (hide) hide.style.visibility = "hidden";   // the source lifts off rather than being copied
  const f = flight = { img, anim, hide };
  return anim.finished.then(() => true, () => false).then(ok => {
    if (flight === f) { img.remove(); if (hide) hide.style.visibility = ""; flight = null; }
    return ok;
  });
}
/* A cover worth flying from or to: square, fully on screen, and not clipped by the display. */
function flyRect(el) {
  if (!el?.isConnected || reduceMotion.matches) return null;
  const spine = el.closest(".spine");
  if (spine && !spine.classList.contains("open")) return null;
  const r = el.getBoundingClientRect();
  const box = el.closest("#screen")?.getBoundingClientRect() ?? { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  const inside = r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
  return r.width > 8 && Math.abs(r.width - r.height) < 2 && inside ? r : null;
}

let sheetFrom = null;   // the cover the album sheet opened from
async function openSheet(id, fromEl) {
  let a;
  try { a = await detail(id); } catch (err) { return toast(err.message); }
  S.sheet = a;
  $("#aCover").src = a.art || "";
  $("#aCover").style.background = a.color;
  $("#aTitle").textContent = a.title;
  $("#aArtist").textContent = a.kind === "playlist" ? (a.tracks ? `${a.tracks} songs` : "") : a.artist + (a.year ? ` · ${a.year}` : "");
  $("#aSource").textContent = a.source === "youtube" ? ytSource(a) : a.kind === "playlist" ? "Spotify playlist" :
    { spotify: "Spotify", demo: "Demo shelf · 30-second previews", device: "On this computer" }[a.source] ||
    "Music folder" + (a.art_status === "missing" ? " · no cover found" : "");
  $("#aOpenYt").hidden = !a.open_url;
  $("#aHide").textContent = a.hidden ? "Show on shelf" : "Hide from shelf";
  $("#aFixArt").hidden = a.source !== "local";
  $("#aMenu").hidden = true; $("#artForm").hidden = true;
  renderSheetState();
  const sheet = $("#albumSheet");
  const from = a.art ? flyRect(fromEl) : null;
  sheetFrom = fromEl || null;
  cancelFlight();
  sheet.classList.toggle("flying", !!from);
  reveal(sheet, true);
  if (!from) return;
  const landed = await fly(a.art, from, $("#aCover").getBoundingClientRect(),
    { dur: cssMs("--open-dur") * 0.9, easing: cssVal("--ease-open"), hide: fromEl });
  if (landed && sheet.classList.contains("in")) sheet.classList.remove("flying");
}

/* Close the album sheet, flying the cover back to where it came from if that is still on screen. */
function closeAlbum() {
  const sheet = $("#albumSheet");
  if (sheet.hidden || !sheet.classList.contains("in")) return;
  const a = S.sheet;
  const back = sheetFrom?.isConnected ? sheetFrom : S.els.get(a?.id)?.querySelector(".cover");
  const to = a?.art ? flyRect(back) : null;
  if (to) {
    const start = (flight ? flight.img : $("#aCover")).getBoundingClientRect();   // mid-flight: turn around
    sheet.classList.add("flying");
    fly(a.art, start, to, { dur: 300, easing: cssVal("--ease-out"), hide: back });
  } else {
    cancelFlight();
    sheet.classList.remove("flying");
  }
  reveal(sheet, false);
}

function renderSheetState() {
  const a = S.sheet;
  if (!a) return;
  const mine = Player.albumId() === a.id;
  const playing = mine && Player.playing();
  $("#aPlay").innerHTML = icon(playing ? "pause" : "play") + `<span>${playing ? "Pause" : mine ? "Resume" : "Play"}</span>`;
  $("#aPutBack").hidden = S.openId !== a.id;
  const multiDisc = new Set(a.track_list.map(t => t.disc_no || 1)).size > 1;
  if (a.kind === "playlist" && a.tracks_shared === false) {
    $("#aTracks").innerHTML = `<li class="note">Spotify shares the tracks of a playlist only with its owner and collaborators. Press Play to hear it.</li>`;
    return;
  }
  $("#aTracks").innerHTML = a.track_list.map((t, i) =>
    `<li data-i="${i}" class="${Player.isTrack(t.id) ? "now" : ""}${t.embeddable === false ? " off" : ""}"><span class="n">${multiDisc ? (t.disc_no || 1) + "." : ""}${t.track_no || i + 1}</span>` +
    `<span class="tt">${esc(t.title)}${t.artist && t.artist !== a.artist ? ` <span style="color:var(--muted)">· ${esc(t.artist)}</span>` : ""}` +
    `${t.embeddable === false ? ' <span class="only">plays on YouTube</span>' : ""}</span>` +
    `<span class="d">${fmt(t.duration)}</span></li>`).join("");
}

/* YouTube: what it is, and where it plays in YouTube Music (the app, on a phone that has it) */
function ytSource(a) {
  return a.id.startsWith("yl_") ? "Liked music · YouTube" : a.id.startsWith("yv_") ? "YouTube" :
    a.kind === "playlist" ? "YouTube playlist" : "YouTube Music album";
}
function ytTrackUrl(a, t) {
  const list = (a.open_url || "").match(/[?&]list=([\w-]+)/)?.[1];
  return `https://music.youtube.com/watch?v=${encodeURIComponent(t.uri)}${list ? `&list=${list}` : ""}`;
}
$("#aOpenYt").onclick = () => { if (S.sheet?.open_url) window.open(S.sheet.open_url, "_blank", "noopener"); };

$("#aTracks").addEventListener("click", e => {
  const li = e.target.closest("li[data-i]"); if (!li) return;
  const t = S.sheet.track_list[+li.dataset.i];
  if (S.sheet.source === "youtube" && t?.embeddable === false) { window.open(ytTrackUrl(S.sheet, t), "_blank", "noopener"); return; }
  setOpen(S.sheet.id);
  Player.playAlbum(S.sheet, +li.dataset.i).then(renderSheetState);
});
$("#aPlay").onclick = () => {
  if (Player.albumId() === S.sheet.id) { Player.toggle(); setTimeout(renderSheetState, 50); return; }
  setOpen(S.sheet.id);
  Player.playAlbum(S.sheet).then(renderSheetState);
};
$("#aShuffle").onclick = () => { setOpen(S.sheet.id); Player.playAlbum(S.sheet, null, true).then(renderSheetState); };
/* Put an open album back on the shelf: the record goes back in its sleeve, so if it's the album
   playing, the music stops too. */
function putBack(id) {
  if (Player.albumId() === id) Player.stop();
  if (S.openId === id) setOpen(null);
}
$("#aPutBack").onclick = () => {
  putBack(S.sheet.id);   // first, so the cover doesn't fly back onto a closing spine
  closeSheets();
};
$("#aMore").onclick = () => ($("#aMenu").hidden = !$("#aMenu").hidden);
$("#aHide").onclick = async () => {
  const a = S.sheet;
  await api(`/api/albums/${encodeURIComponent(a.id)}`, { method: "PATCH", body: { hidden: !a.hidden } });
  S.details.delete(a.id);
  if (S.openId === a.id && !a.hidden) setOpen(null);
  closeSheets();
  if (a.source === "device") {   // the server keeps only the fact that it's hidden
    const h = new Set(S.me?.device_hidden || []);
    if (a.hidden) h.delete(a.id); else h.add(a.id);
    if (S.me) S.me.device_hidden = [...h];
    applyAlbums(S.serverAlbums || [], false);
  } else loadAlbums();
};
$("#aFixArt").onclick = () => {
  const f = $("#artForm"); f.hidden = false; $("#aMenu").hidden = true;
  f.artist.value = S.sheet.artist; f.album.value = S.sheet.title; f.song.value = S.sheet.track_list[0]?.title || "";
  $("#artMsg").textContent = "";
};
async function artUpdated(a) {
  S.details.set(a.id, { ...S.sheet, ...a });
  S.sheet = S.details.get(a.id);
  $("#aCover").src = a.art;
  const was = S.openId; S.openId = null;
  await loadAlbums();
  if (was) setOpen(was, false);
}
$("#artForm").onsubmit = async e => {
  e.preventDefault();
  const f = e.target; $("#artMsg").textContent = "Searching…";
  try {
    const a = await api(`/api/albums/${encodeURIComponent(S.sheet.id)}/art/search`, { method: "POST", body: { artist: f.artist.value, album: f.album.value, song: f.song.value } });
    $("#artMsg").textContent = "Found it."; artUpdated(a);
  } catch (err) { $("#artMsg").textContent = err.message; }
};
$("#artFile").onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  const fd = new FormData(); fd.append("file", file);
  try {
    const a = await api(`/api/albums/${encodeURIComponent(S.sheet.id)}/art`, { method: "POST", body: fd });
    $("#artMsg").textContent = "Updated."; artUpdated(a);
  } catch (err) { $("#artMsg").textContent = err.message; }
};

/* ======================================================== YouTube
   YouTube and YouTube Music play in YouTube's own player (its IFrame Player API). YouTube's rules
   say that player must be on screen whenever it plays, at least 200×200 pixels, with nothing over
   it. So it has a window of its own: in the full-screen player it sits on the stage, where the
   record goes, and rises and falls with it; with that put away it floats above the bar. Closing the
   window pauses the music. The window never moves within the page (an iframe that does reloads):
   it's only placed over things. */

const YT_HOST = "https://www.youtube.com", YT_KIDS = "https://www.youtube-nocookie.com";
const Yt = {
  win: $("#ytWin"), player: null, host: null, vid: null, state: -1, shown: false, raf: 0, n: 0, tickT: 0,

  api() {   // YouTube's script, loaded the first time something plays
    if (window.YT?.Player) return Promise.resolve();
    return this.apiP ||= new Promise((resolve, reject) => {
      const before = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { before?.(); resolve(); };
      const s = document.createElement("script");
      s.src = YT_HOST + "/iframe_api";
      s.onerror = () => { this.apiP = null; s.remove(); reject(new Error("YouTube's player didn't load. Check the connection, then try again.")); };
      document.head.appendChild(s);
    });
  },
  /* Videos made for kids play from youtube-nocookie.com, with tracking off as YouTube asks; the rest
     from youtube.com, so they play as whoever is signed in to YouTube in this browser. */
  hostFor(t) { return t.kids ? YT_KIDS : YT_HOST; },
  async make(t, n) {
    await this.api();
    if (n !== this.n) return null;   // something else was picked meanwhile
    this.destroy();
    this.host = this.hostFor(t); this.vid = t.uri;
    const f = document.createElement("iframe");
    f.title = "YouTube video player";
    f.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
    f.referrerPolicy = "strict-origin-when-cross-origin";   // YouTube's player has to know which site it's on
    const q = new URLSearchParams({ enablejsapi: 1, playsinline: 1, rel: 0, controls: 0, autoplay: 1, origin: location.origin, widget_referrer: location.origin });
    f.src = `${this.host}/embed/${encodeURIComponent(t.uri)}?${q}`;
    $("#ytFrame").replaceChildren(f);
    const p = await new Promise((resolve, reject) => {
      const player = new YT.Player(f, { events: {
        onReady: () => resolve(player),
        onStateChange: e => { if (this.player === player) this.changed(e.data); },
        onError: e => { if (this.player === player) this.failed(e.data); },
      } });
      this.player = player;
      setTimeout(() => reject(new Error("YouTube's player didn't start. Try again.")), 20000);
    });
    return n === this.n ? p : null;
  },
  destroy() {
    try { this.player?.destroy(); } catch {}
    this.player = null; this.host = null; this.vid = null; this.state = -1;
    $("#ytFrame").replaceChildren();
  },
  async play(t) {
    const n = ++this.n;
    this.show();   // on screen before it starts: YouTube's rule
    $("#ytName").textContent = t.title;
    if (this.player && this.host === this.hostFor(t)) { this.vid = t.uri; this.player.loadVideoById(t.uri); }
    else await this.make(t, n);
    this.ticking();
  },
  pause() { try { this.player?.pauseVideo(); } catch {} },
  resume() {
    this.show();
    try { this.player?.playVideo(); } catch {}
  },
  /* what YouTube's player says it's doing (its events don't always arrive, e.g. in a hidden tab) */
  apiState() { try { const s = this.player?.getPlayerState?.(); return typeof s === "number" ? s : null; } catch { return null; } },
  playing() { const s = this.apiState() ?? this.state; return s === 1 || s === 3; },
  time() { try { return this.player?.getCurrentTime?.() || 0; } catch { return 0; } },
  duration() { try { return this.player?.getDuration?.() || 0; } catch { return 0; } },
  seek(s) { try { this.player?.seekTo(s, true); } catch {} },

  changed(s) {   // -1 not started, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
    if (s === this.state) return;   // heard twice: from the event and from ticking()
    this.state = s;
    if (Player.mode !== "youtube") return;
    if (s === 0) return Player.ended();
    Player.ui({ playing: this.playing(), ...(s === 1 ? { dur: this.duration() || Player.cur.dur } : {}) });
    updatePill(); renderSheetState();
  },
  failed(code) {   // 2 bad id, 5 can't play in this browser, 100 gone or private, 101/150 owner doesn't allow it here
    if (Player.mode !== "youtube") return;
    toast(code === 101 || code === 150 ? "That one plays only on YouTube, skipping" : code === 100 ? "That one isn't on YouTube any more, skipping" : "YouTube couldn't play that one, skipping");
    setTimeout(() => Player.next(), 900);
  },
  /* The bar and the full-screen player follow the video's clock. */
  ticking() {
    clearInterval(this.tickT);
    this.tickT = setInterval(() => {
      if (Player.mode !== "youtube") return clearInterval(this.tickT);
      const s = this.apiState();
      if (s !== null && s !== this.state) this.changed(s);   // an event that went missing
      if (this.playing() && !document.hidden) Player.ui({ pos: this.time(), dur: this.duration() || Player.cur.dur });
    }, 250);
  },

  /* ---- where the window is */
  show() {
    if (!this.shown) { this.shown = true; this.win.hidden = false; np.classList.add("yt"); }   // the stage makes room for it
    this.place();
  },
  hide() {
    this.pause();
    this.shown = false;
    cancelAnimationFrame(this.raf);
    this.win.hidden = true; this.win.classList.remove("docked"); this.win.style.cssText = "";
    document.body.classList.remove("yt-mini");
    np.classList.remove("yt");   // the cover is back on the stage
  },
  /* On the stage while the full-screen player is up with nothing over it; else floating. */
  place() {
    if (!this.shown) return;
    const dock = NP.isOpen && !$$(".sheet").some(s => s.classList.contains("in"));
    if (dock && !this.win.classList.contains("docked")) this.dock();
    else if (!dock && (this.win.classList.contains("docked") || !document.body.classList.contains("yt-mini"))) this.float();
  },
  rect() { const r = this.win.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; },
  set(r) { Object.assign(this.win.style, { left: r.x + "px", top: r.y + "px", width: r.w + "px", height: r.h + "px", right: "auto", bottom: "auto" }); },
  /* Move with whatever it's over, easing in from where it was. Without `done`, it keeps following
     (the full-screen player rising, being dragged down, scrolled, resized). */
  run(target, dur, ease, done) {
    cancelAnimationFrame(this.raf);
    const from = this.rect(), t0 = performance.now();
    const step = now => {
      const k = dur > 0 ? Math.min(1, (now - t0) / dur) : 1, e = ease(k), to = target();
      this.set(k < 1 ? { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, w: from.w + (to.w - from.w) * e, h: from.h + (to.h - from.h) * e } : to);
      if (k < 1 || !done) this.raf = requestAnimationFrame(step); else done();
    };
    step(t0);   // placed at once, not a frame later
  },
  dock() {
    this.win.classList.add("docked"); document.body.classList.remove("yt-mini");
    this.run(() => { const r = $("#npStage").getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; },
      reduceMotion.matches ? 0 : 460, cssEase("--ease-open"));
  },
  /* just above the bar, wherever the bar is (it wraps onto two lines on phones) */
  clearBar() {
    const bar = $("#player");
    document.documentElement.style.setProperty("--yt-bottom", `${bar.hidden ? 16 : Math.max(16, innerHeight - bar.getBoundingClientRect().top + 12)}px`);
  },
  float() {
    this.clearBar();
    const keep = this.win.style.cssText, docked = this.win.classList.contains("docked");
    this.win.style.cssText = ""; this.win.classList.remove("docked");
    const to = this.rect();   // where CSS floats it
    if (!docked) { document.body.classList.add("yt-mini"); return; }
    this.win.style.cssText = keep;
    document.body.classList.add("yt-mini");
    this.run(() => to, reduceMotion.matches ? 0 : 280, cssEase("--ease-out"), () => { this.win.style.cssText = ""; });
  },
};
$("#ytClose").onclick = () => { Yt.hide(); Player.ui({ playing: false }); updatePill(); renderSheetState(); };
$("#ytOpen").onclick = () => NP.open();
$("#ytWin .yt-bar").addEventListener("click", e => { if (!e.target.closest("button")) NP.open(); });
// A sheet opening over the full-screen player sends the video to its corner, so nothing covers it.
{
  const watch = new MutationObserver(() => Yt.place());
  $$(".sheet").forEach(s => watch.observe(s, { attributes: true, attributeFilter: ["class"] }));
}
addEventListener("resize", () => { if (Yt.shown && !Yt.win.classList.contains("docked")) Yt.float(); });
new ResizeObserver(() => Yt.clearBar()).observe($("#player"));

/* ======================================================== player */

const audio = $("#audio");
const shuffled = list => { const q = list.slice(); for (let i = q.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [q[i], q[j]] = [q[j], q[i]]; } return q; };

const Player = {
  mode: null,          // 'browser' (local files, demo previews) | 'youtube' (YouTube's player) | 'spotify'
  album: null,
  order: [],           // the album's tracks, in album order
  queue: [], index: 0, // the same tracks in the order they play (shuffled or not)
  shuffle: store.get("shuffle", false),
  repeat: store.get("repeat", "off"),   // off | all | one, for playback on this screen
  sp: null,            // last Spotify state
  spAt: 0,             // when it arrived, so the position can move on between polls
  pollT: null, tickT: null,
  cur: {},             // what is showing: title, artist, art, playing, device, pos, dur

  queued() { return this.mode === "browser" || this.mode === "youtube"; },   // this screen plays its own queue
  albumId() { return this.queued() ? this.album?.id : this.sp?.album_id; },
  playing() { return this.mode === "browser" ? !audio.paused : this.mode === "youtube" ? Yt.playing() : !!this.sp?.is_playing; },
  isTrack(id) { return this.queued() && this.queue[this.index]?.id === id; },
  shuffleOn() { return this.mode === "spotify" ? !!this.sp?.shuffle : this.shuffle; },
  repeatMode() { return this.mode === "spotify" ? ({ context: "all", track: "one" }[this.sp?.repeat] || "off") : this.repeat; },
  canSeek() { return this.mode === "browser" ? audio.duration > 0 : !!this.mode && this.cur.dur > 0; },
  position() { return this.mode === "youtube" ? Yt.time() : audio.currentTime; },

  /* `index` is the track to start on. Leave it out to play the album from the top, or from a
     random track when shuffle is on. */
  async playAlbum(album, index = null, shuffle = false) {
    // a Spotify playlist whose tracks Spotify won't list still plays
    if (!album.track_list?.length && album.source !== "spotify") { toast("This album has no playable tracks"); return; }
    if (album.source === "spotify") return this.playSpotify(album, index ?? 0, shuffle);
    const yt = album.source === "youtube";
    // YouTube: the videos whose owners let them play outside YouTube
    const playable = yt ? album.track_list.filter(t => t.embeddable !== false) : album.track_list;
    if (!playable.length) { toast("These play only on YouTube. Open them in YouTube Music.", 5000); return; }
    if (this.mode === "spotify" && this.sp?.is_playing) api("/api/spotify/control", { method: "POST", body: { action: "pause" } }).catch(() => {});
    this.stopPolling();
    if (yt) audio.pause(); else if (this.mode === "youtube") Yt.hide();
    if (shuffle && !this.shuffle) { this.shuffle = true; store.set("shuffle", true); }
    const want = index !== null ? album.track_list[index] : null;
    this.mode = yt ? "youtube" : "browser"; this.album = album;
    this.order = playable.slice();
    const at = want && this.order.includes(want) ? this.order.indexOf(want) : null;
    if (this.shuffle) {
      const first = (at !== null && this.order[at]) || this.order[Math.floor(Math.random() * this.order.length)];
      this.queue = [first, ...shuffled(this.order.filter(t => t !== first))];
      this.index = 0;
    } else {
      this.queue = this.order.slice();
      this.index = clamp(at ?? 0, 0, this.queue.length - 1);
    }
    this.load(true);
  },

  load(autoplay) {
    const t = this.queue[this.index]; if (!t) return;
    if (this.mode === "youtube") {
      this.ui({ title: t.title, artist: t.artist || this.album.artist, art: this.album.art, playing: true, pos: 0, dur: t.duration });
      Yt.play(t).catch(err => toast(err.message, 5000));   // after the bar is up, so it floats clear of it
      Speakers.paint();
      setGlow(); updatePill(); renderSheetState(); NP.modes(); NP.queue();
      return;
    }
    audio.loop = this.repeat === "one";
    // Ask to read what plays, so a visualizer can measure it: this site's own files always can be,
    // and the demo's previews say so (if a server ever says no, it plays again without; see "error").
    Tap.clean = true; Tap.retried = false;
    if (audio.crossOrigin !== "anonymous") audio.crossOrigin = "anonymous";
    const start = () => { if (autoplay) audio.play().catch(err => { if (err.name !== "AbortError") toast("Tap play to start (" + err.message + ")"); }); };
    if (this.album.source === "device") {   // read from this computer's disk as it plays
      Device.url(t).then(url => {
        if (this.queue[this.index] !== t) return URL.revokeObjectURL(url);
        if (this._fileUrl) URL.revokeObjectURL(this._fileUrl);
        this._fileUrl = url; audio.src = url; start();
      }).catch(err => toast(err.message));
    } else {
      audio.src = this.album.source === "demo" ? t.uri : `/api/local/stream/${encodeURIComponent(t.id)}`;
      start();
    }
    this.ui({ title: t.title, artist: t.artist || this.album.artist, art: this.album.art, playing: true, pos: 0, dur: t.duration });
    Speakers.paint();
    if ("mediaSession" in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist || this.album.artist, album: this.album.title,
        artwork: this.album.art ? [{ src: new URL(this.album.art, location.href).href, sizes: "800x800", type: "image/jpeg" }] : [] });
    }
    setGlow(); updatePill(); renderSheetState(); NP.modes(); NP.queue();
  },

  /* Spotify plays on this screen unless a speaker was picked (see Speakers). */
  async playSpotify(album, index, shuffle) {
    Sdk.wake();   // in the tap itself, so the browser lets this page make sound
    if (this.mode === "browser") audio.pause();
    if (this.mode === "youtube") Yt.hide();
    this.mode = "spotify"; this.album = album;
    let offset = index;
    if (shuffle) offset = Math.floor(Math.random() * Math.max(1, album.track_list.length || album.tracks || 1));
    const play = device_id => api("/api/spotify/play", { method: "POST", body: { uri: album.uri, offset, device_id } }).then(() => device_id);
    try {
      let device_id;
      try { device_id = await play(await Speakers.target()); }
      catch (err) {   // the speaker picked earlier has gone: play where it would have otherwise
        if (!Speakers.chosen) throw err;
        Speakers.chosen = null;
        device_id = await play(await Speakers.target());
      }
      const d = Speakers.devices.find(x => x.id === device_id);
      this.sp = { ...(this.sp || {}), album_id: album.id, is_playing: true, progress_ms: 0,
        device_id, device: device_id === Sdk.deviceId ? "Album Viewer" : d?.name, device_type: d?.type };
      this.spAt = performance.now();
      const t = album.track_list[offset];
      this.ui({ title: t?.title || album.title, artist: album.artist, art: album.art, playing: true, pos: 0, dur: t?.duration || 0 });
      Speakers.paint();
      this.startPolling();
      setGlow(); updatePill(); NP.modes(); NP.queue();
    } catch (err) {
      if (/device|speaker/i.test(err.message)) Speakers.open({ retry: [album, index] });
      toast(err.message, 5000);
    }
  },

  toggle() {
    if (this.mode === "browser") { audio.paused ? audio.play() : audio.pause(); }
    else if (this.mode === "youtube") {
      const was = Yt.playing();
      if (was) Yt.pause(); else Yt.resume();   // in the tap itself, so the browser lets it make sound
      this.ui({ playing: !was }); updatePill();
    }
    else if (this.mode === "spotify") {
      const action = this.sp?.is_playing ? "pause" : "resume";
      if (this.sp) {   // hold the position where it is while paused
        this.sp.progress_ms = (this.cur.pos || 0) * 1000; this.spAt = performance.now();
        this.sp.is_playing = !this.sp.is_playing;
      }
      this.ui({ playing: this.sp?.is_playing }); updatePill();
      this.spotify(action);
    }
  },
  stop() {
    if (this.mode === "browser") { audio.pause(); }
    else if (this.mode === "youtube") { Yt.hide(); }
    else if (this.mode === "spotify" && this.sp?.is_playing) { this.sp.is_playing = false; api("/api/spotify/control", { method: "POST", body: { action: "pause" } }).catch(() => {}); }
    this.stopPolling();
    this.mode = null; this.album = null; this.sp = null;
    NP.close();
    $("#player").hidden = true;
    setGlow(); render();
  },
  next() {
    if (this.queued()) {
      if (this.index < this.queue.length - 1) this.index++;
      else if (this.repeat === "all") this.index = 0;
      else return;
      this.load(true);
    } else if (this.mode === "spotify") this.spotify("next");
  },
  /* the track came to its end: the next one, the same again, or stop at the end of the album */
  ended() {
    if (this.mode === "youtube" && this.repeat === "one") { Yt.seek(0); Yt.resume(); return; }
    if (this.index < this.queue.length - 1 || this.repeat === "all") this.next();
    else { this.ui({ playing: false }); updatePill(); renderSheetState(); }
  },
  prev() {
    if (this.queued()) {
      if (this.position() > 4 || (this.index === 0 && this.repeat !== "all")) { if (this.mode === "youtube") Yt.seek(0); else audio.currentTime = 0; }
      else { this.index = (this.index || this.queue.length) - 1; this.load(true); }
    } else if (this.mode === "spotify") this.spotify("previous");
  },
  jumpTo(i) { if (this.queued() && this.queue[i]) { this.index = i; this.load(true); } },
  /* f: how far into the track, 0 to 1 */
  seek(f) {
    if (this.mode === "browser" && audio.duration) { audio.currentTime = f * audio.duration; mediaState(); }
    else if (this.mode === "youtube" && this.cur.dur) { const pos = f * this.cur.dur; Yt.seek(pos); this.ui({ pos }); }
    else if (this.mode === "spotify" && this.cur.dur) {
      const pos = f * this.cur.dur;
      if (this.sp) { this.sp.progress_ms = pos * 1000; this.spAt = performance.now(); }
      this.ui({ pos });
      this.spotify("seek", Math.round(pos * 1000));
    }
  },
  toggleShuffle() {
    if (this.mode === "spotify") {
      const on = !this.sp?.shuffle;
      if (this.sp) this.sp.shuffle = on;
      NP.modes();
      return this.spotify("shuffle", on);
    }
    this.shuffle = !this.shuffle; store.set("shuffle", this.shuffle);
    if (this.queued()) {   // the track playing carries on; what comes after it changes
      const cur = this.queue[this.index];
      this.queue = this.shuffle ? [cur, ...shuffled(this.order.filter(t => t !== cur))] : this.order.slice();
      this.index = Math.max(0, this.queue.indexOf(cur));
    }
    NP.modes(); NP.queue();
  },
  cycleRepeat() {   // off, then the whole album, then this track
    const next = { off: "all", all: "one", one: "off" }[this.repeatMode()];
    if (this.mode === "spotify") {
      const v = { off: "off", all: "context", one: "track" }[next];
      if (this.sp) this.sp.repeat = v;
      NP.modes();
      return this.spotify("repeat", v);
    }
    this.repeat = next; store.set("repeat", next);
    audio.loop = this.mode === "browser" && next === "one";
    NP.modes(); NP.queue();
  },
  spotify(action, value) {
    return api("/api/spotify/control", { method: "POST", body: { action, value } }).catch(e => toast(e.message)).finally(() => this.pollSoon());
  },

  ui(o) {
    for (const k in o) if (o[k] !== undefined) this.cur[k] = o[k];
    const { title, artist, art, playing, pos, dur } = o;
    if ($("#player").hidden) { $("#player").hidden = false; requestAnimationFrame(render); }
    if (title !== undefined) $("#pTitle").textContent = title;
    if (artist !== undefined) $("#pArtist").textContent = artist;
    if (art !== undefined) $("#pCover").src = art || "";
    if (playing !== undefined) {
      $("#pToggle").innerHTML = icon(playing ? "pause" : "play");
      $("#pBar").classList.toggle("on", !!playing);   // the line wiggles while it plays
    }
    if (dur !== undefined) $("#pDur").textContent = fmt(dur || 0);
    if (pos !== undefined) {
      $("#pPos").textContent = fmt(pos);
      const d = dur ?? this._dur ?? 0, f = d ? Math.min(1, pos / d) : 0, bar = $("#pBar");
      bar.classList.toggle("jump", f < (this._f ?? 0) || f - (this._f ?? 0) > 0.06);   // glide forward, snap otherwise
      bar.style.setProperty("--f", f.toFixed(4));
      this._f = f;
    }
    if (dur !== undefined) this._dur = dur;
    NP.sync(o);
  },

  startPolling() {
    this.stopPolling(); this.poll();
    this.pollT = setInterval(() => this.poll(), 3000);
    this.tickT = setInterval(() => this.tick(), 250);
  },
  stopPolling() { clearInterval(this.pollT); clearInterval(this.tickT); this.pollT = this.tickT = null; },
  pollSoon() { setTimeout(() => this.poll(), 600); },
  // Between polls, Spotify's position moves on by the clock, so the bar doesn't stop and start.
  tick() {
    const s = this.sp;
    if (this.mode !== "spotify" || !s?.is_playing || !this.cur.dur || document.hidden) return;
    this.ui({ pos: Math.min(this.cur.dur, (s.progress_ms || 0) / 1000 + (performance.now() - this.spAt) / 1000) });
  },
  async poll() {
    if (this.mode !== "spotify" || document.hidden) return;
    try {
      const s = await api("/api/spotify/state");
      if (!s || !s.track) return;
      const changedAlbum = s.album_id !== this.sp?.album_id;
      this.sp = s; this.spAt = performance.now();
      this.ui({ title: s.track, artist: s.artist, art: s.image, playing: s.is_playing,
        pos: (s.progress_ms || 0) / 1000, dur: (s.duration_ms || 0) / 1000 });
      Speakers.paint();
      if (changedAlbum && S.byId.has(s.album_id)) setOpen(s.album_id);
      setGlow(); updatePill(); NP.modes();
    } catch {}
  },
};

audio.addEventListener("ended", () => {   // "repeat this track" loops the audio itself and never ends
  if (Player.mode === "browser") Player.ended();
});
/* Lock screen and notification: the playing state and a position bar you can drag there. */
function mediaState() {
  const ms = navigator.mediaSession;
  if (!ms || Player.mode !== "browser") return;
  ms.playbackState = audio.paused ? "paused" : "playing";
  if (ms.setPositionState && isFinite(audio.duration) && audio.duration > 0) {
    try { ms.setPositionState({ duration: audio.duration, playbackRate: audio.playbackRate || 1, position: Math.min(audio.currentTime, audio.duration) }); } catch {}
  }
}
audio.addEventListener("play", () => { if (Player.mode === "browser") { Player.ui({ playing: true }); updatePill(); mediaState(); } });
audio.addEventListener("pause", () => { if (Player.mode === "browser") { Player.ui({ playing: false }); updatePill(); mediaState(); } });
audio.addEventListener("loadedmetadata", mediaState);
audio.addEventListener("seeked", mediaState);
audio.addEventListener("timeupdate", () => Player.mode === "browser" && audio.duration && Player.ui({ pos: audio.currentTime, dur: audio.duration }));
audio.addEventListener("error", () => {
  if (Player.mode !== "browser" || !audio.src) return;
  // A server that won't let the music be read refuses before any of it plays: play it anyway, without
  // asking to read it (the visualizer just can't hear it). A failure later on is the network or the
  // file, and skips as it always did.
  if (audio.crossOrigin && Tap.foreign(audio.src) && !Tap.retried && !audio.played.length && !(audio.currentTime > 0)) {
    const wanted = !audio.paused;
    Tap.retried = true; Tap.clean = false;
    audio.crossOrigin = null; audio.load(); if (wanted) audio.play().catch(() => {});
    Vis.apply();
    return;
  }
  toast("Couldn't play this track in the browser, skipping"); setTimeout(() => Player.next(), 800);
});
$(".p-progress").addEventListener("click", e => {
  if (!Player.canSeek()) return;
  const r = e.currentTarget.getBoundingClientRect();
  Player.seek(clamp((e.clientX - r.left) / r.width, 0, 1));
});
$("#pToggle").onclick = () => Player.toggle();
$("#pNext").onclick = () => Player.next();
$("#pPrev").onclick = () => Player.prev();
$("#pDevice").onclick = () => Speakers.open();
if ("mediaSession" in navigator) {
  const ms = navigator.mediaSession;
  const on = (action, fn) => { try { ms.setActionHandler(action, fn); } catch {} };   // older browsers lack some actions
  const seekBy = s => { if (Player.mode === "browser" && audio.duration) { audio.currentTime = clamp(audio.currentTime + s, 0, audio.duration); mediaState(); } };
  on("play", () => Player.toggle());
  on("pause", () => Player.toggle());
  on("nexttrack", () => Player.next());
  on("previoustrack", () => Player.prev());
  on("seekto", d => { if (Player.mode === "browser" && audio.duration) { audio.currentTime = clamp(d.seekTime, 0, audio.duration); mediaState(); } });
  on("seekbackward", d => seekBy(-(d.seekOffset || 10)));
  on("seekforward", d => seekBy(d.seekOffset || 10));
}

/* ======================================================== now playing
   The full-screen player. Tap the bar (or swipe it up) to open it; the chevron, a swipe down,
   Escape or Back put it away. The cover sits in front of its record, which slides out of the
   sleeve once the screen is up and turns while the music plays. */

const np = $("#nowPlaying"), npBar = $("#npBar");
const NP = {
  isOpen: false, seeking: false, f: 0, skipPop: false, outT: 0,

  open() {
    if (!Player.mode || this.isOpen) return;
    this.isOpen = true;
    this.render();
    reveal(np, true);
    Vis.wake();   // in the tap that opened it, so the browser lets the sound be measured
    Yt.place();   // YouTube's video rides up with it, onto the stage
    for (const s of ["#topbar", "#room", "#player"]) $(s).inert = true;   // nothing behind it takes focus
    clearTimeout(this.outT);
    this.outT = setTimeout(() => { np.classList.add("out"); this.spin(); }, reduceMotion.matches ? 0 : 220);
    if (!history.state?.np) history.pushState({ np: 1 }, "");   // so Back closes it
    $("#npClose").focus({ preventScroll: true });
  },
  close(fromHistory = false) {
    if (!this.isOpen) return;
    this.isOpen = false;
    Vis.apply();   // nothing is measured (or listened to) while it's away
    clearTimeout(this.outT);
    np.classList.remove("dragging");
    np.style.transform = "";
    reveal(np, false, 300);
    Yt.place();   // and back to its corner
    for (const s of ["#topbar", "#room", "#player"]) $(s).inert = false;
    this.outT = setTimeout(() => { np.classList.remove("out"); this.spin(true); }, 300);
    if (!fromHistory && history.state?.np) { this.skipPop = true; history.back(); }
  },

  render() {
    const c = Player.cur;
    this.sync({ ...c, art: c.art || "" });
    this.modes(); this.queue(); Speakers.paint();
  },
  sync(o) {
    if (o.title !== undefined) $("#npTitle").textContent = o.title;
    if (o.artist !== undefined) $("#npArtist").textContent = o.artist;
    if (o.art !== undefined) this.cover(o.art);
    if (o.playing !== undefined) {
      const t = $("#npToggle"), label = o.playing ? "Pause" : "Play";
      t.innerHTML = icon(o.playing ? "pause" : "play"); t.title = label; t.setAttribute("aria-label", label);
      npBar.classList.toggle("on", !!o.playing);
      np.classList.toggle("playing", !!o.playing);   // the cover full size, the backdrop drifting
      this.spin();
    }
    if (o.dur !== undefined) $("#npDur").textContent = fmt(o.dur || 0);
    if (o.pos !== undefined && !this.seeking) this.setPos(o.pos, o.dur ?? Player.cur.dur);
    if (o.pos !== undefined || o.dur !== undefined) npBar.classList.toggle("fixed", !Player.canSeek());
    if (o.title !== undefined || o.playing !== undefined) Vis.apply();
  },
  cover(art) {
    const a = S.byId.get(Player.albumId()) || Player.album;
    np.style.setProperty("--np-c", a?.color || "#2a2622");
    np.style.setProperty("--np-accent", accentOf(a?.color));
    $("#npVinyl .label").style.setProperty("--lc", a?.color || "#3a3632");
    const from = a?.title || Player.sp?.album || "";
    $("#npFrom").textContent = from;
    $("#npFromLine").hidden = !from;
    $("#npTracks").style.visibility = S.byId.has(Player.albumId()) ? "" : "hidden";   // its tracks: when it's on the shelf
    for (const img of [$("#npCover"), $("#npLabel")]) {
      if (art) { if (img.getAttribute("src") !== art) img.src = art; img.style.visibility = ""; }
      else { img.removeAttribute("src"); img.style.visibility = img.id === "npLabel" ? "hidden" : ""; }
    }
    this.backdrop(art);
    Vis.cover(a?.color, art);
  },
  /* the blurred cover behind everything: the new one fades in over the last once it has loaded */
  backdrop(art) {
    art = art || "";
    if (art === this.bgArt) return;
    this.bgArt = art;
    const layers = $$(".np-art"), cur = layers.find(i => i.classList.contains("on")), next = layers.find(i => i !== cur) || layers[0];
    if (!art) { layers.forEach(i => i.classList.remove("on")); return; }
    const swap = () => { if (this.bgArt !== art) return; next.classList.add("on"); if (cur && cur !== next) cur.classList.remove("on"); };
    if (next.getAttribute("src") === art && next.complete) swap();
    else { next.onload = swap; next.src = art; }
  },
  setPos(pos, dur) {
    const f = dur ? clamp(pos / dur, 0, 1) : 0;
    npBar.classList.toggle("jump", f < this.f || f - this.f > 0.05);   // glide forward, snap otherwise
    npBar.style.setProperty("--f", f.toFixed(4));
    this.f = f;
    $("#npPos").textContent = fmt(pos);
    // for screen readers: a slider, in whole seconds
    npBar.setAttribute("aria-valuemax", Math.round(dur || 0));
    npBar.setAttribute("aria-valuenow", Math.round(pos || 0));
    npBar.setAttribute("aria-valuetext", `${fmt(pos) || "0:00"} of ${fmt(dur) || "0:00"}`);
  },
  /* The label turns, and so does the faint grain in the grooves: that's what shows above the sleeve. */
  spin(stop = false) {
    const on = !stop && this.isOpen && np.classList.contains("out") && Player.playing() && Vis.turns();
    for (const el of $$("#npVinyl .label, #npVinyl .grain")) setSpin(el, on, stop);
  },
  modes() {
    const sh = $("#npShuffle"), rp = $("#npRepeat"), on = Player.shuffleOn(), rep = Player.repeatMode();
    sh.classList.toggle("on", on); sh.setAttribute("aria-pressed", on);
    sh.title = on ? "Shuffle is on" : "Shuffle";
    rp.classList.toggle("on", rep !== "off"); rp.classList.toggle("one", rep === "one");
    rp.title = { off: "Repeat", all: "Repeating the album", one: "Repeating this track" }[rep];
    rp.setAttribute("aria-label", rp.title);
  },
  queue() {   // Up next: what plays after this track, from this screen's queue
    if (!this.isOpen) return;
    const q = Player.queue, i = Player.index;
    let items = [];
    if (Player.queued()) {
      items = q.slice(i + 1).map((t, k) => [t, i + 1 + k]);
      if (Player.repeat === "all") items = items.concat(q.slice(0, i).map((t, k) => [t, k]));
    }
    $("#npNextWrap").hidden = !items.length;
    $("#npQueue").innerHTML = items.slice(0, 60).map(([t, k]) =>
      `<li data-i="${k}"><span class="n">${t.track_no || k + 1}</span><span class="tt">${esc(t.title)}</span><span class="d">${fmt(t.duration)}</span></li>`).join("");
  },
};

/* A light, lively version of the cover's colour for what lights up in the full player (shuffle,
   repeat, another speaker): readable on its dark backdrop and in keeping with the artwork. Covers
   without a real colour (greys, near-black) get warm white. */
function accentOf(hex) {
  const n = parseInt((hex || "#2a2622").slice(1), 16);
  const r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (s < .2 || l < .07 || l > .96) return "#f4ede4";
  const h = ((mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + 360) % 360;
  return `hsl(${Math.round(h)} ${Math.round(clamp(s, .5, .85) * 100)}% 72%)`;
}

/* the seek bar: drag along it; the track moves when you let go */
const seekAt = e => { const r = npBar.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1); };
function previewSeek(f) {
  npBar.style.setProperty("--f", f.toFixed(4));
  $("#npPos").textContent = fmt(f * (Player.cur.dur || 0));
}
npBar.addEventListener("pointerdown", e => {
  if (!Player.canSeek() || e.button > 0) return;
  e.preventDefault();
  NP.seeking = true;
  try { npBar.setPointerCapture(e.pointerId); } catch {}
  npBar.classList.add("seeking");
  previewSeek(seekAt(e));
});
npBar.addEventListener("pointermove", e => { if (NP.seeking) previewSeek(seekAt(e)); });
npBar.addEventListener("pointerup", e => {
  if (!NP.seeking) return;
  NP.seeking = false; npBar.classList.remove("seeking");
  NP.f = seekAt(e);
  Player.seek(NP.f);
});
// with the keyboard: arrows move 5 seconds, Page Up/Down 30, Home and End to either end
npBar.addEventListener("keydown", e => {
  const dur = Player.cur.dur || 0;
  if (!Player.canSeek() || !dur) return;
  const step = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5, PageUp: 30, PageDown: -30 }[e.key];
  const to = e.key === "Home" ? 0 : e.key === "End" ? dur - 1 : step !== undefined ? (Player.cur.pos || 0) + step : null;
  if (to === null) return;
  e.preventDefault(); e.stopPropagation();
  Player.seek(clamp(to, 0, dur) / dur);
});
npBar.addEventListener("pointercancel", () => {
  if (!NP.seeking) return;
  NP.seeking = false; npBar.classList.remove("seeking");
  NP.setPos(Player.cur.pos || 0, Player.cur.dur);
});

/* swipe down to put it away: it follows the finger, then goes or springs back */
const Pull = { y0: null, x0: 0, dy: 0, on: false, top: true, lastY: 0, lastT: 0, v: 0 };
np.addEventListener("touchstart", e => {
  Pull.y0 = null;
  if (e.touches.length !== 1 || e.target.closest(".np-bar")) return;
  let top = true;   // only from the top of whatever scrolls; further down, the swipe scrolls instead
  for (let el = e.target; el && el !== np; el = el.parentElement) if (el.scrollTop > 0) { top = false; break; }
  const t = e.touches[0];
  Object.assign(Pull, { y0: t.clientY, x0: t.clientX, dy: 0, on: false, top, lastY: t.clientY, lastT: e.timeStamp, v: 0 });
}, { passive: true });
np.addEventListener("touchmove", e => {
  if (Pull.y0 === null) return;
  const t = e.touches[0], dy = t.clientY - Pull.y0, dx = t.clientX - Pull.x0;
  if (!Pull.on) {
    if (Math.abs(dy) < 8 && Math.abs(dx) < 8) return;
    if (!Pull.top || dy <= 0 || Math.abs(dx) > dy) { Pull.y0 = null; return; }   // a scroll, or sideways
    Pull.on = true; np.classList.add("dragging");
  }
  e.preventDefault();
  const dt = e.timeStamp - Pull.lastT;
  if (dt > 0) Pull.v = 0.7 * ((t.clientY - Pull.lastY) / dt) + 0.3 * Pull.v;
  Pull.lastY = t.clientY; Pull.lastT = e.timeStamp;
  Pull.dy = Math.max(0, dy);
  np.style.transform = `translateY(${Pull.dy}px)`;
}, { passive: false });
function endPull() {
  const was = Pull.on;
  Pull.y0 = null; Pull.on = false;
  if (!was) return;
  np.classList.remove("dragging");
  np.style.transform = "";
  if (Pull.dy > Math.min(150, innerHeight * 0.22) || Pull.v > 0.11) NP.close();   // otherwise it springs back up
}
np.addEventListener("touchend", endPull);
np.addEventListener("touchcancel", endPull);

$("#npClose").onclick = () => NP.close();
$("#npToggle").onclick = () => Player.toggle();
$("#npNext").onclick = () => Player.next();
$("#npPrev").onclick = () => Player.prev();
$("#npShuffle").onclick = () => { haptic(6); Player.toggleShuffle(); };
$("#npRepeat").onclick = () => { haptic(6); Player.cycleRepeat(); };
$("#npDevice").onclick = () => Speakers.open();
$("#npTracks").onclick = () => { const id = Player.albumId(); if (id && S.byId.has(id)) openSheet(id, $("#npCover")); };
$("#npQueue").addEventListener("click", e => { const li = e.target.closest("li"); if (li) Player.jumpTo(+li.dataset.i); });
addEventListener("popstate", () => {
  if (NP.skipPop) { NP.skipPop = false; return; }
  if (!NP.isOpen) return;
  if ($$(".sheet").some(s => s.classList.contains("in"))) { closeSheets(); history.pushState({ np: 1 }, ""); return; }   // Back closes the top layer first
  NP.close(true);
});

/* the bar at the bottom: tap it, or swipe it up, for the full player */
$("#player").addEventListener("click", e => {
  peek();
  // the path as it was when the tap landed: the play button redraws its icon while handling it
  if (!e.composedPath().some(el => el.matches?.("button, .p-progress"))) NP.open();
});
let barY = null;
$("#player").addEventListener("touchstart", e => { barY = e.touches.length === 1 && !e.target.closest(".p-progress") ? e.touches[0].clientY : null; }, { passive: true });
$("#player").addEventListener("touchmove", e => { if (barY !== null && barY - e.touches[0].clientY > 24) { barY = null; NP.open(); } }, { passive: true });

/* Swipe the cover sideways to change the song, in the full player and on the bar. It follows the
   finger; let go past a third of the way across, or with a flick, and it goes off that way while the
   next song (swiped left) or the one before (swiped right) starts, then comes back in from the other
   side. Short of that it springs back. Up and down stays with scrolling, pulling the player down and
   the bar's swipe up; the buttons stay, for anyone who can't swipe. */
function songSwipe(area, movers) {
  let s = null, swallow = false;
  const set = (x, ms = 0, ease = "") => {
    for (const el of movers()) {
      el.style.transition = ms ? `transform ${ms}ms ${ease}, opacity ${ms}ms ${ease}` : "none";
      el.style.transform = x ? `translateX(${x}px)` : "";
      el.style.opacity = x ? String(1 - Math.min(1, Math.abs(x) / area.clientWidth) * 0.55) : "";
    }
  };
  const settle = () => setTimeout(() => { if (!s) movers().forEach(el => { el.style.transition = ""; }); }, 420);
  area.addEventListener("pointerdown", e => {
    if (!e.isPrimary || e.button > 0 || e.target.closest(".p-progress, .np-bar")) return;   // the seek bars drag themselves
    s = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: 0, on: false, past: false, lastX: e.clientX, lastT: e.timeStamp, v: 0 };
  });
  area.addEventListener("pointermove", e => {
    if (!s || e.pointerId !== s.id) return;
    const dx = e.clientX - s.x0, dy = e.clientY - s.y0;
    if (!s.on) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (Math.abs(dy) >= Math.abs(dx)) { s = null; return; }   // up or down: not a swipe
      s.on = true;
      try { area.setPointerCapture(e.pointerId); } catch {}
    }
    const dt = e.timeStamp - s.lastT;
    if (dt > 0) s.v = 0.7 * ((e.clientX - s.lastX) / dt) + 0.3 * s.v;   // px per ms
    s.lastX = e.clientX; s.lastT = e.timeStamp; s.x = dx;
    const past = Math.abs(dx) > area.clientWidth / 3;
    if (past !== s.past) { s.past = past; if (past) haptic(6); }   // letting go now changes the song
    set(dx);
  });
  const end = cancelled => e => {
    if (!s || e.pointerId !== s.id) return;
    const { on, x, v } = s; s = null;
    if (!on) return;
    swallow = true; setTimeout(() => (swallow = false), 0);   // the click that ends a swipe isn't a tap
    const w = area.clientWidth, dir = Math.sign(x);
    const go = !cancelled && (Math.abs(x) > w / 3 || (Math.abs(v) > 0.9 && Math.sign(v) === dir && Math.abs(x) > 24));
    if (!go) { set(0, reduceMotion.matches ? 0 : 320, "var(--ease-out)"); settle(); return; }
    const change = () => (dir < 0 ? Player.next() : Player.prev());
    if (reduceMotion.matches) { set(0); change(); settle(); return; }
    set(dir * w, 150, "cubic-bezier(.4, 0, 1, 1)");
    setTimeout(() => {
      change();
      set(-dir * w * 0.5);
      requestAnimationFrame(() => requestAnimationFrame(() => { set(0, 380, "var(--ease-open)"); settle(); }));
    }, 150);
  };
  area.addEventListener("pointerup", end(false));
  area.addEventListener("pointercancel", end(true));
  area.addEventListener("click", e => { if (swallow) { e.stopPropagation(); e.preventDefault(); } }, true);
}
songSwipe($("#npStage"), () => [$("#npCover"), $("#npVinyl"), $("#visCanvas")]);
songSwipe($("#player"), () => [$("#pCover"), $(".p-meta")]);

/* ======================================================== visualizers
   What the full player's stage shows: the record, as it always has, or a visualizer drawn from the
   music. Music this page plays itself (your library, the demo shelf, this computer's files) is heard
   directly, in browsers that can copy a media element's sound for measuring (Chrome, Edge and the
   other Chromium browsers): what you hear isn't touched. Spotify plays in Spotify's own player, so
   the app can't hear it, and neither can other browsers hear this page's music; then, as the person
   chooses, the stage shows the record, the visualizer moves on its own (gently: it can't know the
   beat, so it doesn't fake one), or it listens through the microphone. Nothing is recorded: the sound
   is measured as it arrives and thrown away. */

const VIS_MODES = ["record", "spectrum", "meters", "scope", "ring", "particles", "colours", "own"];
const VIS_SHAPES = { bars: "spectrum", line: "scope", ring: "ring", particles: "particles", meters: "meters" };
const VIS_SWATCHES = [["cover", "From the cover"], ["#f3efe9", "Warm white"], ["#f5b94a", "Amber"], ["#f27a9b", "Rose"],
  ["#a98bf5", "Violet"], ["#6ec3f5", "Sky"], ["#6fe0b5", "Mint"], ["#c7e86a", "Lime"]];
const INK = [243, 239, 233], WALL = [21, 18, 15], CREAM = [246, 231, 193], CREAM_EDGE = [217, 192, 138];
// browsers from before 2023 draw rounded rectangles square, rather than not at all
if (!CanvasRenderingContext2D.prototype.roundRect) CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h) { this.rect(x, y, w, h); };
const WIDE = matchMedia("(min-width: 640px) and (min-aspect-ratio: 5/4)");   // the full player side by side

function visSettings() {
  const v = store.get("vis", null) || {}, o = v.own || {};
  const pick = (x, ok, d) => (ok.includes(x) ? x : d);
  return {
    mode: pick(v.mode, VIS_MODES, "record"),
    own: {
      shape: pick(o.shape, Object.keys(VIS_SHAPES), "bars"), colour: pick(o.colour, VIS_SWATCHES.map(s => s[0]), "cover"),
      motion: pick(o.motion, ["calm", "lively"], "lively"), amount: pick(o.amount, ["fewer", "more"], "more"),
    },
    deaf: pick(v.deaf, ["record", "move", "mic"], "move"),
  };
}

/* colours as [r, g, b], from "#rrggbb", "#rgb" or the "hsl(h s% l%)" that accentOf() makes */
const Col = {
  parse(c) {
    c = String(c || "").trim();
    let m = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (m) {
      let h = m[1]; if (h.length === 3) h = [...h].map(x => x + x).join("");
      const n = parseInt(h, 16); return [n >> 16 & 255, n >> 8 & 255, n & 255];
    }
    m = c.match(/^hsl\(\s*([\d.]+)[\s,]+([\d.]+)%[\s,]+([\d.]+)%\s*\)$/i);
    if (m) {
      const h = +m[1] / 360, s = +m[2] / 100, l = +m[3] / 100;
      const q = l < .5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
      const f = t => { t = (t % 1 + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < .5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
      return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
    }
    return [42, 38, 34];
  },
  css(c, a = 1) { return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`; },
  mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; },
  light(c) { return (Math.max(...c) + Math.min(...c)) / 510; },
  /* at least this light, so it shows on the dark wall: lighter, the same hue and as vivid */
  lift(c, l) {
    const [r, g, b] = c.map(v => v / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), now = (mx + mn) / 2;
    if (now >= l) return c;
    const d = mx - mn, s = d === 0 ? 0 : d / (1 - Math.abs(2 * now - 1));
    const h = d === 0 ? 0 : ((mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + 360) % 360;
    return this.parse(`hsl(${h} ${s * 100}% ${l * 100}%)`);
  },
  /* the three liveliest, most different colours in a few pixels of a cover */
  palette(px) {
    const cs = [];
    for (let i = 0; i < px.length; i += 4) {
      const c = [px[i], px[i + 1], px[i + 2]], mx = Math.max(...c) / 255, mn = Math.min(...c) / 255, l = (mx + mn) / 2, d = mx - mn;
      const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
      const h = d === 0 ? 0 : (mx === c[0] / 255 ? ((c[1] - c[2]) / 255 / d) % 6 : mx === c[1] / 255 ? (c[2] - c[0]) / 255 / d + 2 : (c[0] - c[1]) / 255 / d + 4) * 60;
      if (l > .08 && l < .95 && s > .3) cs.push({ c, h: (h + 360) % 360, score: s * (.35 + l) });
    }
    cs.sort((a, b) => b.score - a.score);
    const out = [];
    for (const x of cs) {
      if (out.every(o => Math.min(Math.abs(o.h - x.h), 360 - Math.abs(o.h - x.h)) > 34)) out.push(x);
      if (out.length === 3) break;
    }
    if (!out.length) return null;   // a grey cover: the album's own colours will do
    const pal = out.map(x => this.lift(x.c, .5));
    while (pal.length < 3) pal.push(this.mix(pal[0], INK, pal.length * .3));   // fewer lively colours: lighter shades of the first
    return pal;
  },
};

/* This page's own sound, copied for measuring (captureStream: what you hear isn't rerouted). Only
   Chromium browsers can copy a media element's sound. Routing it through Web Audio instead, the way
   other browsers would need, can silence it: with a phone's screen locked, or on a speaker picked
   in Firefox. So elsewhere this page's music counts as music the app can't hear. */
const Tap = {
  ctx: null, nodes: null, input: null, inputOf: null, stream: null, track: null, want: false,
  clean: true,     // the track playing can be read: from this site, or its server allows it
  retried: false,  // it was played again without asking to read it (its server said no)
  able() { return typeof audio.captureStream === "function" && !!(window.AudioContext || window.webkitAudioContext); },
  /* the AudioContext and its meters, made once; started (again) when the browser allows */
  context() {
    if (!this.ctx) {
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const mix = ctx.createGain();   // mono comes out as both sides, so both meters move
        mix.channelCount = 2; mix.channelCountMode = "explicit"; mix.channelInterpretation = "speakers";
        const main = ctx.createAnalyser(), l = ctx.createAnalyser(), r = ctx.createAnalyser(), split = ctx.createChannelSplitter(2), mute = ctx.createGain();
        main.fftSize = l.fftSize = r.fftSize = 2048; main.smoothingTimeConstant = 0;
        mute.gain.value = 0;   // the meters are pulled along without making a sound
        mix.connect(main); mix.connect(split); split.connect(l, 0); split.connect(r, 1);
        main.connect(mute); l.connect(mute); r.connect(mute); mute.connect(ctx.destination);
        this.ctx = ctx;
        this.nodes = { mix, main, l, r, freq: new Float32Array(1024), time: new Float32Array(2048), tl: new Float32Array(2048), tr: new Float32Array(2048) };
      } catch { return null; }
    }
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
    return this.ctx;
  },
  use(node, of) {
    if (this.input === node) return;
    try { this.input?.disconnect(); } catch {}
    this.input = node; this.inputOf = node ? of : null;
    node?.connect(this.nodes.mix);
  },
  listen() {
    if (!this.able() || !this.context()) return;
    if (!this.stream) {
      try { this.stream = audio.captureStream(); } catch { return; }
      this.stream.addEventListener("addtrack", () => { if (this.want) this.plug(); });   // a new song: a new track
    }
    this.want = true; this.plug();
  },
  plug() {
    const t = this.stream?.getAudioTracks().filter(x => x.readyState === "live").pop();
    if (!t || (this.track === t && this.inputOf === "tap")) return;
    this.track = t;
    try { this.use(this.ctx.createMediaStreamSource(new MediaStream([t])), "tap"); } catch {}
  },
  quiet() { this.want = false; if (this.inputOf === "tap") this.use(null); },
  foreign(src) { try { return new URL(src, location.href).origin !== location.origin && !src.startsWith("blob:"); } catch { return false; } },
};

/* The microphone, only while a visualizer needs it (see Vis.wantsMic) and stopped the moment it
   doesn't, so the browser's recording light goes out. */
const Mic = {
  stream: null, state: "off",   // off | asking | live | denied
  async start() {
    if (this.state !== "off") return;   // listening, already asking (one question at a time), or refused
    if (!navigator.mediaDevices?.getUserMedia || !Tap.context()) { this.state = "denied"; Vis.refused("This browser can't use a microphone here."); return; }
    this.state = "asking";
    let s;
    try { s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); }
    catch (e) {   // say so even if the player closed meanwhile: the setting goes back to moving on their own
      this.state = "denied";
      Vis.refused(e?.name === "NotAllowedError" || e?.name === "SecurityError" ? null : "The microphone didn't start. Check that one is connected, then choose it again.");
      return;
    }
    if (!Vis.wantsMic()) { s.getTracks().forEach(t => t.stop()); this.state = "off"; Vis.apply(); return; }   // not needed any more
    this.stream = s; this.state = "live";
    s.getAudioTracks()[0]?.addEventListener("ended", () => { if (this.stream === s) { this.stop(); Vis.apply(); } });
    try { Tap.use(Tap.ctx.createMediaStreamSource(s), "mic"); } catch {}
    Vis.apply();
  },
  stop() {   // a question still waiting for its answer is let go when the answer comes (start)
    if (!this.stream) return;
    this.stream.getTracks().forEach(t => t.stop());
    this.stream = null;
    if (this.state === "live") this.state = "off";
    if (Tap.inputOf === "mic") Tap.use(null);
  },
};

/* The sound, measured: bands from low to high (0 to 1, with the ballistics of a meter), the wave
   itself, each side's loudness as a VU needle, and the bass, mids and overall energy. */
const Sig = {
  n: 0, v: null, tgt: null, peak: null, hold: null, fc: null, map: null, mapKey: "", seed: null,
  wave: new Float32Array(512), raw: new Float32Array(512),
  ndl: [-.03, -.03], ndlV: [0, 0], lamp: [0, 0], vu: [-40, -40], ref: -18,
  bass: 0, mids: 0, energy: 0, bassAvg: 0, beatAt: -9, beat: false, agcE: .05, agcW: .05, agcR: .01,
  size(n) {
    this.n = n;
    for (const k of ["v", "tgt", "peak", "hold", "fc"]) this[k] = new Float32Array(n);
    const r = (i, k) => { const x = Math.sin((i + 1) * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); };   // the same "random" every time
    this.seed = Array.from({ length: n }, (_, i) => [.15 + .45 * r(i, 1), .15 + .45 * r(i, 2), r(i, 3) * 6.283, r(i, 4) * 6.283]);
    for (let i = 0; i < n; i++) this.fc[i] = 40 * Math.pow(400, (i + .5) / n);   // 40 Hz to 16 kHz, evenly on a log scale
    this.mapKey = "";
  },
  /* which of the analyser's bins belong to each band */
  bins(rate) {
    const key = `${this.n}:${rate}`;
    if (this.mapKey === key) return this.map;
    const hz = rate / 2048, m = [];
    for (let i = 0; i < this.n; i++) {
      const lo = 40 * Math.pow(400, i / this.n), hi = 40 * Math.pow(400, (i + 1) / this.n);
      const a = Math.ceil(lo / hz), b = Math.min(1023, Math.floor(hi / hz));
      m.push(b >= a ? [a, b, -1] : [Math.floor(this.fc[i] / hz), 0, this.fc[i] / hz % 1]);   // narrower than a bin: read between two
    }
    this.mapKey = key; this.map = m;
    return m;
  },
  update(dt, n, src, playing, calm, t) {
    if (n !== this.n) this.size(n);
    const T = this.tgt, nd = Tap.nodes;
    let rl = 0, rr = 0;
    const live = (src === "tap" || src === "mic") && Tap.inputOf === src && Tap.ctx?.state === "running";
    if (live) {
      nd.main.getFloatFrequencyData(nd.freq);
      const map = this.bins(Tap.ctx.sampleRate), f = nd.freq;
      for (let i = 0; i < n; i++) {
        const [a, b, frac] = map[i];
        let db = -200;
        if (frac < 0) for (let k = a; k <= b; k++) db = Math.max(db, f[k]);
        else { const lo = Math.max(-200, f[a]), hi = Math.max(-200, f[Math.min(1023, a + 1)]); db = lo + (hi - lo) * frac; }
        if (!(db > -200)) db = -200;   // silence comes back as -Infinity
        db += 3 * Math.log2(this.fc[i] / 1000);   // music has less in the highs: lift them a little
        T[i] = clamp((db + 85) / 60, 0, 1);
      }
      nd.main.getFloatTimeDomainData(nd.time);
      const x = nd.time; let at = 0;
      for (let k = 1; k < 1024; k++) if (x[k - 1] < 0 && x[k] >= 0) { at = k; break; }   // a rising zero: the trace holds still
      for (let k = 0; k < 512; k++) this.raw[k] = (x[at + 2 * k] + x[at + 2 * k + 1]) / 2;
      nd.l.getFloatTimeDomainData(nd.tl); nd.r.getFloatTimeDomainData(nd.tr);
      let sl = 0, sr = 0; for (let k = 0; k < 2048; k++) { sl += nd.tl[k] * nd.tl[k]; sr += nd.tr[k] * nd.tr[k]; }
      rl = Math.sqrt(sl / 2048); rr = Math.sqrt(sr / 2048);
      if (src === "mic") {   // a room is quieter than a recording: follow its loudest
        let e = 0; for (let i = 0; i < n; i++) e += T[i];
        e /= n;
        const keep = Math.exp(-dt / 4);
        this.agcE = Math.max(.05, e, this.agcE * keep);
        const g = .85 / this.agcE; for (let i = 0; i < n; i++) T[i] = Math.min(1, T[i] * g);
        this.agcR = Math.max(.003, rl, rr, this.agcR * keep);
        rl *= .25 / this.agcR; rr *= .25 / this.agcR;
      }
    } else {   // on its own: slow, smooth, never a beat
      const swell = .85 + .15 * Math.sin(t * 6.283 / 9);
      let e = 0;
      for (let i = 0; i < n; i++) {
        const [f1, f2, p1, p2] = this.seed[i];
        const wob = .5 + .25 * Math.sin(6.283 * f1 * t + p1) + .25 * Math.sin(6.283 * f2 * t + p2);
        T[i] = (.75 - .35 * i / Math.max(1, n - 1)) * (.45 + .55 * wob) * swell;
        e += T[i];
      }
      e /= n;
      for (let k = 0; k < 512; k++) {
        const u = k / 511;
        this.raw[k] = .35 * e * (.6 * Math.sin(6.283 * 2 * u + t * .7) + .3 * Math.sin(6.283 * 3.1 * u - t * 1.1) + .2 * Math.sin(6.283 * 5.3 * u + t * 1.9));
      }
      const vu = c => -2.5 + 1.2 * Math.sin(t * 1.4 + c * 1.7) + .6 * Math.sin(t * 3.3 + c);
      rl = Math.pow(10, (vu(0) - 18 - 3) / 20); rr = Math.pow(10, (vu(1) - 18 - 3) / 20);
    }
    // the trace is ranged to the sound, as you would set a scope: to its loudness over the last half
    // second, so quiet and loud passages both fill the screen and only the sharpest peaks reach its edge
    let sq = 0; for (let k = 0; k < 512; k++) sq += this.raw[k] * this.raw[k];
    this.agcW += (Math.sqrt(sq / 512) - this.agcW) * (1 - Math.exp(-dt / .5));
    const gw = Math.min(8, .3 / Math.max(.005, this.agcW)); for (let k = 0; k < 512; k++) this.raw[k] *= gw;
    if (!playing) { T.fill(0); this.raw.fill(0); rl = rr = 0; }

    // the bands: up fast, down slower, like a meter; a cap holds each band's peak a moment
    const ka = 1 - Math.exp(-dt / (calm ? .08 : .025)), kr = 1 - Math.exp(-dt / (calm ? .32 : .12));
    let bass = 0, nb = 0, mids = 0, nm = 0, all = 0;
    for (let i = 0; i < n; i++) {
      const g = T[i], v = this.v[i] += (g - this.v[i]) * (g > this.v[i] ? ka : kr);
      if (v >= this.peak[i]) { this.peak[i] = v; this.hold[i] = .4; }
      else if ((this.hold[i] -= dt) <= 0) this.peak[i] = Math.max(v, this.peak[i] - 1.2 * dt);
      all += v;
      if (this.fc[i] < 150) { bass += v; nb++; } else if (this.fc[i] >= 250 && this.fc[i] <= 4000) { mids += v; nm++; }
    }
    this.bass = nb ? bass / nb : 0; this.mids = nm ? mids / nm : 0; this.energy = all / n;
    // the trace: as it is while it plays; settling flat when it stops
    const kw = playing ? 1 : 1 - Math.exp(-dt / .12);
    for (let k = 0; k < 512; k++) this.wave[k] += (this.raw[k] - this.wave[k]) * kw;
    // a beat: the bass jumps well above where it's been for the last second. Only from real sound:
    // moving on their own, the tempo isn't known, so there's no beat to fake.
    this.bassAvg += (this.bass - this.bassAvg) * (1 - Math.exp(-dt));
    this.beat = live && playing && this.bass > .3 && this.bass - this.bassAvg > .12 && t - this.beatAt > .25;
    if (this.beat) this.beatAt = t;
    // The meters are calibrated to the music, as you would turn a meter's calibration knob: over a few
    // seconds its loudness settles at -3 VU, so a quiet 1970s record and a loud new master both move
    // the needles rather than one pinning them (0 VU between -30 and -3 dBFS; set by the first sound).
    const loud = Math.max(rl, rr);
    if (loud > 1e-4) {
      const want = clamp(20 * Math.log10(loud) + 3 + 3, -30, -3);
      this.ref = this.refSet ? this.ref + (want - this.ref) * (1 - Math.exp(-dt / 3)) : want;
      this.refSet = true;
    }
    // the needles: a damped spring that gets there in about 300 ms, overshooting by about 2%
    [rl, rr].forEach((rms, c) => {
      const vu = rms > 1e-6 ? 20 * Math.log10(rms) + 3 - this.ref : -60;   // the sine-calibrated level against 0 VU
      this.vu[c] = vu;
      const p = clamp((Math.pow(10, vu / 20) - .1) / (Math.pow(10, 3 / 20) - .1), -.03, 1.03);
      let x = this.ndl[c], v = this.ndlV[c];
      for (let left = dt; left > 0; left -= 1 / 240) {
        const h = Math.min(left, 1 / 240);
        v += (279 * (p - x) - 26 * v) * h;   // ω = 16.7 rad/s, ζ = .78
        x += v * h;
      }
      this.ndl[c] = x; this.ndlV[c] = v;
      this.lamp[c] = vu > 3 ? .6 : Math.max(0, this.lamp[c] - dt);   // past the end of the scale: a peak, not every loud bar
    });
  },
};

const Vis = {
  set: visSettings(),
  canvas: $("#visCanvas"), ctx: null, wash: $("#visWash"),
  raf: 0, last: 0, t: 0, dpr: 1, cw: 0, ch: 0, box: null,
  pal: null, palArt: "", art: "", albumColor: "#2a2622",
  washA: [0, 90, 200, 300], washT: 0, cache: {}, parts: null, spin: 0, still: 0,

  save() { store.set("vis", this.set); },
  own() { return this.set.mode === "own" ? this.set.own : null; },
  calm() { return reduceMotion.matches || this.own()?.motion === "calm"; },
  /* where the sound comes from: "tap" (this page's music), "mic", "synth" (on its own), or null (the record) */
  source() {
    if (Player.mode === "browser") {   // this page plays it
      if (Tap.able() && Tap.clean) return "tap";
      // Where it can't be measured (Safari, Firefox, a server that won't let it be read), the
      // microphone isn't used for the page's own music: on a phone, opening it can move the music
      // to the earpiece or turn it down. It moves on its own instead.
      return this.set.deaf === "record" ? null : "synth";
    }
    if (this.set.deaf === "record") return null;
    if (this.set.deaf === "mic" && Mic.state !== "denied") return "mic";
    return "synth";
  },
  /* what the stage shows: "record", or one of the visualizers ("own" becomes its shape's) */
  mode() {
    if (this.set.mode === "record" || !Player.mode || (Player.mode === "youtube" && Yt.shown)) return "record";   // YouTube's video takes the stage
    if (this.source() === null) return "record";
    return this.set.mode === "own" ? VIS_SHAPES[this.set.own.shape] : this.set.mode;
  },
  active() { return NP.isOpen && !document.hidden && this.mode() !== "record"; },
  wantsMic() { return this.active() && this.source() === "mic"; },
  turns() { const m = this.mode(); return m === "record" || m === "ring"; },   // the record turns on the stage

  /* After anything that changes what the stage should show: the setting, the music, the player
     opening or closing, the page being hidden. */
  apply() {
    const m = this.mode(), stage = m !== "record" && m !== "colours";
    if (np.dataset.vis !== m) {
      np.dataset.vis = m;
      this.cache = {}; this.parts = null;
      this.ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    np.classList.toggle("vis-stage", stage);
    np.classList.toggle("vis-ring", m === "ring");
    np.classList.toggle("vis-colours", m === "colours");
    np.classList.toggle("vis-fade", m === "particles");
    if (m !== "ring") $("#npVinyl").style.scale = "";
    if (this.wantsMic()) Mic.start(); else Mic.stop();
    if (this.active() && this.source() === "tap") Tap.listen(); else Tap.quiet();
    // the measuring stops altogether while nothing needs it
    const measuring = this.active() && (this.source() === "tap" || this.source() === "mic");
    if (Tap.ctx) { if (measuring) { if (Tap.ctx.state === "suspended") Tap.ctx.resume().catch(() => {}); } else if (Tap.ctx.state === "running") Tap.ctx.suspend().catch(() => {}); }
    const btn = $("#npVis"), label = Mic.state === "live" ? "Visualizer, listening through the microphone" : "Visualizer";
    btn.classList.toggle("on", this.set.mode !== "record");
    btn.classList.toggle("mic", Mic.state === "live");
    btn.title = label; btn.setAttribute("aria-label", label);
    if (this.active()) this.start(); else this.stop();
    NP.spin();
  },
  /* opening the player: a tap, so the browser lets the sound be measured */
  wake() {
    if (this.set.mode !== "record" && (this.source() === "tap" || this.source() === "mic")) Tap.context();
    this.apply();
  },
  /* the cover playing: its colours for drawing, and the small sleeve by the song */
  cover(color, art) {
    this.albumColor = color || "#2a2622"; this.art = art || "";
    const mini = $("#npMini");
    if (art) { if (mini.getAttribute("src") !== art) mini.src = art; mini.style.visibility = ""; } else { mini.removeAttribute("src"); mini.style.visibility = "hidden"; }
    for (const img of this.wash.children) { if (!art) img.removeAttribute("src"); else if (img.getAttribute("src") !== art) img.src = art; }
    this.cache = {};
    if (art !== this.palArt) {   // the cover's own colours for the particles, where the picture can be read
      this.palArt = art; this.pal = null;
      if (art) {
        const img = new Image(); img.crossOrigin = "anonymous"; img.decoding = "async";
        img.onload = () => {
          if (this.palArt !== art) return;
          try {
            const c = document.createElement("canvas"); c.width = c.height = 12;
            const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(img, 0, 0, 12, 12);
            this.pal = Col.palette(x.getImageData(0, 0, 12, 12).data); this.cache = {};
          } catch {}   // its server doesn't allow reading it: the album's colours will do
        };
        img.src = art;
      }
    }
  },
  /* the colours to draw with: the cover's, or the one chosen for "Your own" */
  tones() {
    if (this.cache.col) return this.cache.col;
    const own = this.own(), pick = own && own.colour !== "cover" ? Col.parse(own.colour) : null;
    let c;
    if (pick) c = { accent: pick, cover: Col.mix(pick, WALL, .45), pal: [pick, Col.mix(pick, INK, .35), Col.mix(pick, WALL, .3)], tint: pick };
    else {
      const cover = Col.lift(Col.parse(this.albumColor), .3), accent = Col.parse(accentOf(this.albumColor));
      c = { accent, cover, pal: this.pal || [Col.lift(cover, .5), accent, Col.mix(cover, INK, .3)], tint: own ? accent : null };
    }
    return (this.cache.col = c);
  },

  start() {
    if (this.raf) return;
    this.still = 0;
    this.resize();
    this.last = performance.now();
    this.raf = requestAnimationFrame(now => this.frame(now));
  },
  stop() { cancelAnimationFrame(this.raf); this.raf = 0; },
  resize() {
    const c = this.canvas, st = $("#npStage"), w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) { this.box = null; return; }
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); this.cache = {}; }
    this.dpr = dpr; this.cw = w; this.ch = h;
    this.box = { x: (w - st.clientWidth) / 2, y: (h - st.clientHeight) / 2, w: st.clientWidth, h: st.clientHeight };
    this.ctx ||= c.getContext("2d");
    const g = $(".np-glow").getBoundingClientRect();
    this.wash.style.setProperty("--wash-blur", `${Math.round(Math.min(g.width, g.height) * .09) || 72}px`);
  },
  bands(m) {
    const own = this.own();
    if (m === "spectrum") return own ? (own.amount === "fewer" ? 24 : 64) : WIDE.matches ? 64 : 40;
    if (m === "ring") return own ? (own.amount === "fewer" ? 36 : 72) : 60;   // each band twice: the ring is mirrored
    return 32;
  },
  frame(now) {
    this.raf = requestAnimationFrame(n => this.frame(n));
    const dt = clamp((now - this.last) / 1000, 0, .1); this.last = now; this.t += dt;
    const m = this.mode();
    if (m === "record") return this.stop();
    if (!this.box) { this.resize(); if (!this.box) return; }
    const playing = Player.playing(), calm = this.calm();
    // paused, these settle and then hold still: stop drawing until it plays (particles and colours drift on)
    if (!playing && m !== "particles" && m !== "colours") { if ((this.still += dt) > 2) return this.stop(); } else this.still = 0;
    Sig.update(dt, this.bands(m), this.source(), playing, calm, this.t);
    const k = this.ctx;
    k.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    k.globalCompositeOperation = "source-over";
    this[m]?.(k, dt, playing, calm);
  },

  /* ---- Spectrum: light thrown up the wall in bars, low notes on the left */
  spectrum(k) {
    const { x, y, w, h } = this.box, n = Sig.n, C = this.tones();
    k.clearRect(0, 0, this.cw, this.ch);
    const span = w * .92, pitch = span / n, bw = Math.max(1.5, pitch * .65), x0 = x + (w - span) / 2 + (pitch - bw) / 2;
    const base = y + h * .86, max = h * .72;
    const bars = new Path2D(), caps = new Path2D();
    for (let i = 0; i < n; i++) {
      const bx = x0 + i * pitch, bh = Math.max(2, Sig.v[i] * max), r = Math.min(bw / 2, bh);
      bars.moveTo(bx, base); bars.lineTo(bx, base - bh + r);
      bars.arcTo(bx, base - bh, bx + r, base - bh, r); bars.arcTo(bx + bw, base - bh, bx + bw, base - bh + r, r);
      bars.lineTo(bx + bw, base); bars.closePath();
      caps.rect(bx, base - Math.max(2, Sig.peak[i] * max) - 5, bw, 2);
    }
    const g = k.createLinearGradient(0, base, 0, base - max);
    g.addColorStop(0, Col.css(C.cover, .85)); g.addColorStop(1, Col.css(C.accent, 1));
    k.save();
    k.shadowColor = Col.css(C.accent, .35); k.shadowBlur = 18 * this.dpr;   // its glow on the wall
    k.fillStyle = g; k.fill(bars);
    k.restore();
    k.fillStyle = Col.css(INK, .6); k.fill(caps);
    k.fillStyle = Col.css(INK, .12); k.fillRect(x + (w - span) / 2, base + 2, span, 1);
  },

  /* ---- Meters: a pair of VU meters, backlit, left and right */
  meters(k, dt, playing) {
    const { x, y, w, h } = this.box, wide = w > h, gap = Math.min(w, h) * .05;
    let fw, fh;
    if (wide) { fw = Math.min((w - gap) / 2, h * .9 * 1.6); fh = fw / 1.6; }
    else { fh = Math.min((h - gap) / 2, w * .96 / 1.6); fw = fh * 1.6; }
    const at = wide ? [[x + w / 2 - gap / 2 - fw, y + (h - fh) / 2], [x + w / 2 + gap / 2, y + (h - fh) / 2]]
      : [[x + (w - fw) / 2, y + h / 2 - gap / 2 - fh], [x + (w - fw) / 2, y + h / 2 + gap / 2]];
    const face = this.meterFace(fw, fh), pad = face.pad;
    this.lit = (this.lit ?? 1) + ((playing ? 1 : .6) - (this.lit ?? 1)) * (1 - Math.exp(-dt / .35));
    k.clearRect(0, 0, this.cw, this.ch);
    at.forEach(([fx, fy], c) => {
      k.drawImage(face.c, fx - pad, fy - pad, fw + 2 * pad, fh + 2 * pad);
      const g = this.meterGeo(fw, fh), inset = g.inset;
      k.save();
      k.beginPath(); k.roundRect(fx + inset, fy + inset, fw - 2 * inset, fh - 2 * inset, fw * .045); k.clip();
      const a = g.ang(Sig.ndl[c]), px = fx + g.px, py = fy + g.py, len = g.R + fh * .1;
      for (const [off, col, lw] of [[2.5, "rgba(0,0,0,.16)", 2], [0, "#1d1a16", 1.5]]) {   // its shadow, then the needle
        k.beginPath(); k.moveTo(px + off, py + off); k.lineTo(px + Math.cos(a) * len + off, py + Math.sin(a) * len + off);
        k.strokeStyle = col; k.lineWidth = lw; k.lineCap = "round"; k.stroke();
      }
      if (this.lit < .995) { k.fillStyle = `rgba(24,19,14,${(1 - this.lit) * .6})`; k.fillRect(fx, fy, fw, fh); }   // the light dims when it stops
      k.restore();
      // the overload lamp, top right
      const lx = fx + fw - fw * .085, ly = fy + fh * .15, lr = Math.max(4, fh * .035), on = Sig.lamp[c] > 0;
      k.beginPath(); k.arc(lx, ly, lr, 0, Math.PI * 2);
      k.save();
      if (on) { k.shadowColor = "rgba(224,72,58,.9)"; k.shadowBlur = 12 * this.dpr; }
      k.fillStyle = on ? "#e0483a" : "#5b3b31"; k.fill();
      k.restore();
    });
  },
  /* the needle turns about a pivot just below the dial, 40° either side of upright */
  meterGeo(fw, fh) { return { inset: Math.max(3, fh * .035), px: fw / 2, py: fh * 1.12, R: fh * .86, ang: p => -Math.PI / 2 + (-40 + 80 * p) * Math.PI / 180 }; },
  /* the dial, its scale and its glass: drawn once per size and colour */
  meterFace(fw, fh) {
    const C = this.tones(), key = `m${fw.toFixed(1)}x${fh.toFixed(1)}:${this.dpr}:${C.tint || ""}`;
    if (this.cache.face?.key === key) return this.cache.face;
    const pad = Math.ceil(fh * .2), d = this.dpr, c = document.createElement("canvas");
    c.width = Math.ceil((fw + 2 * pad) * d); c.height = Math.ceil((fh + 2 * pad) * d);
    const k = c.getContext("2d"); k.setTransform(d, 0, 0, d, pad * d, pad * d);
    const g = this.meterGeo(fw, fh), inset = g.inset;
    const centre = C.tint ? Col.mix(CREAM, C.tint, .3) : CREAM, edge = C.tint ? Col.mix(CREAM_EDGE, C.tint, .3) : CREAM_EDGE;
    // the case, casting its shadow on the wall
    k.save(); k.shadowColor = "rgba(0,0,0,.6)"; k.shadowBlur = fh * .14 * d; k.shadowOffsetY = fh * .06 * d;
    k.beginPath(); k.roundRect(0, 0, fw, fh, fw * .06); k.fillStyle = "#1b1714"; k.fill(); k.restore();
    // the dial, lit from behind
    k.save();
    k.beginPath(); k.roundRect(inset, inset, fw - 2 * inset, fh - 2 * inset, fw * .045); k.clip();
    const bg = k.createRadialGradient(fw / 2, fh * .72, 0, fw / 2, fh * .72, fw * .72);
    bg.addColorStop(0, Col.css(centre)); bg.addColorStop(1, Col.css(edge));
    k.fillStyle = bg; k.fillRect(0, 0, fw, fh);
    const ang = g.ang, P = vu => (Math.pow(10, vu / 20) - .1) / (Math.pow(10, 3 / 20) - .1);
    const ink = "#2a241c", red = "#b8322a";
    k.lineCap = "butt";
    k.beginPath(); k.arc(g.px, g.py, g.R, ang(0), ang(P(0))); k.strokeStyle = ink; k.lineWidth = Math.max(1, fh * .008); k.stroke();
    k.beginPath(); k.arc(g.px, g.py, g.R + fh * .012, ang(P(0)), ang(1)); k.strokeStyle = red; k.lineWidth = Math.max(3, fh * .03); k.stroke();
    const size = Math.max(12, fh * .085);
    k.font = `500 ${size}px Inter, ui-sans-serif, system-ui, sans-serif`; k.textAlign = "center"; k.textBaseline = "middle";
    for (const vu of [-20, -10, -7, -5, -3, -2, -1, 0, 1, 2, 3]) {
      const a = ang(P(vu)), major = [-20, -10, -5, -3, 0, 3].includes(vu), r1 = g.R + (major ? fh * .085 : fh * .055);
      k.beginPath(); k.moveTo(g.px + Math.cos(a) * g.R, g.py + Math.sin(a) * g.R); k.lineTo(g.px + Math.cos(a) * r1, g.py + Math.sin(a) * r1);
      k.strokeStyle = vu > 0 ? red : ink; k.lineWidth = Math.max(1, fh * (major ? .011 : .008)); k.stroke();
      if (major) {
        const rt = g.R + fh * .145;
        k.fillStyle = vu > 0 ? red : ink;
        k.fillText(vu > 0 ? `+${vu}` : String(vu), g.px + Math.cos(a) * rt, g.py + Math.sin(a) * rt);
      }
    }
    k.font = `italic 400 ${Math.max(14, fh * .13)}px Newsreader, Georgia, serif`; k.fillStyle = "rgba(42,36,28,.82)";
    k.fillText("VU", fw / 2, fh * .74);
    const glass = k.createLinearGradient(0, 0, 0, fh * .55);   // the glass catches the light at the top
    glass.addColorStop(0, "rgba(255,255,255,.16)"); glass.addColorStop(1, "rgba(255,255,255,0)");
    k.fillStyle = glass; k.fillRect(0, 0, fw, fh * .55);
    k.restore();
    k.beginPath(); k.roundRect(inset + .5, inset + .5, fw - 2 * inset - 1, fh - 2 * inset - 1, fw * .045); k.strokeStyle = "rgba(0,0,0,.35)"; k.lineWidth = 1; k.stroke();
    return (this.cache.face = { key, c, pad });
  },

  /* ---- Oscilloscope: the wave itself, a phosphor trace on a dark screen with its graticule */
  scope(k, dt) {
    const { x, y, w, h } = this.box, sh = h * .78, sx = x, sy = y + (h - sh) / 2, sw = w, C = this.tones(), own = this.own();
    k.clearRect(0, 0, this.cw, this.ch);
    k.drawImage(this.scopeScreen(sw, sh), sx, sy, sw, sh);
    const tr = this.cache.trail ||= (() => { const c = document.createElement("canvas"); c.width = this.canvas.width; c.height = this.canvas.height; return c; })();
    const t = tr.getContext("2d");
    t.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    t.globalCompositeOperation = "destination-out";   // the last trace fades to 40%, an afterglow
    t.fillStyle = `rgba(0,0,0,${1 - Math.pow(.4, dt * 60)})`; t.fillRect(0, 0, this.cw, this.ch);
    t.globalCompositeOperation = "lighter";
    const p = new Path2D(), x0 = sx + sw * .03, span = sw * .94, mid = sy + sh / 2, amp = sh * .42;
    for (let i = 0; i < 512; i++) {
      const px = x0 + span * i / 511, py = mid - clamp(Sig.wave[i], -1.15, 1.15) * amp;
      i ? p.lineTo(px, py) : p.moveTo(px, py);
    }
    const passes = own ? (own.amount === "fewer" ? [[5, .1], [2.5, .25], [1.2, 1]] : [[10, .1], [4.5, .25], [2, 1]]) : [[7, .1], [3.5, .25], [1.6, 1]];
    t.lineJoin = "round"; t.lineCap = "round";
    passes.forEach(([lw, a], i) => {   // the glow adds up like light; the line itself keeps its colour
      t.globalCompositeOperation = i === passes.length - 1 ? "source-over" : "lighter";
      t.strokeStyle = Col.css(C.accent, a); t.lineWidth = lw; t.stroke(p);
    });
    t.globalCompositeOperation = "source-over";
    k.save();
    k.beginPath(); k.roundRect(sx, sy, sw, sh, 12); k.clip();
    k.setTransform(1, 0, 0, 1, 0, 0); k.drawImage(tr, 0, 0);
    k.restore();
  },
  scopeScreen(sw, sh) {
    const key = `s${sw.toFixed(1)}x${sh.toFixed(1)}:${this.dpr}`;
    if (this.cache.screen?.key === key) return this.cache.screen.c;
    const d = this.dpr, c = document.createElement("canvas"); c.width = Math.ceil(sw * d); c.height = Math.ceil(sh * d);
    const k = c.getContext("2d"); k.setTransform(d, 0, 0, d, 0, 0);
    k.beginPath(); k.roundRect(.5, .5, sw - 1, sh - 1, 12); k.fillStyle = "rgba(0,0,0,.28)"; k.fill();
    k.strokeStyle = Col.css(INK, .12); k.lineWidth = 1; k.stroke();
    const gx = sw * .03, gw = sw * .94, gy = sh * .06, gh = sh * .88;
    k.beginPath();
    for (let i = 0; i <= 10; i++) { const px = Math.round(gx + gw * i / 10) + .5; k.moveTo(px, gy); k.lineTo(px, gy + gh); }
    for (let j = 0; j <= 8; j++) { const py = Math.round(gy + gh * j / 8) + .5; k.moveTo(gx, py); k.lineTo(gx + gw, py); }
    k.strokeStyle = Col.css(INK, .06); k.stroke();
    k.beginPath();   // the centre lines, with small ticks
    const cx = Math.round(gx + gw / 2) + .5, cy = Math.round(gy + gh / 2) + .5;
    k.moveTo(cx, gy); k.lineTo(cx, gy + gh); k.moveTo(gx, cy); k.lineTo(gx + gw, cy);
    for (let i = 0; i <= 50; i++) { const px = Math.round(gx + gw * i / 50) + .5; k.moveTo(px, cy - 3); k.lineTo(px, cy + 3); }
    for (let j = 0; j <= 40; j++) { const py = Math.round(gy + gh * j / 40) + .5; k.moveTo(cx - 3, py); k.lineTo(cx + 3, py); }
    k.strokeStyle = Col.css(INK, .1); k.stroke();
    return (this.cache.screen = { key, c }).c;
  },

  /* ---- Ring: the record turning, and the sound standing out from its edge, low notes at the top */
  ring(k) {
    const { x, y, w, h } = this.box, s = Math.min(w, h), cx = x + w / 2, cy = y + h / 2, C = this.tones();
    k.clearRect(0, 0, this.cw, this.ch);
    const half = Sig.n, count = half * 2, r0 = s * .58 / 2 + s * .02, len = s * .17, lw = 2 * Math.PI * r0 / count * .55;
    const p = new Path2D();
    for (let i = 0; i < half; i++) {
      const a = (i + .5) / half * Math.PI, l = Math.max(2, Sig.v[i] * len);
      for (const side of [1, -1]) {
        const ang = -Math.PI / 2 + side * a, c = Math.cos(ang), sn = Math.sin(ang);
        p.moveTo(cx + c * r0, cy + sn * r0); p.lineTo(cx + c * (r0 + l), cy + sn * (r0 + l));
      }
    }
    const g = k.createRadialGradient(cx, cy, r0, cx, cy, r0 + len);
    g.addColorStop(0, Col.css(C.cover, .9)); g.addColorStop(1, Col.css(C.accent, 1));
    k.save();
    k.lineCap = "round"; k.lineWidth = lw; k.strokeStyle = g;
    k.shadowColor = Col.css(C.accent, .4); k.shadowBlur = 14 * this.dpr;
    k.stroke(p);
    k.restore();
    $("#npVinyl").style.scale = (1 + .02 * Sig.bass).toFixed(4);   // the record breathes with the bass
  },

  /* ---- Particles: a cloud of light turning about a slowly wandering axis; the bass swells it and a
     beat throws it outward, then it gathers again. After iTunes' old Magnetosphere, in the cover's colours. */
  particles(k, dt, playing, calm) {
    const { x, y, w, h } = this.box, s = Math.min(w, h), cx = x + w / 2, cy = y + h / 2, home = s * .38, C = this.tones(), own = this.own();
    const n = own ? (own.amount === "fewer" ? 220 : 720) : WIDE.matches ? 720 : 360;
    let P = this.parts;
    if (!P || P.n !== n) {
      const rnd = (i, k2) => { const v = Math.sin((i + 1) * 91.3458 + k2 * 47.123) * 24634.6345; return v - Math.floor(v); };
      P = this.parts = { n, u: new Float32Array(n * 3), r: new Float32Array(n), ph: new Float32Array(n), col: new Uint8Array(n), off: new Float32Array(n), vel: new Float32Array(n) };
      for (let i = 0; i < n; i++) {
        const z = rnd(i, 1) * 2 - 1, a = rnd(i, 2) * Math.PI * 2, q = Math.sqrt(1 - z * z);
        P.u.set([q * Math.cos(a), z, q * Math.sin(a)], i * 3);
        P.r[i] = .15 + .85 * Math.cbrt(rnd(i, 3));   // evenly through a ball: more of them further out, a few near the middle
        P.ph[i] = rnd(i, 4) * Math.PI * 2;
        P.col[i] = rnd(i, 5) < .08 ? 3 : Math.floor(rnd(i, 6) * 3);
      }
    }
    const reduce = reduceMotion.matches;
    const speed = (playing ? .3 + .9 * Sig.mids : .03) * (calm ? .6 : 1) * (reduce ? .5 : 1);
    this.spin += dt * speed;
    if (Sig.beat && !reduce) for (let i = 0; i < n; i++) P.vel[i] += home * (.5 + (i * 7919 % 97) / 97) * .9;
    // the axis wanders slowly
    let ax = Math.sin(this.t * .07) * .45, ay = 1, az = Math.cos(this.t * .053) * .35;
    const al = Math.hypot(ax, ay, az); ax /= al; ay /= al; az /= al;
    const breathe = 1 + .25 * Sig.bass, D = home * 3.2, lim = s * .5;
    // the last frame fades a little: trails
    k.globalCompositeOperation = "destination-out";
    k.fillStyle = `rgba(0,0,0,${1 - Math.pow(.82, dt * 60)})`; k.fillRect(0, 0, this.cw, this.ch);
    k.globalCompositeOperation = "lighter";
    const cols = [...C.pal.slice(0, 3), INK], paths = Array.from({ length: 16 }, () => null);
    const dim = playing ? 1 : .6;
    for (let i = 0; i < n; i++) {
      // a spring brings it home after a beat
      P.vel[i] += (-34 * P.off[i] - 9 * P.vel[i]) * dt; P.off[i] += P.vel[i] * dt;
      const ux = P.u[i * 3], uy = P.u[i * 3 + 1], uz = P.u[i * 3 + 2];
      const ang = this.spin * (.7 + .9 * (1 - P.r[i])) + P.ph[i], co = Math.cos(ang), si = Math.sin(ang);
      const dot = ax * ux + ay * uy + az * uz;   // turn about the axis (Rodrigues)
      const rx = ux * co + (ay * uz - az * uy) * si + ax * dot * (1 - co);
      const ry = uy * co + (az * ux - ax * uz) * si + ay * dot * (1 - co);
      const rz = uz * co + (ax * uy - ay * ux) * si + az * dot * (1 - co);
      const rad = Math.min(lim, P.r[i] * home * breathe + P.off[i]);
      const px = rx * rad, py = ry * rad, pz = rz * rad, f = D / (D - pz);
      const dep = clamp((pz / home + 1) / 2, 0, 1), size = .7 + 1.5 * dep;
      const bucket = P.col[i] * 4 + Math.min(3, Math.floor(dep * 4));
      const path = paths[bucket] ||= new Path2D();
      const sx = cx + px * f, sy = cy + py * f;
      path.moveTo(sx + size, sy); path.arc(sx, sy, size, 0, Math.PI * 2);
    }
    paths.forEach((path, b) => {
      if (!path) return;
      k.fillStyle = Col.css(cols[b >> 2], (.35 + .6 * ((b & 3) + .5) / 4) * dim);
      k.fill(path);
    });
    k.globalCompositeOperation = "source-over";
  },

  /* ---- Colours: the cover's own colours flowing slowly around the sleeve, brighter with the bass
     (after Apple Music's moving artwork). Four soft copies of the cover, each turning on its own. */
  colours(k, dt, playing) {
    const sp = (playing ? 1 : .2) * (1 + 1.5 * Sig.energy) * (reduceMotion.matches ? 1 / 3 : 1);
    this.washT += dt * sp;
    // each copy no bigger than the light around the sleeve, and wandering, so the whole cover's
    // colours pass by rather than only its middle
    const turns = [1 / 40, -1 / 55, 1 / 70, -1 / 90], sizes = [1.05, .9, 1.2, .8];
    [...this.wash.children].forEach((img, i) => {
      this.washA[i] += turns[i] * 360 * dt * sp;
      const dx = Math.sin(this.washT * (.31 + .07 * i) + i * 1.7) * 18, dy = Math.cos(this.washT * (.23 + .05 * i) + i * 2.3) * 14;
      img.style.transform = `translate(-50%, -50%) translate(${dx.toFixed(2)}%, ${dy.toFixed(2)}%) rotate(${(this.washA[i] % 360).toFixed(2)}deg) scale(${(sizes[i] * (1 + .04 * Sig.bass)).toFixed(4)})`;
    });
    this.wash.style.filter = `brightness(${(1 + .12 * Sig.bass).toFixed(3)})`;
  },

  /* the microphone was refused: back to moving on their own, and say how to allow it */
  refused(why) {
    this.set.deaf = "move"; this.save();
    const msg = why || "The microphone is blocked for this site. Allow it in the browser's site settings, then choose it again.";
    if ($("#visSheet").classList.contains("in")) { VisSheet.paint(); const e = $("#visErr"); e.textContent = msg; e.hidden = false; }
    else toast(msg, 6000);
    this.apply();
  },
};
new ResizeObserver(() => { if (Vis.raf) Vis.resize(); }).observe(Vis.canvas);
// a tap on a visualizer pauses and plays, as touching the record does (a swipe changes the song instead)
$("#npStage").addEventListener("click", () => { const m = Vis.mode(); if (m !== "record" && m !== "colours") { haptic(6); Player.toggle(); } });
np.addEventListener("pointerdown", () => { if (Tap.ctx?.state === "suspended" && Vis.active()) Tap.ctx.resume().catch(() => {}); });

/* The picker: the bars button at the top of the full player. Every choice applies at once, so you
   see it behind the sheet. Saved on this device. */
const VIS_TILES = [
  ["record", "Record", '<circle cx="17" cy="18" r="12.5" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="17" cy="18" r="2.6" fill="currentColor"/><rect x="21.5" y="5.5" width="22" height="25" rx="2" style="fill:var(--card)" stroke="currentColor" stroke-width="1.6"/>'],
  ["spectrum", "Spectrum", [9, 16, 22, 14, 19, 11, 6].map((hh, i) => `<rect x="${6 + i * 5.4}" y="${30 - hh}" width="3.2" height="${hh}" rx="1.6" fill="currentColor"/>`).join("")],
  ["meters", "Meters", '<rect x="2.5" y="8" width="20" height="19" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="25.5" y="8" width="20" height="19" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M5.6 19.4a12 12 0 0 1 13.8 0M28.6 19.4a12 12 0 0 1 13.8 0" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M12.5 24.5l3.6-9.4M35.5 24.5l-2.2-9.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'],
  ["scope", "Oscilloscope", '<rect x="3.5" y="5.5" width="41" height="25" rx="3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 18C10.5 10 13 10 15.5 18S20.5 26 23 18 28 10 30.5 18 35.5 26 40 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'],
  ["ring", "Ring", '<circle cx="24" cy="18" r="6.5" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="24" cy="18" r="1.5" fill="currentColor"/><path d="' +
    [6, 3.5, 5, 2.5, 4, 3, 5, 2.5, 6, 2.5, 5, 3, 4, 2.5, 5, 3.5].map((l, i) => { const a = -Math.PI / 2 + i * Math.PI / 8, c = Math.cos(a), s = Math.sin(a); return `M${(24 + c * 9.5).toFixed(2)} ${(18 + s * 9.5).toFixed(2)}L${(24 + c * (9.5 + l)).toFixed(2)} ${(18 + s * (9.5 + l)).toFixed(2)}`; }).join("") +
    '" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>'],
  ["particles", "Particles", [[10, 20, 1.6], [14, 12, 2.2], [19, 25, 1.4], [22, 8.5, 1.2], [24, 17, 2.6], [28.5, 26, 1.8], [31, 11, 1.6], [35, 19, 2.2], [38, 27, 1.2], [16, 30, 1], [33, 5.5, 1], [41, 13.5, 1.3], [7, 13, 1.1]]
    .map(([cx, cy, r]) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="currentColor"/>`).join("")],
  ["colours", "Colours", '<circle cx="18" cy="15" r="9" fill="currentColor" opacity=".4"/><circle cx="30" cy="15.5" r="9" fill="currentColor" opacity=".4"/><circle cx="24" cy="23.5" r="9" fill="currentColor" opacity=".4"/>'],
  ["own", "Your own", '<path d="M7 10h34M7 18h34M7 26h34" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="16" cy="10" r="3.2" style="fill:var(--card)" stroke="currentColor" stroke-width="1.6"/><circle cx="31" cy="18" r="3.2" style="fill:var(--card)" stroke="currentColor" stroke-width="1.6"/><circle cx="22" cy="26" r="3.2" style="fill:var(--card)" stroke="currentColor" stroke-width="1.6"/>'],
];
const VisSheet = {
  el: $("#visSheet"),
  build() {
    $("#visModes").insertAdjacentHTML("beforeend", VIS_TILES.map(([v, name, g]) =>
      `<label class="vis-tile"><input type="radio" name="visMode" value="${v}"><svg viewBox="0 0 48 36" aria-hidden="true">${g}</svg><span>${name}</span></label>`).join(""));
    $("#visSwatches").innerHTML = VIS_SWATCHES.map(([v, name]) =>
      `<label title="${name}"><input type="radio" name="visColour" value="${v}" aria-label="${name}"><span style="--c:${v === "cover" ? "var(--vis-cover)" : v}">${v === "cover" ? '<img alt="" id="visSwCover">' : ""}</span></label>`).join("");
  },
  open() {
    $("#visErr").hidden = true;
    this.paint();
    reveal(this.el, true);
    this.el.querySelector('input[name="visMode"]:checked')?.focus({ preventScroll: true });
  },
  close() {
    if (this.el.contains(document.activeElement) && NP.isOpen) $("#npVis").focus({ preventScroll: true });   // back where it was opened from
    reveal(this.el, false, 260);
  },
  paint() {
    const s = Vis.set;
    for (const [name, v] of [["visMode", s.mode], ["visShape", s.own.shape], ["visColour", s.own.colour], ["visMotion", s.own.motion], ["visAmount", s.own.amount], ["visDeaf", s.deaf]]) {
      const input = this.el.querySelector(`input[name="${name}"][value="${v}"]`);
      if (input) input.checked = true;
    }
    $("#visOwn").hidden = s.mode !== "own";
    $("#visCalm").hidden = !reduceMotion.matches;
    this.el.style.setProperty("--vis-accent", accentOf(Vis.albumColor));
    this.el.style.setProperty("--vis-cover", Vis.albumColor);
    const cov = $("#visSwCover");
    if (Vis.art) { if (cov.getAttribute("src") !== Vis.art) cov.src = Vis.art; cov.style.visibility = ""; } else { cov.removeAttribute("src"); cov.style.visibility = "hidden"; }
  },
};
VisSheet.build();
VisSheet.el.addEventListener("change", e => {
  const t = e.target, s = Vis.set;
  if (t.name === "visMode") s.mode = t.value;
  else if (t.name === "visShape") s.own.shape = t.value;
  else if (t.name === "visColour") s.own.colour = t.value;
  else if (t.name === "visMotion") s.own.motion = t.value;
  else if (t.name === "visAmount") s.own.amount = t.value;
  else if (t.name === "visDeaf") { s.deaf = t.value; $("#visErr").hidden = true; }
  else return;
  haptic(6);
  Vis.save(); Vis.cache = {}; Vis.parts = null;
  if (s.mode !== "record" && Vis.source() === "tap") Tap.context();   // in the tap, so the browser lets it start
  // choosing it again asks again; apply() asks as soon as it's needed (now, if Spotify is playing)
  if (t.name === "visDeaf" && t.value === "mic" && Mic.state === "denied") Mic.state = "off";
  VisSheet.paint();
  Vis.apply();
});
$("#npVis").onclick = () => VisSheet.open();
Vis.apply();


/* ======================================================== speakers
   Music plays on the screen you're using. Your own music plays in this page, and so does Spotify
   (Sdk, below; it needs Premium), or else this phone's Spotify app. The speaker button on the
   player shows where it's playing and moves Spotify to any of your Spotify speakers. A speaker you
   pick is used until the page is reloaded; then it's this screen again. */

const UA = navigator.userAgent;
const IPAD = /Macintosh/.test(UA) && navigator.maxTouchPoints > 1;   // iPadOS Safari says it's a Mac
const HERE = /iPad|Tablet/i.test(UA) || IPAD || (/Android/i.test(UA) && !/Mobile/i.test(UA)) ? { name: "This tablet", icon: "phone", type: "Tablet" }
  : /Android|iPhone|iPod|Mobile/i.test(UA) ? { name: "This phone", icon: "phone", type: "Smartphone" }
  : { name: "This computer", icon: "computer", type: "Computer" };
const iconFor = type => ({ Computer: "computer", Smartphone: "phone", Tablet: "phone", TV: "tv", CastVideo: "tv", GameConsole: "tv", STB: "tv" }[type] || "speaker");

/* Spotify in this browser: Spotify's Web Playback SDK makes this page a Spotify speaker, in desktop
   and phone browsers alike. It needs Spotify Premium; without it, Spotify plays on another speaker. */
const Sdk = {
  player: null, deviceId: null, loading: null, failed: false,
  supported: typeof window.MediaKeys === "function",   // the SDK plays through the browser's media keys (EME)
  enabled() { return this.supported && !this.failed && store.get("sdk", true); },
  load() {
    if (!this.enabled() || this.loading) return this.loading;
    this.loading = new Promise(resolve => {
      const give = id => { if (!id) this.loading = null; resolve(id); };   // a failed start can be tried again
      const start = () => {
        this.player = new Spotify.Player({
          name: "Album Viewer",
          getOAuthToken: cb => api("/api/spotify/token").then(r => cb(r.access_token)).catch(() => {}),
          volume: 0.8,
        });
        this.player.addListener("ready", ({ device_id }) => { this.deviceId = device_id; give(device_id); });
        this.player.addListener("not_ready", () => { this.deviceId = null; });
        // Without Premium (or in a browser it can't run in) Spotify plays on another speaker instead.
        this.player.addListener("initialization_error", () => { this.failed = true; give(null); });
        this.player.addListener("account_error", () => { this.failed = true; store.set("sdk", false); give(null); });
        this.player.addListener("authentication_error", () => give(null));
        this.player.connect();
        setTimeout(() => give(this.deviceId), 8000);
      };
      if (window.Spotify?.Player) return start();
      window.onSpotifyWebPlaybackSDKReady = start;
      const s = document.createElement("script"); s.src = "https://sdk.scdn.co/spotify-player.js"; document.head.appendChild(s);
    });
    return this.loading;
  },
  stop() { try { this.player?.disconnect(); } catch {} this.player = null; this.deviceId = null; this.loading = null; },
  wake() { try { this.player?.activateElement?.(); } catch {} },
  async device() { return this.enabled() ? (await this.load()) || null : null; },
};

const Speakers = {
  chosen: null,   // { id, name }: a Spotify speaker picked during this visit ("sdk" is this browser)
  devices: [],    // Spotify's speakers, as last fetched
  retry: null,    // [album, index]: what to play once a speaker is picked
  sink: null,     // { label }: another output for this page's own music, where the browser lets a page pick one

  async fetch() {
    try { this.devices = (await api("/api/spotify/devices")).filter(d => d.id && !d.is_restricted); }
    catch { this.devices = []; }
    return this.devices;
  },
  /* Where Spotify should play: the speaker picked during this visit; else this screen (this browser,
     or this phone's Spotify app if it's the only phone online); else wherever Spotify is already
     playing. undefined lets the server wake the first speaker it finds. */
  async target() {
    if (this.chosen?.id === "sdk") { const id = await Sdk.device(); if (id) return id; this.chosen = null; }
    if (this.chosen) return this.chosen.id;
    const sdk = await Sdk.device();
    if (sdk) return sdk;
    const devs = await this.fetch();
    return this.mine()?.id || devs.find(d => d.is_active)?.id;
  },
  /* On a phone or tablet, its own Spotify app: the one speaker of its kind that's online. */
  mine() {
    if (HERE.type === "Computer") return null;
    const same = this.devices.filter(d => d.type === HERE.type);
    return same.length === 1 ? same[0] : null;
  },
  /* What the speaker button says: this screen, or the Spotify speaker it's playing on. */
  now() {
    if (Player.mode === "spotify") {
      const s = Player.sp || {};
      if (s.device_id && s.device_id === Sdk.deviceId) return { name: HERE.name, icon: HERE.icon, remote: false };
      if (s.device_id && s.device_id === this.mine()?.id) return { name: `Spotify app on ${HERE.name.toLowerCase()}`, icon: HERE.icon, remote: false };
      if (!s.device) return { name: "Spotify", icon: "speaker", remote: false };   // until Spotify says
      return { name: s.device, icon: iconFor(s.device_type), remote: true };
    }
    if (Player.mode === "youtube") return { name: HERE.name, icon: HERE.icon, remote: false };   // in YouTube's player, here
    return { name: this.sink?.label || HERE.name, icon: this.sink ? "speaker" : HERE.icon, remote: false };
  },
  paint() {
    const d = this.now();
    for (const [btn, label] of [[$("#pDevice"), $("#pDeviceName")], [$("#npDevice"), $("#npDeviceName")]]) {
      label.textContent = d.remote ? `Playing on ${d.name}` : d.name;
      btn.querySelector("use").setAttribute("href", "#i-" + d.icon);
      btn.classList.toggle("remote", d.remote);
    }
  },

  close() { reveal($("#deviceSheet"), false, 260); },
  async open({ retry } = {}) {
    this.retry = retry || null;
    const spotify = Player.mode === "spotify" || !!retry;
    $("#devRefresh").hidden = !spotify;
    $("#devPick").hidden = spotify || !navigator.mediaDevices?.selectAudioOutput;
    $("#devRefresh").parentElement.hidden = $("#devRefresh").hidden && $("#devPick").hidden;
    reveal($("#deviceSheet"), true);
    if (!spotify) return this.renderHere();
    $("#deviceList").innerHTML = '<div class="hint">Looking for speakers…</div>';
    $("#devHint").textContent = "";
    await this.fetch();
    this.renderSpotify();
  },
  row({ icon, name, sub, on }) {
    return `<button type="button" class="${on ? "on" : ""}"><svg class="ic"><use href="#i-${icon}"/></svg>` +
      `<span class="nm"><b>${esc(name)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span>` +
      (on ? '<svg class="tick"><use href="#i-check"/></svg>' : "") + "</button>";
  },
  /* Your own music plays in this page, through whatever this device plays sound through. */
  renderHere() {
    const yt = Player.mode === "youtube";
    $("#deviceList").innerHTML = this.row({ icon: this.sink && !yt ? "speaker" : HERE.icon, name: (!yt && this.sink?.label) || HERE.name, sub: yt ? "Playing in YouTube's player, here" : "Playing here", on: true });
    $("#deviceList button").onclick = () => this.close();
    $("#devPick").hidden = $("#devPick").hidden || yt;
    if (yt) {
      $("#devHint").textContent = "YouTube plays in its own player on this screen. To play it on another device, open it in YouTube Music there.";
      return;
    }
    $("#devHint").textContent = (HERE.type === "Computer"
      ? "Your music plays through this computer's sound output, which you change in its sound settings."
      : `Your music plays on ${HERE.name.toLowerCase()}. To hear it on Bluetooth headphones or a speaker, connect them to it.`)
      + (S.status?.spotify?.connected ? " Spotify albums can play on any of your Spotify speakers." : "");
  },
  renderSpotify() {
    const list = $("#deviceList"), cur = Player.mode === "spotify" ? Player.sp?.device_id : null;
    const items = [];
    const here = HERE.name.toLowerCase();
    if (Sdk.enabled()) items.push({ id: "sdk", icon: HERE.icon, name: HERE.name, sub: "Plays here, in this browser", on: !!cur && cur === Sdk.deviceId, said: `Playing on ${here}` });
    const mine = this.mine();
    if (mine) items.push({ id: mine.id, icon: HERE.icon, name: `Spotify app on ${here}`, sub: mine.name, on: mine.id === cur, type: mine.type, said: `Playing in the Spotify app on ${here}` });
    const others = this.devices.filter(d => d.id !== Sdk.deviceId && d !== mine).sort((a, b) => (b.is_active - a.is_active) || cmp(a.name, b.name));
    for (const d of others) items.push({ id: d.id, icon: iconFor(d.type), name: d.name, sub: { Smartphone: "Phone", CastAudio: "Speaker", CastVideo: "TV" }[d.type] || d.type, on: d.id === cur, type: d.type });
    list.innerHTML = items.length ? items.map(it => this.row(it)).join("") : '<div class="hint">No Spotify speakers are on right now.</div>';
    [...list.querySelectorAll("button")].forEach((b, i) => { b.onclick = () => this.choose(items[i]); });
    $("#devHint").textContent = HERE.type === "Computer" || items.length
      ? "Don't see a speaker? Open Spotify on it, then refresh."
      : `To play on ${HERE.name.toLowerCase()}, open the Spotify app on it, then refresh.`;
  },
  async choose(d) {
    haptic(6);
    this.chosen = { id: d.id, name: d.name };
    this.close();
    if (this.retry) { const [album, index] = this.retry; this.retry = null; return Player.playSpotify(album, index); }
    if (Player.mode !== "spotify") return;
    const id = d.id === "sdk" ? await Sdk.device() : d.id;
    if (!id) { this.chosen = null; return toast("Spotify can't play in this browser (it needs Spotify Premium). Pick another speaker.", 5000); }
    try {
      await api("/api/spotify/transfer", { method: "POST", body: { device_id: id } });
      if (Player.sp) Object.assign(Player.sp, { device_id: id, device: d.name, device_type: d.type });
      this.paint();
      toast(d.said || `Playing on ${d.name}`);
    } catch (e) { toast(e.message); }
    Player.pollSoon();
  },
  /* This page's own music on another output, in browsers that let a page choose (Firefox). */
  async pickOutput() {
    try {
      const out = await navigator.mediaDevices.selectAudioOutput();
      await audio.setSinkId(out.deviceId);
      this.sink = { label: out.label || "Another speaker" };
      this.close();
      this.paint();
    } catch (e) { if (!["NotAllowedError", "AbortError"].includes(e.name)) toast(e.message); }
  },
};
$("#devRefresh").onclick = async () => { $("#deviceList").innerHTML = '<div class="hint">Looking for speakers…</div>'; await Speakers.fetch(); Speakers.renderSpotify(); };
$("#devPick").onclick = () => Speakers.pickOutput();

/* Phones: drag a drawer (the speakers, the visualizer) down to put it away. It follows the finger; let
   go far enough, or with a flick, and it goes, otherwise it settles back. Pulling it up meets more and
   more friction. `from`: only a drag that starts there (a drawer whose insides scroll or take taps). */
function drawerDrag(panel, close, from = null) {
  let y0 = null, dy = 0, t0 = 0, id = null;
  panel.addEventListener("pointerdown", e => {
    if (e.pointerType !== "touch" || y0 !== null || panel.scrollTop > 0 || !matchMedia("(max-width: 860px)").matches) return;
    if (from && !e.target.closest(from)) return;
    y0 = e.clientY; dy = 0; t0 = performance.now(); id = e.pointerId;
  });
  panel.addEventListener("pointermove", e => {
    if (y0 === null || e.pointerId !== id) return;   // one finger only
    const d = e.clientY - y0;
    if (!panel.classList.contains("dragging")) {
      if (Math.abs(d) < 6) return;
      panel.classList.add("dragging");
      try { panel.setPointerCapture(id); } catch {}
    }
    dy = d > 0 ? d : -Math.pow(-d, 0.7);   // friction going up, not a wall
    panel.style.transform = `translateY(${dy}px)`;
  });
  const end = e => {
    if (y0 === null || e.pointerId !== id) return;
    const dragged = panel.classList.contains("dragging"), v = dy / Math.max(1, performance.now() - t0);
    y0 = null; panel.classList.remove("dragging"); panel.style.transform = "";
    if (dragged && dy > 0 && (dy > panel.offsetHeight * 0.3 || v > 0.11)) close();
  };
  panel.addEventListener("pointerup", end);
  panel.addEventListener("pointercancel", end);
}
drawerDrag($("#deviceSheet .panel"), () => Speakers.close());
drawerDrag($("#visSheet .panel"), () => VisSheet.close(), ".vis-top");

/* ======================================================== settings + status */

/* who is signed in: their name and picture, and whether they run this server */
function renderAccount() {
  const me = S.me;
  if (!me) return;
  $("#meName").textContent = me.name || me.email || "Signed in";
  $("#meDetail").textContent = [me.email, me.google ? "Google" : me.spotify_id ? "Spotify" : "", me.admin ? "runs this server" : ""]
    .filter(Boolean).join(" · ");
  if (me.picture) $("#meAvatar").src = me.picture; else $("#meAvatar").removeAttribute("src");
  $("#deleteRow").hidden = !!me.admin;   // the account that runs the server stays
}
$("#deleteAccount").onclick = async () => {
  if (!confirm("Delete your Album Viewer account? This deletes your account, your shelf and its order, and your Spotify and YouTube connections, everywhere. It can't be undone.")) return;
  try {
    await api("/api/me", { method: "DELETE" });
    if (Player.mode) Player.stop();
    await dataCache.clear();
    location.href = "/login";
  } catch (err) { toast(err.message, 5000); }
};

function renderEmpty() {
  const admin = S.me?.admin, sp = S.status?.spotify, yt = S.status?.youtube;
  const services = [sp?.configured && "Spotify", yt?.configured && "YouTube"].filter(Boolean).join(" or ") || "Spotify";
  $("#emptyText").textContent = admin
    ? `Load the demo shelf, connect ${services}, or add music to the server's music folder.`
    : `Connect ${services} to see your albums and playlists here` + (sp && !sp.configured && !yt?.configured ? " (once the owner sets Spotify up)." : ".");
  $("#demoLoadBtn").hidden = !admin;
  $("#emptySpotify").hidden = !sp?.configured || sp.connected;
  $("#emptyYouTube").hidden = !yt?.configured || yt.connected;
  $("#emptyFolder").hidden = S.vertical;   // on a phone, the Android app plays the phone's own music
}
$("#emptySpotify").onclick = () => (location.href = "/auth/spotify/login");
$("#emptyYouTube").onclick = () => (location.href = "/auth/youtube/login");
$("#emptyFolder").onclick = () => Device.choose();

/* ======================================================== music on this computer
   Albums from a folder on this computer, read in the browser by device.js (Chrome and Edge keep the
   folder between visits; other browsers open files for one visit). Nothing is uploaded: the server
   only keeps which of them are hidden and their place in the manual order. */

const Device = {
  mod: null, albums: [], details: new Map(), folder: null, permission: null, scanning: null, artUrls: [],
  lib() { return (this.mod ??= import("/device.js")); },
  keeps() { return typeof window.showDirectoryPicker === "function"; },
  /* its albums as they go on the shelf: hidden ones left off (unless shown), with their manual places */
  shelf() {
    const hidden = new Set(S.me?.device_hidden || []), showHidden = store.get("showHidden", false);
    const pos = new Map((S.orderIds || []).map((id, i) => [id, i]));
    return this.albums.map(a => ({ ...a, hidden: hidden.has(a.id), pos: pos.get(a.id) })).filter(a => showHidden || !a.hidden);
  },
  detail(id) {
    const a = this.albums.find(x => x.id === id);
    return a && { ...a, track_list: this.details.get(id) || [] };
  },
  apply(index, folder) {
    this.artUrls.forEach(u => URL.revokeObjectURL(u));
    this.artUrls = [];
    this.albums = (index?.albums || []).map(({ artBlob, ...a }) => {
      const art = artBlob ? URL.createObjectURL(artBlob) : null;
      if (art) this.artUrls.push(art);
      return { ...a, art };
    });
    this.details = new Map(Object.entries(index?.details || {}));
    this.folder = folder ?? index?.folder ?? null;
    S.fresh = null;
    applyAlbums(S.serverAlbums || [], true);
    renderDevice();
  },
  progress(done, total) {
    this.scanning = { done, total };
    const t = $("#scanToast");
    t.textContent = `Reading your music folder… ${done} of ${total} tracks`;
    reveal(t, true);
    renderDevice();
  },
  async run(job) {
    try { this.scanning = { done: 0, total: 0 }; renderDevice(); await job(); }
    catch (err) { if (err.name !== "AbortError") toast(err.message); }
    finally { this.scanning = null; reveal($("#scanToast"), false); renderDevice(); }
  },
  async restore() {
    if (!this.keeps()) return;
    const m = await this.lib(), r = await m.restore();
    if (!r) return;
    this.permission = r.permission;
    this.apply(r, r.folder);
    // Refresh a scan more than a day old, if the browser still lets us read the folder.
    if (r.permission === "granted" && Date.now() - (r.scannedAt || 0) > 24 * 3600e3) this.rescan(false);
  },
  choose() {
    if (!this.keeps()) return $("#devFiles").click();
    return this.run(async () => {
      const m = await this.lib();
      const index = await m.chooseFolder((d, n) => this.progress(d, n));
      this.permission = "granted";
      this.apply(index);
      toast(`${index.albums.length} albums from “${index.folder}”`);
    });
  },
  rescan(interactive = true) {
    return this.run(async () => {
      const m = await this.lib();
      if (this.permission !== "granted") {
        if (!interactive || !(await m.reconnect())) return;
        this.permission = "granted";
      }
      this.apply(await m.scanFolder((d, n) => this.progress(d, n)));
    });
  },
  async forget() {
    if (!confirm("Take this computer's music off the shelf? The files stay where they are.")) return;
    if (Player.album?.source === "device") Player.stop();
    await (await this.lib()).forget();
    this.permission = null;
    this.apply(null, null);
  },
  openFiles(files) {
    return this.run(async () => {
      const index = await (await this.lib()).openFiles(files, (d, n) => this.progress(d, n));
      this.permission = "granted";
      this.apply(index, `${files.length} files`);
    });
  },
  async url(track) {
    const m = await this.lib();
    if (this.permission === "prompt") {   // the browser forgot: asking needs this click
      if (!(await m.reconnect())) throw new Error("Album Viewer needs your permission to read the music folder");
      this.permission = "granted";
    }
    return m.trackUrl(track);
  },
};
$("#devFiles").onchange = e => { if (e.target.files.length) Device.openFiles([...e.target.files]); e.target.value = ""; };
if ("webkitdirectory" in document.createElement("input")) $("#devFiles").setAttribute("webkitdirectory", "");

function renderDevice() {
  const st = $("#devStatus"), btns = $("#devButtons");
  if (!st) return;
  const n = Device.albums.length, sc = Device.scanning;
  btns.innerHTML = "";
  const add = (label, fn, primary) => {
    const b = document.createElement("button");
    b.className = primary ? "primary" : "ghost"; b.textContent = label; b.onclick = fn; b.disabled = !!sc;
    btns.appendChild(b);
  };
  if (sc) st.textContent = sc.total ? `Reading… ${sc.done} of ${sc.total} tracks` : "Looking through the folder…";
  else if (Device.folder) st.textContent = `${n} album${n === 1 ? "" : "s"} from “${Device.folder}”` +
    (Device.permission === "prompt" ? ". Your browser will ask again before it plays them." : ". Nothing is uploaded.");
  else st.textContent = Device.keeps()
    ? "Play the music in a folder on this computer. Nothing is uploaded; your browser keeps the folder for next time."
    : "Open a music folder to play it here. This browser can't keep it for next time, so open it again on your next visit.";
  if (Device.folder && Device.keeps()) {
    add("Rescan", () => Device.rescan());
    add("Choose another folder", () => Device.choose());
    add("Forget", () => Device.forget());
  } else add(Device.keeps() ? "Choose a folder" : "Open a folder", () => Device.choose(), true);
}

function openSettings() {
  reveal($("#settingsSheet"), true);
  renderAccount();
  renderDevice();
  $("#showHidden").checked = store.get("showHidden", false);
  $("#spineNames").checked = store.get("spineNames", true);
  $("#glowToggle").checked = store.get("glow", true);
  $("#sdkToggle").checked = Sdk.supported && store.get("sdk", true);
  $("#shape").value = store.get("shape", "bar");
  refreshStatus();
}
window.openSettings = openSettings;

function renderStatus(st) {
  const sp = st.spotify, lib = st.library || {}, demo = st.demo;
  const spBtns = $("#spButtons"); spBtns.innerHTML = "";
  $("#spAdd").hidden = !sp.connected; $("#sdkRow").hidden = !sp.connected || !Sdk.supported;
  $("#spFriends").hidden = !(st.admin && sp.configured);   // Spotify lets in only the people the admin adds
  if (!sp.configured) {
    $("#spStatus").innerHTML = st.admin
      ? `Not set up. Create an app at developer.spotify.com, add the redirect URI <code>${esc(sp.redirect_uri)}</code>, then set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET and restart.`
      : "Spotify isn't set up on this server yet.";
  } else if (!sp.connected) {
    $("#spStatus").textContent = "Not connected. Your saved albums and playlists come onto your shelf.";
    spBtns.innerHTML = `<button class="primary" onclick="location.href='/auth/spotify/login'">Connect Spotify</button>`;
  } else {
    const mine = S.albums.filter(a => a.source === "spotify"), lists = mine.filter(a => a.kind === "playlist").length;
    $("#spStatus").textContent = sp.syncing ? `Syncing… ${sp.albums} albums and playlists` :
      `Connected · ${mine.length - lists} albums · ${lists} playlists` + (sp.error ? ` · last sync error: ${sp.error}` : "");
    spBtns.innerHTML = `<button class="ghost" id="spSync">Sync again</button><button class="ghost" id="spOff">Disconnect</button>`;
    $("#spSync").onclick = () => api("/api/spotify/sync", { method: "POST" }).then(watchStatus);
    $("#spOff").onclick = async () => { if (confirm("Disconnect Spotify and take its albums and playlists off your shelf?")) { await api("/api/spotify/disconnect", { method: "POST" }); loadAlbums(); refreshStatus(); } };
  }
  renderYouTube(st.youtube || {});
  // The server's music folder and the demo shelf are looked after by whoever runs the server.
  $("#libSec").hidden = !st.admin; $("#demoSec").hidden = !st.admin;
  if (st.admin) $("#libStatus").textContent = lib.error ? lib.error :
    lib.scanning ? `${lib.phase}… ${lib.phase === "finding artwork" ? `${lib.art_done}/${lib.art_total}` : `${lib.files} files`}` :
    `${lib.albums} albums from ${lib.files} files in ${st.music_dir}` + (lib.last_scan ? ` · scanned ${new Date(lib.last_scan * 1000).toLocaleString()}` : "");

  const dBtns = $("#demoButtons");
  if (demo.loading) { $("#demoStatus").textContent = `Loading… ${demo.albums} of ${demo.total} albums`; dBtns.innerHTML = ""; }
  else if (demo.albums) {
    $("#demoStatus").textContent = `${demo.albums} albums from the iTunes catalogue. Each track plays a 30-second preview on this screen.`;
    dBtns.innerHTML = `<button class="ghost" id="demoRemove">Remove demo shelf</button>`;
    $("#demoRemove").onclick = async () => {
      if (Player.album?.source === "demo") Player.stop();
      if (S.byId.get(S.openId)?.source === "demo") S.openId = null;
      await api("/api/demo", { method: "DELETE" }); await loadAlbums(); refreshStatus();
    };
  } else {
    $("#demoStatus").textContent = (demo.error ? `Last attempt failed: ${demo.error}. ` : "") +
      `Fills the shelf with ${demo.total} well-known albums and their 30-second previews, so you can try Album Viewer without an account.`;
    dBtns.innerHTML = `<button class="ghost" id="demoLoad2">Load demo shelf</button>`;
    $("#demoLoad2").onclick = loadDemo;
  }

  const yt = st.youtube || {};
  const busy = lib.scanning || sp.syncing || demo.loading || yt.syncing;
  const t = $("#scanToast");
  reveal(t, busy);
  if (busy) t.textContent = demo.loading ? `Demo shelf: ${demo.albums} of ${demo.total} albums` :
    lib.scanning ? `Library: ${lib.phase}${lib.art_total ? ` ${lib.art_done}/${lib.art_total}` : ""}` :
    sp.syncing ? `Spotify: syncing ${sp.albums} albums` : `YouTube: bringing in ${yt.albums} playlists`;
}

/* YouTube in Settings: connect it, and add albums, playlists and songs by search or link. */
function renderYouTube(yt) {
  $("#ytSec").hidden = !yt.configured;
  if (!yt.configured) return;
  const btns = $("#ytButtons"); btns.innerHTML = "";
  $("#ytAdd").hidden = !yt.connected;
  $("#ytWarn").hidden = !!yt.connected;
  $("#ytHost").textContent = location.host;
  if (!yt.connected) {
    $("#ytStatus").textContent = "Not connected. Your YouTube playlists, including the ones you made in YouTube Music, and your liked music come onto your shelf.";
    btns.innerHTML = `<button class="primary" id="ytOn">Connect YouTube</button>`;
    $("#ytOn").onclick = () => (location.href = "/auth/youtube/login");
    return;
  }
  const mine = S.albums.filter(a => a.source === "youtube").length;
  $("#ytStatus").textContent = yt.syncing ? `Bringing in your playlists… ${yt.albums}` :
    `Connected${yt.channel ? ` as ${yt.channel}` : ""} · ${mine} on your shelf` + (yt.error ? ` · last sync: ${yt.error}` : "");
  btns.innerHTML = `<button class="ghost" id="ytSync">Sync again</button><button class="ghost" id="ytOff">Disconnect</button>`;
  $("#ytSync").onclick = () => api("/api/youtube/sync", { method: "POST" }).then(watchStatus);
  $("#ytOff").onclick = async () => {
    if (!confirm("Disconnect YouTube? Album Viewer gives back its access to your YouTube and takes everything from YouTube off your shelf.")) return;
    if (Player.mode === "youtube") Player.stop();
    await api("/api/youtube/disconnect", { method: "POST" });
    loadAlbums(); refreshStatus();
  };
}

const ytLink = q => /youtu\.?be|youtube\.com|[?&](list|v)=/i.test(q) || /^[\w-]{11}$/.test(q);
let ytFound = [];
$("#ytForm").onsubmit = async e => {
  e.preventDefault();
  const q = $("#ytQuery").value.trim(), out = $("#ytResults");
  if (!q) return;
  if (ytLink(q)) {   // a link: straight onto the shelf
    try { const a = await api("/api/youtube/add", { method: "POST", body: { link: q } }); $("#ytQuery").value = ""; out.innerHTML = ""; toast(`Added ${a.title}`); loadAlbums(); }
    catch (err) { toast(err.message, 5000); }
    return;
  }
  out.innerHTML = '<li class="hint">Looking on YouTube…</li>';
  try { ytFound = await api(`/api/youtube/search?q=${encodeURIComponent(q)}`); }
  catch (err) { out.innerHTML = ""; return toast(err.message, 5000); }
  const kinds = { album: "Album", playlist: "Playlist", song: "Song" };
  out.innerHTML = ytFound.length ? ytFound.map((r, i) =>
    `<li><img alt="" src="${esc(r.art || "")}"${r.art ? "" : " hidden"}><span class="nm"><b>${esc(r.title)}</b><small>${kinds[r.kind]} · ${esc(r.artist)}</small></span>` +
    `<button class="ghost" type="button" data-i="${i}">Add</button></li>`).join("") : '<li class="hint">Nothing found. Try the artist and album name, or paste a link.</li>';
};
$("#ytResults").addEventListener("click", async e => {
  const b = e.target.closest("button[data-i]"); if (!b) return;
  const r = ytFound[+b.dataset.i];
  b.disabled = true;
  try { await api("/api/youtube/add", { method: "POST", body: { id: r.id, kind: r.kind } }); b.textContent = "Added"; loadAlbums(); }
  catch (err) { b.disabled = false; toast(err.message, 5000); }
});

async function refreshStatus() {
  try { S.status = await api("/api/status"); renderStatus(S.status); renderEmpty(); return S.status; } catch { return null; }
}

let watchT = null;
function watchStatus() {
  if (watchT) return;
  let wasBusy = true, ticks = 0;
  watchT = setInterval(async () => {
    const st = await refreshStatus(); if (!st) return;
    const busy = st.library?.scanning || st.spotify.syncing || st.demo.loading || st.youtube?.syncing;
    if (++ticks % 3 === 0 && busy) loadAlbums();   // show progress on the shelf while loading
    if (!busy && wasBusy) { clearInterval(watchT); watchT = null; loadAlbums(); }
    wasBusy = busy;
  }, 1500);
}

async function loadDemo() {
  try { await api("/api/demo/load", { method: "POST" }); toast("Loading the demo shelf…"); watchStatus(); refreshStatus(); }
  catch (e) { toast(e.message); }
}
$("#demoLoadBtn").onclick = loadDemo;

$("#settingsBtn").onclick = openSettings;
// Signing out also forgets this device's saved shelf and covers.
$('form[action="/logout"]')?.addEventListener("submit", async e => { e.preventDefault(); await dataCache.clear(); e.target.submit(); });
$("#rescanBtn").onclick = () => api("/api/library/rescan", { method: "POST" }).then(watchStatus);
$("#refetchBtn").onclick = () => { if (confirm("Look up artwork again for every local album? Albums with embedded or folder art keep it.")) api("/api/library/rescan?force_art=true", { method: "POST" }).then(watchStatus); };
$("#spAddBtn").onclick = async () => {
  try { const a = await api("/api/spotify/add", { method: "POST", body: { link: $("#spLink").value } }); $("#spLink").value = ""; toast(`Added ${a.title}`); loadAlbums(); }
  catch (e) { toast(e.message); }
};
$("#sdkToggle").onchange = e => {
  store.set("sdk", e.target.checked); Sdk.failed = false;
  if (e.target.checked) Sdk.load(); else { Sdk.stop(); if (Speakers.chosen?.id === "sdk") Speakers.chosen = null; }
};
$("#showHidden").onchange = e => { store.set("showHidden", e.target.checked); loadAlbums().then(() => applyAlbums(S.serverAlbums || [], false)); };
$("#spineNames").onchange = e => { store.set("spineNames", e.target.checked); render(); };
$("#glowToggle").onchange = e => { store.set("glow", e.target.checked); setGlow(); };
$("#shape").onchange = e => { store.set("shape", e.target.value); render(); };

/* ======================================================== top bar */

function setSource(src) {
  S.source = src; store.set("source", src);
  $$("#sourceSeg button").forEach(x => x.classList.toggle("on", x.dataset.source === src));
}
$$("#sourceSeg button").forEach(b => { b.onclick = () => { setSource(b.dataset.source); render(); }; });
setSource(S.source);
$("#sort").value = S.sort;
$("#sort").onchange = e => { S.sort = e.target.value; store.set("sort", S.sort); render(); };
let searchT;
$("#search").oninput = e => { clearTimeout(searchT); searchT = setTimeout(() => { S.search = e.target.value; render(); }, 120); };

function closeSheets() { $$(".sheet").forEach(s => (s.id === "albumSheet" ? closeAlbum() : s.id === "deviceSheet" ? Speakers.close() : s.id === "visSheet" ? VisSheet.close() : reveal(s, false))); }
document.addEventListener("click", e => { if (e.target.closest("[data-close]")) closeSheets(); });
document.addEventListener("keydown", e => {
  if (e.key === "Escape") { if ($$(".sheet").some(s => s.classList.contains("in"))) closeSheets(); else NP.close(); }
  if (e.key === " " && !e.target.matches("input,select,textarea,button")) { e.preventDefault(); Player.toggle(); }
});

/* ======================================================== wall mode (kiosk) */

let wakeLock = null, peekT;
async function setWall(on) {
  document.body.classList.toggle("wallmode", on);
  store.set("wall", on);
  if (on) {
    try { await document.documentElement.requestFullscreen?.({ navigationUI: "hide" }); } catch {}
    try { wakeLock = await navigator.wakeLock?.request("screen"); } catch {}
    peek();
  } else {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    wakeLock?.release?.().catch?.(() => {}); wakeLock = null;
  }
  setTimeout(render, 300);
}
function peek() {
  if (!document.body.classList.contains("wallmode")) return;
  document.body.classList.add("peek");
  clearTimeout(peekT); peekT = setTimeout(() => document.body.classList.remove("peek"), 5000);
}
$("#wallBtn").onclick = () => setWall(!document.body.classList.contains("wallmode"));
$("#room").addEventListener("click", e => { if (!e.target.closest(".spine")) peek(); });
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && document.body.classList.contains("wallmode")) setWall(false); });
document.addEventListener("visibilitychange", async () => {
  Vis.apply();   // hidden: nothing drawn, measured or listened to
  if (!document.hidden) {
    if (document.body.classList.contains("wallmode") && !wakeLock) { try { wakeLock = await navigator.wakeLock?.request("screen"); } catch {} }
    if (Player.mode === "spotify") Player.poll();
  }
});

let lastSize = "";
new ResizeObserver(() => {
  const size = `${$("#room").clientWidth}x${$("#room").clientHeight}`;
  if (size !== lastSize) { lastSize = size; render(); }
}).observe($("#room"));

/* ======================================================== boot */

(async function boot() {
  if (history.state?.np) history.replaceState(null, "");   // a reload starts with the player put away
  const params = new URLSearchParams(location.search);
  if (params.get("spotify") === "connected") toast("Spotify connected — syncing your albums");
  if (params.get("spotify_error")) toast("Spotify: " + params.get("spotify_error"), 6000);
  if (params.get("youtube") === "connected") toast("YouTube connected — bringing in your playlists");
  if (params.get("youtube_error")) toast("YouTube: " + params.get("youtube_error"), 6000);
  if (params.toString()) history.replaceState(null, "", "/");

  const me = api("/api/me").then(me => { S.me = me; renderAccount(); renderEmpty(); }).catch(() => {});
  const order = api("/api/order").then(o => { S.orderIds = o.ids; }).catch(() => {});
  await loadAlbums();
  Promise.all([me, order]).then(() => Device.restore()).catch(() => {});   // this computer's music, if a folder was chosen
  const st = await refreshStatus();
  if (st && (st.library?.scanning || st.spotify.syncing || st.demo.loading || st.youtube?.syncing || params.get("spotify") || params.get("youtube"))) watchStatus();
  if (st?.spotify.connected) {
    if (Sdk.enabled()) Sdk.load();
    try {   // pick up whatever is already playing on Spotify
      const s = await api("/api/spotify/state");
      if (s && s.track) { Player.mode = "spotify"; Player.startPolling(); }
    } catch {}
  }
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
})();
