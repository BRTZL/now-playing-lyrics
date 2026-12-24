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

it("keeps old logins working without controls, then gains them on a new login", async () => {
  state.scope = "user-read-currently-playing";
  await login();
  await now();
  expect(state.paths.at(-1)).toBe("/v1/me/player/currently-playing");
  state.scope = "user-read-currently-playing user-read-playback-state user-modify-playback-state";
  const res = await login();
  phone = cookieOf(res, "device");
  expect(res.headers.getSetCookie().find((c) => c.startsWith("device="))).toMatch(/HttpOnly; SameSite=Strict/);
  expect(await now(phone)).toMatchObject({ unlocked: true, remote: { restricted: false, volume: 50 } });
  expect(state.paths.at(-1)).toBe("/v1/me/player");
});

it("lets strangers watch but not control", async () => {
  expect(await now()).toMatchObject({ status: "track", unlocked: false });
  for (const cookie of ["", "device=", "device=guess"]) {
    expect(await control(cookie, { action: "next" })).toEqual({ result: "locked" });
  }
  expect((await post("/api/control", phone, { action: "next" }, "https://evil.example.com")).status).toBe(403);
  expect((await fetch(`${base}/api/control`, { headers: { Cookie: phone } })).status).toBe(404);
  expect((await post("/api/control", phone, { action: "volume", volume: 500 })).status).toBe(400);
  expect(state.commands).toEqual([]);
});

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

it("unlocks a second screen only after the owner approves it", async () => {
  const started = await post("/api/pair");
  const { url, check } = (await started.json()) as { url: string; check: string };
  const car = cookieOf(started, "pairing");
  const id = new URL(url).searchParams.get("c")!;
  const claim = async (cookie: string) => {
    const res = await post("/api/pair/claim", cookie);
    return { state: ((await res.json()) as any).state, device: cookieOf(res, "device") };
  };
  expect(check).toMatch(/^\d{4}$/);
  expect(await claim(car)).toEqual({ state: "waiting", device: "" });
  expect(await (await post(`/api/pair/approve?c=${id}`)).json()).toEqual({ result: "locked" });
  expect((await claim(car)).state).toBe("waiting");

  // A phone that is not known yet signs in and lands back on the approval page.
  expect((await login(id)).headers.get("Location")).toBe(url);
  expect(await (await fetch(`${base}/api/pair?c=${id}`, { headers: { Cookie: phone } })).json()).toEqual({ check, unlocked: true });
  expect(await (await post(`/api/pair/approve?c=${id}`, phone)).json()).toEqual({ result: "ok" });

  expect((await claim(`pairing=${id}`)).state).toBe("expired");
  const claimed = await claim(car);
  expect(claimed.state).toBe("ok");
  expect((await claim(car)).state).toBe("expired");
  await sleep(700);
  expect(await control(claimed.device, { action: "play" })).toEqual({ result: "ok" });
  expect(await (await post("/api/pair/approve?c=nope", phone)).json()).toEqual({ result: "expired" });
});

it("does not let a wrong Spotify account unlock anything", async () => {
  state.user = "stranger";
  const res = await login();
  expect(res.headers.get("Location")).toBe(`${base}/?connect=wrong-account`);
  expect(cookieOf(res, "device")).toBe("");
  state.user = "owner";
});
