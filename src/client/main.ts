import type { ConnectResult, Lyrics, Now, Track } from "../shared/types.ts";
import { hideControls, holdsPlaying, setupControls, showControls } from "./controls.ts";
import { Clock, activeLine, cueTimes, formatTime } from "./clock.ts";
import { WordFill, wordNodes } from "./words.ts";
import { applyTint } from "./tint.ts";
import { setupPanel } from "./panel.ts";
import { openAccount, closeAccount, setupSession, startPairing, stopPairing } from "./session.ts";

const PLAYING_MS = 4000;
const IDLE_MS = 10_000;
const LYRICS_RETRY_MS = 15_000;
/** Light each line slightly early: reading it takes a moment, and the fade does too. */
const LEAD_MS = 250;

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const song = el("song"), art = el<HTMLImageElement>("art"), title = el("title"), artist = el("artist");
const progress = el("progress"), elapsed = el("elapsed"), duration = el("duration"), status = el("status"), link = el<HTMLAnchorElement>("link");
const linesEl = el("lines"), plainEl = el("plain"), stage = el("stage");
const notice = el("notice"), noticeTitle = el("notice-title"), noticeBody = el("notice-body");
const noticeAction = el<HTMLAnchorElement>("notice-action"), noticeOther = el<HTMLAnchorElement>("notice-other");
const PHONE = "(orientation: portrait) and (max-width: 600px)";

interface Action { label: string; href?: string; run?: () => void }
/** Offered wherever no song is showing, so signing out never depends on playing something. */
const SETTINGS: Action = { label: "Settings", run: openAccount };

const clock = new Clock();
let track: Track | null = null;
let playing = false;
let lyrics: Lyrics | null = null;
let cues: number[] = [];
const fill = new WordFill();
let active = -2;
let failures = 0;
let pollTimer = 0;
let lyricsTimer = 0;
let polling = false;
/** Set when a refresh is asked for while one is running, so its older answer is not the last word. */
let again = false;

function setNotice(heading: string, body: string, action?: Action, other?: Action): void {
  linesEl.hidden = plainEl.hidden = true;
  notice.hidden = false;
  noticeTitle.textContent = heading;
  noticeBody.textContent = body;
  setAction(noticeAction, action);
  setAction(noticeOther, other);
}

function setAction(button: HTMLAnchorElement, action?: Action): void {
  button.hidden = !action;
  if (!action) return;
  button.textContent = action.label;
  button.href = action.href ?? "#";
  button.onclick = action.run
    ? (e) => {
        e.preventDefault();
        action.run!();
      }
    : null;
}

function clearSong(): void {
  hideControls();
  track = null;
  lyrics = null;
  playing = false;
  clearTimeout(lyricsTimer);
  song.hidden = true;
  document.body.removeAttribute("data-song");
  document.body.removeAttribute("data-paused");
  document.title = "Lyrics";
}

const CONNECT_ERRORS: Record<Exclude<ConnectResult, "ok">, string> = {
  denied: "Spotify access was not approved. Try again and choose Agree.",
  "wrong-account": "This page already belongs to a different Spotify account.",
  "not-allowed": "This Spotify account is not on the app's user list. Add it in the Spotify developer dashboard, then try again.",
  failed: "Spotify login did not finish. Try again.",
  unconfigured: "The Spotify API key has not been added yet.",
};

function showDisconnected(reason: "new" | "expired"): void {
  const error = new URLSearchParams(location.search).get("connect") as keyof typeof CONNECT_ERRORS | null;
  const phone = window.matchMedia(PHONE).matches;
  const here = { label: phone ? "Sign in with Spotify" : "Sign in here", href: "/login" };
  setNotice(
    reason === "expired" ? "Sign in again" : "Sign in with Spotify",
    (error && CONNECT_ERRORS[error]) ||
      (reason === "expired" ? "Spotify has ended this login. It does that every 6 months." : "See the lyrics of whatever you are playing. This screen stays signed in."),
    phone ? here : { label: "Use my phone", run: () => void startPairing().catch(() => (noticeBody.textContent = "That did not work. Try again.")) },
    phone ? undefined : here,
  );
}

