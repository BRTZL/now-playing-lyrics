import { afterAll, beforeAll, expect, it } from "vitest";
import { fakeSpotify, playing } from "./fake-spotify.ts";
import { startWorker } from "./start-worker.ts";

const FAKE = 8793, PORT = 8794, base = `http://127.0.0.1:${PORT}`;
const { state, close } = fakeSpotify(FAKE);
const device = { is_restricted: false, supports_volume: true, volume_percent: 50 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let stop: () => Promise<void>;
let phone = "";

beforeAll(async () => {
  state.current = playing({ device });
  stop = await startWorker(PORT, FAKE);
}, 40_000);
afterAll(async () => {
  await stop();
  close();
});

const cookieOf = (res: Response, name: string) =>
  res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(";")[0] ?? "";
const now = (cookie = "") => fetch(`${base}/api/now`, { headers: { Cookie: cookie } }).then((r) => r.json() as Promise<any>);
const post = (path: string, cookie = "", body?: unknown, origin = base) =>
  fetch(`${base}${path}`, { method: "POST", headers: { Cookie: cookie, Origin: origin }, body: body ? JSON.stringify(body) : undefined });
const control = (cookie: string, body: unknown) => post("/api/control", cookie, body).then((r) => r.json() as Promise<any>);

async function login(pair = "") {
  const res = await fetch(`${base}/login${pair && `?pair=${pair}`}`, { redirect: "manual" });
  const oauth = new URL(res.headers.get("Location")!).searchParams.get("state");
  return fetch(`${base}/callback?code=good&state=${oauth}`, { redirect: "manual", headers: { Cookie: cookieOf(res, "spotify_state") } });
}

const signIn = async () => {
  const res = await login();
  expect(res.headers.getSetCookie().find((c) => c.startsWith("device="))).toMatch(/HttpOnly; SameSite=Strict/);
  return cookieOf(res, "device");
};

it("shows nothing and obeys nobody without an approved screen", async () => {
  phone = await signIn();
  expect(await now(phone)).toMatchObject({ track: { title: "Kuzu Kuzu" }, remote: { restricted: false, volume: 50 } });
  expect((await fetch(`${base}/api/lyrics?id=kuzu`, { headers: { Cookie: phone } })).status).toBe(200);
  for (const cookie of ["", "device=", "device=guess", `device=${"a".repeat(32)}`]) {
    expect(await now(cookie)).toEqual({ status: "disconnected", reason: "new" });
    expect(await control(cookie, { action: "next" })).toEqual({ result: "signed-out" });
    // Even lyrics that are already stored, because they give the song away.
    expect((await fetch(`${base}/api/lyrics?id=kuzu`, { headers: { Cookie: cookie } })).status).toBe(409);
    await post("/api/disconnect", cookie);
  }
  for (const path of ["/api/control", "/api/sign-out", "/api/disconnect", "/api/pair", "/api/pair/approve"]) {
    expect((await post(path, phone, { action: "next" }, "https://evil.example.com")).status).toBe(403);
  }
  expect((await fetch(`${base}/api/control`, { headers: { Cookie: phone } })).status).toBe(404);
  expect((await post("/api/control", phone, { action: "volume", volume: 500 })).status).toBe(400);
  expect((await now(phone)).status).toBe("track");
  expect(state.commands).toEqual([]);
}, 25_000);

it("runs each command and shows its effect at once", async () => {
  state.onCommand = (command, query) => {
    if (command === "next") state.current = playing({ device }, { id: "two", name: "Second" });
    if (command === "volume") state.current = playing({ device: { ...device, volume_percent: Number(query.get("volume_percent")) } });
    if (command === "pause") state.current = playing({ device, is_playing: false });
  };
  await now(phone);
  expect(await control(phone, { action: "next" })).toEqual({ result: "ok" });
  expect((await now(phone)).track.title).toBe("Second");
  await control(phone, { action: "volume", volume: 30 });
  expect((await now(phone)).remote.volume).toBe(30);
  await control(phone, { action: "pause" });
  expect((await now(phone)).playing).toBe(false);
  expect(state.commands).toEqual(["POST next", "PUT volume?volume_percent=30", "PUT pause"]);
});

it("repeats a command only when Spotify rejected the token", async () => {
  state.commands = [];
  state.expireAccess();
  expect(await control(phone, { action: "previous" })).toEqual({ result: "ok" });
  expect(state.commands).toEqual(["POST previous"]);
  for (const [status, result] of [[502, "failed"], [403, "refused"], [404, "no-device"]] as const) {
    state.commands = [];
    state.failCommand = status;
    expect(await control(phone, { action: "next" })).toEqual({ result });
    expect(state.commands).toHaveLength(1);
  }
  state.failCommand = null;
});

async function startScreen() {
  const started = await post("/api/pair");
  const { url, check } = (await started.json()) as { url: string; check: string };
  const secret = cookieOf(started, "pairing");
  const claim = async (cookie = secret) => {
    const res = await post("/api/pair/claim", cookie);
    return { state: ((await res.json()) as any).state, device: cookieOf(res, "device") };
  };
  const id = new URL(url).searchParams.get("c")!;
  const approve = (cookie = "") => post(`/api/pair/approve?c=${id}`, cookie).then((r) => r.json() as Promise<any>);
  return { id, url, check, claim, approve };
}

it("signs in a second screen only after the owner approves it", async () => {
  const car = await startScreen();
  expect(car.check).toMatch(/^\d{4}$/);
  expect(await car.claim()).toEqual({ state: "waiting", device: "" });
  expect(await car.approve()).toEqual({ result: "signed-out" });
  expect((await car.claim()).state).toBe("waiting");

  // A phone that is not signed in yet does so and lands back on the approval page.
  expect((await login(car.id)).headers.get("Location")).toBe(car.url);
  expect(await (await fetch(`${base}/api/pair?c=${car.id}`, { headers: { Cookie: phone } })).json()).toEqual({ check: car.check, signedIn: true });
  expect(await car.approve(phone)).toEqual({ result: "ok" });

  expect((await car.claim(`pairing=${car.id}`)).state).toBe("expired");
  const claimed = await car.claim();
  expect(claimed.state).toBe("ok");
  expect((await car.claim()).state).toBe("expired");
  await sleep(700);
  state.commands = [];
  expect(await control(claimed.device, { action: "play" })).toEqual({ result: "ok" });
  expect(state.commands).toEqual(["PUT play"]);

  // Signing out one screen leaves the others alone.
  await post("/api/sign-out", claimed.device);
  expect((await now(claimed.device)).status).toBe("disconnected");
  expect((await now(phone)).status).toBe("track");
});

it("disconnecting signs out every screen and forgets the login", async () => {
  const second = await signIn();
  const late = await startScreen();
  expect(await late.approve(phone)).toEqual({ result: "ok" });

  // A token refresh that is still running must not bring the login back.
  state.expireAccess();
  state.slowRefreshMs = 1200;
  await sleep(3100);
  const pending = now(phone);
  await sleep(300);
  const res = await post("/api/disconnect", phone);
  expect(res.headers.get("Set-Cookie")).toMatch(/^device=;.*Max-Age=0/);
  await pending;
  state.slowRefreshMs = 150;

  for (const cookie of [phone, second]) expect(await now(cookie)).toEqual({ status: "disconnected", reason: "new" });
  expect(await late.claim()).toEqual({ state: "expired", device: "" });

  // The page is as new, so any account the app allows may take it.
  state.user = "second";
  state.others.second = playing({ device }, { id: "theirs", name: "Their Song" });
  expect(await now(await signIn())).toMatchObject({ track: { title: "Their Song" } });
  expect(await now(phone)).toEqual({ status: "disconnected", reason: "new" });
}, 15_000);
