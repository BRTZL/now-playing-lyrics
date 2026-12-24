import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs the real Worker locally against the fake Spotify, with throwaway storage. */
export async function startWorker(port: number, fakePort: number, words: "on" | "off" = "off"): Promise<() => Promise<void>> {
  const base = `http://127.0.0.1:${port}`;
  const dir = await mkdtemp(join(tmpdir(), "lyrics-"));
  const vars = { PUBLIC_URL: base, SPOTIFY_CLIENT_ID: "id", SPOTIFY_CLIENT_SECRET: "secret", SPOTIFY_FAKE_URL: `http://127.0.0.1:${fakePort}`, WORD_TIMING: words };
  const worker = spawn("node_modules/.bin/wrangler", ["dev", "--ip", "127.0.0.1", "--port", String(port), "--local-upstream", `127.0.0.1:${port}`, "--upstream-protocol", "http",
    "--inspector-port", String(port + 1000),
    "--persist-to", dir, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { stdio: "ignore", detached: true });
  const stop = async () => {
    process.kill(-worker.pid!, "SIGTERM");
    await sleep(500);
    await rm(dir, { recursive: true, force: true });
  };
  for (let i = 0; i < 120; i++) {
    if (await fetch(`${base}/api/now`).then((r) => r.ok, () => false)) return stop;
    await sleep(250);
  }
  await stop();
  throw new Error("worker did not start");
}
