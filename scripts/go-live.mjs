#!/usr/bin/env node
// Walks through a first deploy: Cloudflare login, deploy, Spotify app, secrets, and a check that sign-in is wired up.
// Usage: pnpm go-live [--config wrangler.production.jsonc] [--url https://your.address]
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
function option(name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}
const config = option("--config");
const WRANGLER = process.env.WRANGLER_BIN ?? "node_modules/.bin/wrangler";
const bold = (text) => (process.stdout.isTTY ? `\x1b[1m${text}\x1b[0m` : text);
const step = (n, title) => console.log(`\n${bold(`Step ${n}/5: ${title}`)}`);

/** Runs a command. Output is shown as it comes and also returned; `input` is fed to it, which keeps secrets out of arguments. */
function run(command, commandArgs, { input, quiet = false } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, commandArgs, { stdio: [input === undefined ? "inherit" : "pipe", "pipe", quiet ? "pipe" : "inherit"] });
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (!quiet) process.stdout.write(chunk);
    });
    if (input !== undefined) child.stdin.end(input);
    child.on("error", (error) => resolve({ code: 1, out: String(error) }));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });
}
const wrangler = (wranglerArgs, options) => run(WRANGLER, [...wranglerArgs, ...(config ? ["--config", config] : [])], options);

// Piped input is read line by line, so the script can also be driven by another program.
const piped = process.stdin.isTTY ? null : createInterface({ input: process.stdin })[Symbol.asyncIterator]();

async function ask(question, { hidden = false } = {}) {
  process.stdout.write(question);
  if (piped) {
    const line = await piped.next();
    process.stdout.write("\n");
    return line.done ? "" : line.value.trim();
  }
  const stdin = process.stdin;
  return new Promise((resolve) => {
    let value = "";
    stdin.setRawMode(true);
    stdin.resume();
    const onData = (data) => {
      for (const char of data.toString()) {
        if (char === "\u0003") process.exit(130);
        if (char === "\r" || char === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          return resolve(value.trim());
        }
        if (char === "\u007f") {
          if (value && !hidden) process.stdout.write("\b \b");
          value = value.slice(0, -1);
        } else if (char >= " ") {
          value += char;
          if (!hidden) process.stdout.write(char);
        }
      }
    };
    stdin.on("data", onData);
  });
}

function fail(message) {
  console.error(`\n${message}`);
  process.exit(1);
}

/** Spotify shows both values as 32 letters and digits, so anything else is almost always a bad paste. */
async function askKey(question, hidden) {
  for (;;) {
    const value = await ask(question, { hidden });
    if (/^[0-9a-f]{32}$/i.test(value)) return value;
    if (!value && piped) fail("No value given.");
    console.log("That does not look right: it should be 32 letters and digits. Copy it again from the Spotify dashboard.");
  }
}

step(1, "Cloudflare login");
if ((await wrangler(["whoami"], { quiet: true })).code !== 0) {
  console.log("Opening the browser to log in to Cloudflare. A free account is enough.");
  if ((await wrangler(["login"])).code !== 0) fail("Cloudflare login did not finish. Run this again when you are ready.");
} else console.log("Already logged in.");

step(2, "Deploy");
if ((await run("node", ["scripts/build.mjs"])).code !== 0) fail("The build failed. See the output above.");
const deployed = await wrangler(["deploy"]);
if (deployed.code !== 0) fail("The deploy failed. See the output above, fix it, and run this again.");
const custom = /^\s*([a-z0-9.-]+\.[a-z]{2,}) \(custom domain\)/im.exec(deployed.out)?.[1];
let site = option("--url") ?? /https:\/\/[a-z0-9.-]+\.workers\.dev/i.exec(deployed.out)?.[0] ?? (custom && `https://${custom}`);
while (!site || !/^https?:\/\/[^/\s]+$/.test(site)) site = (await ask("Could not read the address from the output. Type it, like https://lyrics.example.com: ")).replace(/\/+$/, "");
console.log(`\nYour page: ${bold(site)}`);

step(3, "Create your Spotify app");
console.log(`1. Open https://developer.spotify.com/dashboard and choose Create app.
2. Redirect URI, copied exactly:  ${bold(`${site}/callback`)}
3. Under "Which API/SDKs are you planning to use?" tick Web API, then save.
4. In the app's User Management, add your own name and Spotify email. Add nobody else:
   the first account to sign in owns the page.`);
await ask("\nPress Enter when the app exists. ");

step(4, "Store the Spotify credentials");
console.log("Both are under Settings in your Spotify app. They go straight to Cloudflare as encrypted secrets and are not saved on this computer.");
const existing = await wrangler(["secret", "list"], { quiet: true });
const stored = ["SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET"].every((name) => existing.out.includes(`"${name}"`));
let clientId = null;
if (stored && !/^y/i.test(await ask("Credentials are already stored. Replace them? (y/N) "))) console.log("Kept the stored ones.");
else {
  clientId = await askKey("Client ID: ", false);
  const secret = await askKey("Client secret (hidden as you paste): ", true);
  for (const [name, value] of [["SPOTIFY_CLIENT_ID", clientId], ["SPOTIFY_CLIENT_SECRET", secret]]) {
    if ((await wrangler(["secret", "put", name], { input: value, quiet: true })).code !== 0) fail(`Could not store ${name}. Run this again.`);
    console.log(`Stored ${name}.`);
  }
}

step(5, "Check");
// A new workers.dev address can take a minute to answer.
let problem = "";
for (let attempt = 0; attempt < 12; attempt++) {
  if (attempt) await new Promise((r) => setTimeout(r, 5000));
  try {
    const res = await fetch(`${site}/login`, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
    const to = new URL(res.headers.get("Location") ?? "", site);
    if (to.searchParams.get("connect") === "unconfigured") problem = "The page does not see the credentials yet.";
    else if (to.hostname !== "accounts.spotify.com") problem = `The page answered ${res.status} instead of sending you to Spotify.`;
    else if (to.searchParams.get("redirect_uri") !== `${site}/callback`) {
      fail(`The page calls itself ${to.searchParams.get("redirect_uri")?.replace("/callback", "")}, not ${site}.\nSet "PUBLIC_URL" in your config to ${site}, or remove it, and run this again.`);
    } else if (clientId && to.searchParams.get("client_id") !== clientId) problem = "The page still uses older credentials.";
    else {
      console.log(`Sign-in is wired up.\n\n${bold("Done.")} Open ${bold(site)} and sign in with Spotify.\nIn a car or on a TV, choose "Use my phone" and scan the code.`);
      process.exit(0);
    }
  } catch {
    problem = "The page is not answering yet.";
  }
  process.stdout.write(attempt ? "." : `${problem} Waiting up to a minute`);
}
fail(`\n${problem}\nOpen ${site} in a few minutes. If it still fails, run this again.`);
