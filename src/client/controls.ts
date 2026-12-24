import louderIcon from "./icons/louder.svg";
import nextIcon from "./icons/next.svg";
import pauseIcon from "./icons/pause.svg";
import playIcon from "./icons/play.svg";
import previousIcon from "./icons/previous.svg";
import quieterIcon from "./icons/quieter.svg";
import type { Command, CommandResult, Remote } from "../shared/types.ts";

const VOLUME_STEP = 10;
/** Quick taps on volume are sent as one change. */
const VOLUME_SEND_MS = 300;
/** How long a tap outranks what Spotify reports, because its answer lags behind. */
const HOLD_MS = 2500;

interface Host {
  refresh(): void;
  setPlaying(playing: boolean): void;
  say(message: string): void;
}

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const controls = el("controls"), volumeRow = el("volume"), level = el("level");
const previous = el<HTMLButtonElement>("previous"), toggle = el<HTMLButtonElement>("toggle"), next = el<HTMLButtonElement>("next");
const quieter = el<HTMLButtonElement>("quieter"), louder = el<HTMLButtonElement>("louder");

let host: Host;
let isPlaying = false;
let volume = 0;
let playingHeldUntil = 0;
let volumeHeldUntil = 0;
let volumeTimer = 0;

export function holdsPlaying(): boolean | null {
  return Date.now() < playingHeldUntil ? isPlaying : null;
}

export function showControls(playing: boolean, remote: Remote | null): void {
  controls.hidden = remote === null;
  if (remote === null) return;
  setToggle(playing);
  if (remote.restricted) host.say("This player cannot be controlled from here");
  toggle.disabled = remote.restricted;
  previous.disabled = remote.restricted || !remote.previous;
  next.disabled = remote.restricted || !remote.next;
  volumeRow.hidden = remote.restricted || remote.volume === null;
  if (remote.volume !== null && Date.now() >= volumeHeldUntil) setVolume(remote.volume);
}

export function hideControls(): void {
  controls.hidden = true;
  playingHeldUntil = 0;
}

function setToggle(playing: boolean): void {
  if (isPlaying === playing && toggle.firstChild) return;
  isPlaying = playing;
  toggle.innerHTML = playing ? pauseIcon : playIcon;
  toggle.setAttribute("aria-label", playing ? "Pause" : "Play");
}

function setVolume(value: number): void {
  volume = value;
  const lit = value > 0 ? Math.max(1, Math.round(value / VOLUME_STEP)) : 0;
  Array.from(level.children).forEach((step, i) => step.classList.toggle("lit", i < lit));
  quieter.disabled = value <= 0;
  louder.disabled = value >= 100;
}

const FAILURES: Record<Exclude<CommandResult, "ok">, string> = {
  "signed-out": "Signed out",
  refused: "Spotify refused that",
  "no-device": "No active device",
  failed: "That did not work",
};

async function send(command: Command): Promise<boolean> {
  let result: CommandResult = "failed";
  try {
    const res = await fetch("/api/control", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(command),
    });
    if (res.ok) result = ((await res.json()) as { result: CommandResult }).result;
  } catch {
    // Reported below. Never repeated: a skip whose answer got lost may still have happened.
  }
  if (result === "ok") return true;
  playingHeldUntil = volumeHeldUntil = 0;
  host.refresh();
  // After the refresh, which clears the status line.
  window.setTimeout(() => host.say(FAILURES[result as Exclude<CommandResult, "ok">]), 900);
  return false;
}

async function skip(button: HTMLButtonElement, action: "next" | "previous"): Promise<void> {
  button.disabled = true;
  playingHeldUntil = 0;
  if (await send({ action })) {
    window.setTimeout(host.refresh, 350);
    window.setTimeout(host.refresh, 1300);
  }
  button.disabled = false;
}

function togglePlaying(): void {
  const playing = !isPlaying;
  setToggle(playing);
  playingHeldUntil = Date.now() + HOLD_MS;
  host.setPlaying(playing);
  void send({ action: playing ? "play" : "pause" }).then((ok) => {
    if (ok) window.setTimeout(host.refresh, HOLD_MS);
    else host.setPlaying(!playing);
  });
}

function changeVolume(step: number): void {
  setVolume(Math.min(100, Math.max(0, volume + step)));
  volumeHeldUntil = Date.now() + VOLUME_SEND_MS + HOLD_MS;
  clearTimeout(volumeTimer);
  volumeTimer = window.setTimeout(() => void send({ action: "volume", volume }), VOLUME_SEND_MS);
}

export function setupControls(h: Host): void {
  host = h;
  previous.innerHTML = previousIcon;
  next.innerHTML = nextIcon;
  quieter.innerHTML = quieterIcon;
  louder.innerHTML = louderIcon;
  level.innerHTML = "<i></i>".repeat(100 / VOLUME_STEP);
  previous.onclick = () => void skip(previous, "previous");
  next.onclick = () => void skip(next, "next");
  toggle.onclick = togglePlaying;
  quieter.onclick = () => changeVolume(-VOLUME_STEP);
  louder.onclick = () => changeVolume(VOLUME_STEP);
}
