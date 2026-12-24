import type { Line, Lyrics, Track } from "../shared/types.ts";
import { agrees, findWords } from "./words.ts";

const LRCLIB = "https://lrclib.net/api";
const HEADERS = { "User-Agent": "now-playing-lyrics/1.0" };
/** Timed lines from a different cut of the song drift, so only near-equal lengths count. */
const SYNC_TOLERANCE_S = 3;

export interface LrclibRecord {
  trackName: string;
  artistName: string;
  duration: number;
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}

export function parseLrc(lrc: string): Line[] {
  const offset = Number(/^\[offset:\s*([+-]?\d+)\]/im.exec(lrc)?.[1] ?? 0);
  const lines: Line[] = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d{1,2})(?:[.:](\d{1,3}))?\]/g)];
    if (stamps.length === 0) continue;
    const text = raw
      .replace(/\[\d+:\d{1,2}(?:[.:]\d{1,3})?\]/g, "")
      .replace(/<\d+:\d{1,2}(?:[.:]\d{1,3})?>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    for (const [, min, sec, frac = "0"] of stamps) {
      const t = Number(min) * 60_000 + Number(sec) * 1000 + Number(frac.padEnd(3, "0"));
      // A positive LRC offset means the lyrics should appear earlier.
      lines.push({ t: Math.max(0, t - offset), text });
    }
  }
  return lines.sort((a, b) => a.t - b.t);
}

/** Drops the suffixes Spotify adds to titles that lyrics databases leave out. */
export function cleanTitle(title: string): string {
  const cleaned = title
    .replace(/\s*[([](?:feat\.?|ft\.?|featuring|with)\s[^)\]]*[)\]]/gi, "")
    .replace(/\s*[([][^)\]]*\b(?:remaster(?:ed)?|version|edit|mono|stereo|deluxe|bonus track)\b[^)\]]*[)\]]/gi, "")
    .replace(/\s+-\s+[^-]*\b(?:remaster(?:ed)?|version|edit|mono|stereo|deluxe|bonus track)\b.*$/i, "")
    .replace(/\s+(?:feat\.|ft\.)\s.*$/i, "")
    .trim();
  return cleaned || title;
}

export function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/ı/g, "i")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function matches(record: LrclibRecord, track: Track): boolean {
  if (normalize(cleanTitle(record.trackName)) !== normalize(cleanTitle(track.title))) return false;
  const credited = ` ${normalize(record.artistName)} `;
  return track.artists.some((a) => {
    const name = normalize(a);
    return name !== "" && credited.includes(` ${name} `);
  });
}

export function pickLyrics(records: LrclibRecord[], track: Track): Lyrics {
  const gap = (r: LrclibRecord) => Math.abs(r.duration - track.durationMs / 1000);
  const candidates = records.filter((r) => matches(r, track)).sort((a, b) => gap(a) - gap(b));

  for (const r of candidates) {
    if (gap(r) > SYNC_TOLERANCE_S) break;
    const lines = r.syncedLyrics ? parseLrc(r.syncedLyrics) : [];
    if (lines.some((l) => l.text)) return { kind: "synced", lines };
  }
  if (candidates[0]?.instrumental && gap(candidates[0]) <= SYNC_TOLERANCE_S) return { kind: "instrumental" };
  for (const r of candidates) {
    const text = r.plainLyrics?.trim() || (r.syncedLyrics ? parseLrc(r.syncedLyrics).map((l) => l.text).join("\n").trim() : "");
    if (text) return { kind: "plain", text };
  }
  return { kind: "none" };
}

async function query<T>(path: string, params: Record<string, string>): Promise<T | null> {
  const res = await fetch(`${LRCLIB}/${path}?${new URLSearchParams(params)}`, {
    headers: HEADERS,
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`LRCLIB ${path} returned ${res.status}`);
  return res.json<T>();
}

/** Adds word timing when wanted and a second source has it for this exact song. */
export async function findLyrics(track: Track, wantWords: boolean): Promise<Lyrics> {
  const [known, words] = await Promise.all([findLines(track).catch((error: unknown) => ({ error })), wantWords ? findWords(track) : null]);
  if ("error" in known) {
    if (words && agrees(words, track, { kind: "none" })) return { kind: "synced", lines: words.lines };
    throw known.error;
  }
  return words && agrees(words, track, known) ? { kind: "synced", lines: words.lines } : known;
}

/** Throws when LRCLIB is unreachable, so an outage is never cached as "no lyrics". */
async function findLines(track: Track): Promise<Lyrics> {
  const artist = track.artists[0] ?? "";
  const title = cleanTitle(track.title);

  let failure: unknown;
  const exact = await query<LrclibRecord>("get", {
    artist_name: artist,
    track_name: track.title,
    album_name: track.album,
    duration: String(Math.round(track.durationMs / 1000)),
  }).catch((e: unknown) => {
    failure = e;
    return null;
  });
  const first = pickLyrics(exact ? [exact] : [], track);
  if (first.kind === "synced" || first.kind === "instrumental") return first;

  const found = await query<LrclibRecord[]>("search", { artist_name: artist, track_name: title }).catch((e: unknown) => {
    failure = e;
    return null;
  });
  const best = pickLyrics([...(exact ? [exact] : []), ...(found ?? [])], track);
  if (best.kind === "none" && failure) throw failure;
  return best;
}
