// Store screenshots of Album Viewer at full resolution, from a local server with the demo shelf.
//   AV_SESSION=<a session token> node android/store/shoot.mjs [http://localhost:8000]
// Drives Microsoft Edge (headless) over the DevTools protocol: Node 22's WebSocket, no packages.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.argv[2] || "http://localhost:8000";
const TOKEN = process.env.AV_SESSION;
if (!TOKEN) throw new Error("Set AV_SESSION to a session token for the local server");
const OUT = join(dirname(fileURLToPath(import.meta.url)), "screenshots");
const EDGE = process.env.EDGE || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const PORT = 9333;
const ANDROID_PHONE = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";
const ANDROID_TABLET = "Mozilla/5.0 (Linux; Android 15; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";

const sleep = ms => new Promise(r => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });
const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--mute-audio", "--autoplay-policy=no-user-gesture-required", `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${join(tmpdir(), "av-shoot")}`, "about:blank"], { stdio: "ignore" });

let target;
for (let i = 0; i < 50 && !target; i++) {
  await sleep(200);
  try { target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })).json(); } catch {}
}
if (!target) throw new Error("Edge didn't start");
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener("open", r, { once: true }));
let id = 0;
const pending = new Map(), waiters = [];
ws.addEventListener("message", e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method) for (const w of waiters.splice(0)) w(m);
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const n = ++id;
  pending.set(n, m => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  ws.send(JSON.stringify({ id: n, method, params }));
});
const loaded = () => new Promise(r => { const w = m => (m.method === "Page.loadEventFired" ? r() : waiters.push(w)); waiters.push(w); });
const run = async js => (await send("Runtime.evaluate", { expression: `(async () => { ${js} })()`, awaitPromise: true, returnByValue: true })).result?.value;

await send("Page.enable");
await send("Network.enable");
await send("Network.setCookie", { name: "av_session", value: TOKEN, url: BASE });

async function shot(name, { width, height, scale, ua, mobile }, setup) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile });
  await send("Emulation.setUserAgentOverride", { userAgent: ua });
  await send("Emulation.setTouchEmulationEnabled", { enabled: mobile, maxTouchPoints: mobile ? 5 : 0 });
  const done = loaded();
  await send("Page.navigate", { url: BASE + "/" });
  await done;
  await sleep(2500);
  await run(setup);
  await sleep(2600);   // covers, the record coming out, the light around the sleeve
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, name), Buffer.from(data, "base64"));
  console.log("wrote", name);
}

// the shelf, with one album out and playing (its record out of the sleeve, the player bar below)
const open = id => `setSource("demo"); render(); await new Promise(r => setTimeout(r, 400)); const a = await detail("${id}"); setOpen(a.id); await Player.playAlbum(a, 0);`;
const play = (id, track = 0) => `const a = await detail("${id}"); setOpen(a.id); await Player.playAlbum(a, ${track}); await new Promise(r => setTimeout(r, 300)); NP.open();`;
const phone = { width: 360, height: 640, scale: 3, ua: ANDROID_PHONE, mobile: true };          // 1080 × 1920
const tablet = { width: 1280, height: 720, scale: 1.5, ua: ANDROID_TABLET, mobile: true };      // 1920 × 1080: Play wants 16:9

await shot("phone-1-shelf.png", phone, open("demo-617154241"));
await shot("phone-2-player.png", phone, play("demo-158571524"));
await shot("tablet-1-shelf.png", tablet, open("demo-1440764608"));
await shot("tablet-2-player.png", tablet, play("demo-1440764608", 2));
ws.close();
edge.kill();
