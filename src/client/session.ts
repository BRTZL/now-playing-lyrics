import { renderSVG } from "uqr";
import settingsIcon from "./icons/settings.svg";
import type { Pairing } from "../shared/types.ts";

const CLAIM_MS = 2000;
const DISCONNECT_LABEL = "Disconnect Spotify";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const pairing = el("pairing"), qr = el("qr"), check = el("check");
const account = el("account"), message = el("account-message");
const signOut = el<HTMLButtonElement>("sign-out"), disconnect = el<HTMLButtonElement>("disconnect");

let refresh: () => void;
let claimTimer = 0;
let sure = false;

/** Shows a QR code that signs this screen in from a phone, so nobody has to type a password in a car. */
export async function startPairing(): Promise<void> {
  const res = await fetch("/api/pair", { method: "POST" });
  if (!res.ok) throw new Error(String(res.status));
  const { url, check: code } = (await res.json()) as Pairing;
  qr.innerHTML = renderSVG(url, { border: 4 });
  check.textContent = code;
  pairing.hidden = false;
  clearTimeout(claimTimer);
  claimTimer = window.setTimeout(() => void claim(), CLAIM_MS);
}

async function claim(): Promise<void> {
  let state = "waiting";
  try {
    const res = await fetch("/api/pair/claim", { method: "POST" });
    if (res.ok) state = ((await res.json()) as { state: string }).state;
  } catch {
    // A dropped connection just means asking again.
  }
  if (pairing.hidden) return;
  if (state === "waiting") {
    claimTimer = window.setTimeout(() => void claim(), CLAIM_MS);
    return;
  }
  if (state === "ok") history.replaceState(null, "", "/");
  stopPairing();
  refresh();
}

export function stopPairing(): void {
  clearTimeout(claimTimer);
  pairing.hidden = true;
}

export function openAccount(): void {
  reset();
  message.textContent = "";
  account.hidden = false;
}

export function closeAccount(): void {
  account.hidden = true;
}

function reset(): void {
  sure = false;
  disconnect.textContent = DISCONNECT_LABEL;
  signOut.disabled = disconnect.disabled = false;
}

async function leave(path: string): Promise<void> {
  signOut.disabled = disconnect.disabled = true;
  try {
    const res = await fetch(path, { method: "POST" });
    if (!res.ok) throw new Error(String(res.status));
    closeAccount();
    refresh();
  } catch {
    message.textContent = "That did not work. Try again.";
  }
  reset();
}

export function setupSession(onChange: () => void): void {
  refresh = onChange;
  el("pairing-cancel").onclick = stopPairing;
  el("account-open-small").innerHTML = settingsIcon;
  el("account-open").onclick = el("account-open-small").onclick = openAccount;
  el("account-close").onclick = closeAccount;
  signOut.onclick = () => void leave("/api/sign-out");
  disconnect.onclick = () => {
    if (sure) return void leave("/api/disconnect");
    sure = true;
    disconnect.textContent = "Tap again to delete";
  };
}
