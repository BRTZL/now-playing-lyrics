import { afterAll, beforeAll, expect, it } from "vitest";
import { fakeSpotify, playing } from "./fake-spotify.ts";
import { startWorker } from "./start-worker.ts";

const FAKE = 8791, PORT = 8792, base = `http://127.0.0.1:${PORT}`;
const { state, close } = fakeSpotify(FAKE);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let stop: () => Promise<void>;

beforeAll(async () => {
  stop = await startWorker(PORT, FAKE);
}, 40_000);

afterAll(async () => {
  await stop();
  close();
});

let session = "";
const now = (q = "", cookie = session) => fetch(`${base}/api/now${q}`, { headers: { Cookie: cookie } }).then((r) => r.json() as Promise<any>);
const lyrics = (id: string, cookie = session) => fetch(`${base}/api/lyrics?id=${id}`, { headers: { Cookie: cookie } });
async function connect(code = "good") {
  const login = await fetch(`${base}/login`, { redirect: "manual" });
  const authorize = new URL(login.headers.get("Location")!);
  const res = await fetch(`${base}/callback?code=${code}&state=${authorize.searchParams.get("state")}`, {
    redirect: "manual", headers: { Cookie: login.headers.get("Set-Cookie")!.split(";")[0]! },
  });
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith("device="))?.split(";")[0] ?? "";
  return { authorize, location: res.headers.get("Location"), cookie };
}

it("starts signed out and rejects forged, failed or not-added logins", async () => {
  expect(await now()).toEqual({ status: "disconnected", reason: "new" });
  const forged = await fetch(`${base}/callback?code=good&state=x`, { redirect: "manual" });
  expect(forged.headers.get("Location")).toBe(`${base}/?connect=failed`);
  expect(await connect("bad")).toMatchObject({ location: `${base}/?connect=failed`, cookie: "" });
  state.allowed = false;
  expect(await connect()).toMatchObject({ location: `${base}/?connect=not-allowed`, cookie: "" });
  state.allowed = true;
});

it("signs in and keeps the session in the browser", async () => {
  const { authorize, location, cookie } = await connect();
  expect(authorize.searchParams.get("redirect_uri")).toBe(`${base}/callback`);
  expect(location).toBe(`${base}/`);
  session = cookie;
  expect(await now()).toEqual({ status: "idle" });
  expect(await now("", "")).toMatchObject({ status: "disconnected" });
});

it("belongs to the first account, so no other can sign in", async () => {
  state.user = "stranger";
  expect(await connect()).toMatchObject({ location: `${base}/?connect=wrong-account`, cookie: "" });
  state.user = "first";
  expect(await now()).toEqual({ status: "idle" });
});

it("shares one Spotify call between tabs and moves the position forward", async () => {
  await sleep(8100);
  state.current = playing();
  const polls = state.polls;
  const all = await Promise.all(Array.from({ length: 8 }, () => now()));
  expect(state.polls - polls).toBe(1);
  expect(all[0]).toMatchObject({ status: "track", playing: true, track: { title: "Kuzu Kuzu" } });
  await sleep(1000);
  const later = await now();
  expect(later.progressMs - all[0].progressMs).toBeGreaterThan(900);
  expect(state.polls - polls).toBe(1);
}, 15_000);

it("finds real synced lyrics, only for the current song", async () => {
  expect((await lyrics("other")).status).toBe(409);
  expect((await lyrics("kuzu", "")).status).toBe(409);
  const found: any = await (await lyrics("kuzu")).json();
  expect(found.kind).toBe("synced");
  expect(found.lines.some((l: any) => l.words)).toBe(false);
  expect(found.lines.length).toBeGreaterThan(20);
}, 25_000);

it("refreshes once after a 401 and survives token rotation", async () => {
  for (let i = 0; i < 2; i++) {
    await sleep(3100);
    state.expireAccess();
    const refreshes = state.refreshes;
    const all = await Promise.all([now(), now(), now()]);
    expect(all.every((n) => n.status === "track")).toBe(true);
    expect(state.refreshes - refreshes).toBe(1);
  }
  expect(state.reused).toBe(0);
}, 15_000);

it("backs off on 429 and stops on quota", async () => {
  await sleep(3100);
  state.failNext = { status: 429, headers: { "Retry-After": "2" } };
  expect(await now()).toMatchObject({ status: "unavailable", retryInMs: 2000 });
  const polls = state.polls;
  expect((await now()).status).toBe("unavailable");
  expect(state.polls).toBe(polls);
  await sleep(2100);
  state.failNext = { status: 429, body: '{"error":{"reason":"QUOTA_EXCEEDED"}}' };
  expect(await now()).toMatchObject({ status: "quota" });
  expect(await now("?retry=1")).toMatchObject({ status: "quota" });
  expect(state.polls).toBe(polls + 1);
}, 15_000);

it("asks for a new login when Spotify ends the old one, then recovers", async () => {
  await connect();
  expect((await now()).status).toBe("track");
  await sleep(3100);
  state.expireAccess();
  state.revoked = true;
  expect(await now()).toMatchObject({ status: "disconnected", reason: "expired" });
  state.revoked = false;
  // Signing in elsewhere brings this browser back too.
  await connect();
  expect((await now()).status).toBe("track");
}, 15_000);

it("serves the page with its security headers", async () => {
  const res = await fetch(base);
  expect(await res.text()).toContain("<title>Lyrics</title>");
  expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
});