function apply(now: Now): number {
  if (now.status !== "disconnected" && now.status !== "unavailable") stopPairing();
  if (now.status === "unavailable") {
    status.textContent = "Reconnecting";
    if (!track) setNotice("Spotify is not answering", "Trying again on its own.", SETTINGS);
    return Math.max(PLAYING_MS, now.retryInMs);
  }
  status.textContent = "";
  switch (now.status) {
    case "track":
      showTrack(now);
      return now.playing ? Math.min(PLAYING_MS, Math.max(1000, now.track.durationMs - now.progressMs + 400)) : PLAYING_MS;
    case "other":
      clearSong();
      if (now.kind === "episode") setNotice("Podcast playing", "Lyrics come back with the next song.", SETTINGS);
      else if (now.kind === "ad") setNotice("Ad break", "Lyrics come back with the next song.", SETTINGS);
      else setNotice("One moment", "Spotify has not said what is playing yet.", SETTINGS);
      return PLAYING_MS;
    case "idle":
      clearSong();
      setNotice("Nothing playing", "Start a song on Spotify and its lyrics show up here.", SETTINGS);
      return IDLE_MS;
    case "disconnected":
      closeAccount();
      clearSong();
      showDisconnected(now.reason);
      return IDLE_MS;
    case "quota":
      clearSong();
      setNotice("Spotify limit reached", "Spotify has stopped answering for now. Try again in a few minutes.", {
        label: "Try again",
        run: () => void poll(true),
      }, SETTINGS);
      return 60_000;
  }
}

function showTrack(now: Extract<Now, { status: "track" }>): void {
  const t = Date.now();
  // Spotify can still report the old state for a moment after a tap.
  now.playing = holdsPlaying() ?? now.playing;
  playing = now.playing;
  document.body.toggleAttribute("data-paused", !playing);
  if (!playing) status.textContent = "Paused";
  showControls(now.playing, now.remote);
  if (track?.id === now.track.id) {
    clock.correct(now.progressMs, now.playing, t);
    return;
  }
  track = now.track;
  clock.set(now.progressMs, now.playing, t);
  title.textContent = track.title;
  artist.textContent = track.artists.join(", ");
  duration.textContent = formatTime(track.durationMs);
  document.title = `${track.title} · ${track.artists[0] ?? ""}`;
  if (track.art) art.src = track.art;
  else art.removeAttribute("src");
  link.hidden = !track.url;
  if (track.url) link.href = track.url;
  song.hidden = false;
  document.body.setAttribute("data-song", "");
  lyrics = null;
  linesEl.hidden = plainEl.hidden = notice.hidden = true;
  void loadLyrics(track);
}

async function loadLyrics(wanted: Track): Promise<void> {
  clearTimeout(lyricsTimer);
  const slow = window.setTimeout(() => {
    if (track === wanted && !lyrics) setNotice("Finding lyrics", "");
  }, 1200);
  try {
    const res = await fetch(`/api/lyrics?id=${encodeURIComponent(wanted.id)}`);
    if (!res.ok) throw new Error(String(res.status));
    const body = (await res.json()) as Lyrics;
    if (track === wanted) showLyrics(body);
  } catch {
    if (track !== wanted) return;
    setNotice("Lyrics are not loading", "Trying again on its own.");
    lyricsTimer = window.setTimeout(() => track === wanted && void loadLyrics(wanted), LYRICS_RETRY_MS);
  } finally {
    clearTimeout(slow);
  }
}

