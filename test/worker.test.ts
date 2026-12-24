import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { fakeSpotify, playing } from "./fake-spotify.ts";

const FAKE = 8791, PORT = 8792, base = `http://127.0.0.1:${PORT}`;
const { state, close } = fakeSpotify(FAKE);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let worker: ChildProcess, dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "lyrics-"));
  const vars = { PUBLIC_URL: base, SPOTIFY_CLIENT_ID: "id", SPOTIFY_CLIENT_SECRET: "secret", SPOTIFY_FAKE_URL: `http://127.0.0.1:${FAKE}` };
  worker = spawn("node_modules/.bin/wrangler", ["dev", "--ip", "127.0.0.1", "--port", String(PORT), "--persist-to", dir,
    ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { stdio: "ignore", detached: true });
  for (let i = 0; i < 120; i++) {
    if (await fetch(`${base}/api/now`).then((r) => r.ok, () => false)) return;
    await sleep(250);
  }
  throw new Error("worker did not start");
}, 40_000);

afterAll(async () => {
  process.kill(-worker.pid!, "SIGTERM");
  close();
  await sleep(500);
  await rm(dir, { recursive: true, force: true });
});

const now = (q = "") => fetch(`${base}/api/now${q}`).then((r) => r.json() as Promise<any>);
async function connect(code = "good") {
  const login = await fetch(`${base}/login`, { redirect: "manual" });
  const authorize = new URL(login.headers.get("Location")!);
  const res = await fetch(`${base}/callback?code=${code}&state=${authorize.searchParams.get("state")}`, {
    redirect: "manual", headers: { Cookie: login.headers.get("Set-Cookie")!.split(";")[0]! },
  });
  return { authorize, location: res.headers.get("Location") };
}

it("starts disconnected and rejects forged or non-allowlisted logins", async () => {
  expect(await now()).toEqual({ status: "disconnected", reason: "new" });
  const forged = await fetch(`${base}/callback?code=good&state=x`, { redirect: "manual" });
  expect(forged.headers.get("Location")).toBe(`${base}/?connect=failed`);
  state.allowed = false;
  expect((await connect()).location).toBe(`${base}/?connect=not-allowed`);
  state.allowed = true;
  expect((await now()).status).toBe("disconnected");
});

it("connects the owner and refuses anyone else afterwards", async () => {
  const { authorize, location } = await connect();
  expect(authorize.searchParams.get("redirect_uri")).toBe(`${base}/callback`);
  expect(location).toBe(`${base}/`);
  const before = state.generation;
  state.user = "stranger";
  expect((await connect()).location).toBe(`${base}/?connect=wrong-account`);
  state.user = "owner";
  state.generation = before;
  state.validAccess = `access-${before}`;
  expect(await now()).toEqual({ status: "idle" });
});

it("shares one Spotify call between viewers and moves the position forward", async () => {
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
  expect((await fetch(`${base}/api/lyrics?id=other`)).status).toBe(409);
  const lyrics: any = await fetch(`${base}/api/lyrics?id=kuzu`).then((r) => r.json());
  expect(lyrics.kind).toBe("synced");
  expect(lyrics.lines.length).toBeGreaterThan(20);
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
  expect(await now()).toEqual({ status: "unavailable", retryInMs: 2000 });
  const polls = state.polls;
  expect((await now()).status).toBe("unavailable");
  expect(state.polls).toBe(polls);
  await sleep(2100);
  state.failNext = { status: 429, body: '{"error":{"reason":"QUOTA_EXCEEDED"}}' };
  expect(await now()).toEqual({ status: "quota" });
  expect(await now("?retry=1")).toEqual({ status: "quota" });
  expect(state.polls).toBe(polls + 1);
}, 15_000);

it("asks for a new login when Spotify ends the old one, then recovers", async () => {
  await connect();
  expect((await now()).status).toBe("track");
  await sleep(3100);
  state.expireAccess();
  state.revoked = true;
  expect(await now()).toEqual({ status: "disconnected", reason: "expired" });
  state.revoked = false;
  await connect();
  expect((await now()).status).toBe("track");
}, 15_000);

it("serves the page with its security headers", async () => {
  const res = await fetch(base);
  expect(await res.text()).toContain("<title>Lyrics</title>");
  expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
});