function showLyrics(next: Lyrics): void {
  lyrics = next;
  active = -2;
  notice.hidden = linesEl.hidden = plainEl.hidden = true;
  if (next.kind === "synced") {
    linesEl.replaceChildren(
      ...next.lines.map((line) => {
        const p = document.createElement("p");
        p.dir = "auto";
        if (line.words) {
          p.className = "worded";
          p.append(...wordNodes(line.words));
        } else p.textContent = line.text || "♪";
        return p;
      }),
    );
    cues = cueTimes(next.lines, LEAD_MS);
    linesEl.hidden = false;
    linesEl.classList.add("still");
    render();
    void linesEl.offsetHeight;
    linesEl.classList.remove("still");
  } else if (next.kind === "plain") {
    plainEl.textContent = next.text;
    plainEl.scrollTop = 0;
    plainEl.hidden = false;
  } else if (next.kind === "instrumental") {
    setNotice("Instrumental", "This one has no words.");
  } else {
    setNotice("No lyrics found", "Nobody has added lyrics for this song yet.");
  }
}

function render(): void {
  if (!track) return;
  const position = Math.min(clock.position(Date.now()), track.durationMs);
  progress.style.transform = `scaleX(${track.durationMs ? position / track.durationMs : 0})`;
  const time = formatTime(position);
  if (elapsed.textContent !== time) elapsed.textContent = time;
  if (lyrics?.kind !== "synced") return;
  const index = activeLine(cues, position);
  if (index === active) {
    fill.show(position);
    return;
  }
  active = index;
  const children = linesEl.children;
  for (let i = 0; i < children.length; i++) {
    children[i]!.classList.toggle("past", i < index);
    children[i]!.classList.toggle("on", i === index);
    children[i]!.classList.toggle("near", Math.abs(i - index) <= 2);
  }
  fill.start(children[index] as HTMLElement | undefined, lyrics.lines[index]?.words);
  fill.show(position);
  place();
}

/** Words need every frame; everything else is fine with the slower timer below. */
function frame(): void {
  if (playing && fill.active) render();
  requestAnimationFrame(frame);
}

function place(): void {
  const current = linesEl.children[Math.max(0, active)] as HTMLElement | undefined;
  if (!current) return;
  const y = stage.clientHeight * 0.42 - current.offsetTop - current.offsetHeight / 2;
  linesEl.style.transform = `translate3d(0, ${Math.round(y)}px, 0)`;
}

async function poll(retryQuota = false): Promise<void> {
  if (polling) {
    again = true;
    return;
  }
  polling = true;
  clearTimeout(pollTimer);
  let next = PLAYING_MS;
  const abort = new AbortController();
  const timeout = window.setTimeout(() => abort.abort(), 20_000);
  try {
    const sent = Date.now();
    const res = await fetch(retryQuota ? "/api/now?retry=1" : "/api/now", { signal: abort.signal });
    if (!res.ok) throw new Error(String(res.status));
    const now = (await res.json()) as Now;
    // The position was true about half a round trip ago.
    if (now.status === "track" && now.playing) now.progressMs += Math.min(2000, (Date.now() - sent) / 2);
    failures = 0;
    next = apply(now);
  } catch {
    // Dead spots are normal in a car: keep the song running on the local clock and say so.
    failures++;
    status.textContent = "Offline";
    if (!track) setNotice("No connection", "Trying again on its own.");
    next = Math.min(15_000, 2000 * failures);
  } finally {
    clearTimeout(timeout);
    polling = false;
  }
  if (again) next = 0;
  again = false;
  if (!document.hidden) pollTimer = window.setTimeout(() => void poll(), next);
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) clearTimeout(pollTimer);
  else void poll();
});
window.addEventListener("online", () => void poll());
window.addEventListener("resize", place);
art.addEventListener("load", () => applyTint(art));
if (document.fonts) void document.fonts.ready.then(place);
setupPanel(place);
setupSession(() => void poll());
setupControls({
  refresh: () => void poll(),
  setPlaying(next) {
    if (!track) return;
    playing = next;
    clock.set(clock.position(Date.now()), next, Date.now());
    document.body.toggleAttribute("data-paused", !next);
    status.textContent = next ? "" : "Paused";
  },
  say(message) {
    status.textContent = message;
  },
});
window.setInterval(render, 100);
requestAnimationFrame(frame);
void poll();
