import type { Line, Lyrics, Track, Word } from "../shared/types.ts";
import { cleanTitle, normalize } from "./lyrics.ts";

const API = "https://lyrics-api.boidu.dev/getLyrics";
const LENGTH_TOLERANCE_MS = 3000;
const MAX_OFFSET_MS = 1000;
/** A silence this long gets its own empty line, so the last words do not stay lit through a solo. */
const GAP_MS = 6000;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function decode(text: string): string {
  return text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex?: string, dec?: string, name?: string) => {
    if (name) return ENTITIES[name] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

/** Reads "27.395", "3:21.570" and "1:02:03.1". */
function toMs(time: string | undefined): number {
  if (!time || !/^\d+(?::\d+){0,2}(?:\.\d+)?s?$/.test(time)) return NaN;
  return Math.round(time.replace("s", "").split(":").reduce((total, part) => total * 60 + Number(part), 0) * 1000);
}
const attribute = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** Timed words from a TTML lyrics file, or null when it only times whole lines. Backing vocals are left out. */
export function parseTtml(ttml: string): { durationMs: number; lines: Line[] } | null {
  const start = ttml.indexOf("<body");
  if (start < 0) return null;
  const body = ttml.slice(start);
  const durationMs = toMs(attribute(/^<body[^>]*>/.exec(body)?.[0] ?? "", "dur"));

  const sung: { t: number; end: number; words: Word[] }[] = [];
  for (const [, open = "", inner = ""] of body.matchAll(/<p(\s[^>]*)>(.*?)<\/p>/gs)) {
    const words: Word[] = [];
    const spans: { background: boolean; t: number; end: number }[] = [];
    for (const [token] of inner.matchAll(/<[^>]*>|[^<]+/g)) {
      if (token.startsWith("</span")) spans.pop();
      else if (token.startsWith("<span")) {
        const background = (spans.at(-1)?.background ?? false) || attribute(token, "ttm:role") === "x-bg";
        spans.push({ background, t: toMs(attribute(token, "begin")), end: toMs(attribute(token, "end")) });
      } else if (!token.startsWith("<")) {
        const span = spans.at(-1);
        if (span?.background) continue;
        const text = decode(token).replace(/\s+/g, " ");
        const previous = words.at(-1);
        if (!text.trim()) {
          if (previous && !previous.text.endsWith(" ")) previous.text += " ";
        } else if (span && span.end >= span.t) words.push({ t: span.t, d: span.end - span.t, text });
      }
    }
    if (words.length === 0) continue;
    words.at(-1)!.text = words.at(-1)!.text.trimEnd();
    const end = toMs(attribute(open, "end"));
    sung.push({ t: words[0]!.t, end: Math.max(end || 0, ...words.map((w) => w.t + w.d)), words });
  }
  if (sung.length === 0) return null;

  sung.sort((a, b) => a.t - b.t);
  const lines: Line[] = [];
  sung.forEach(({ t, end, words }, i) => {
    lines.push({ t, text: words.map((w) => w.text).join(""), words });
    const next = sung[i + 1]?.t ?? (durationMs || end);
    if (next - end > GAP_MS) lines.push({ t: end + 500, text: "" });
  });
  return { durationMs, lines };
}

/** The source answers by name only, so its file has to agree with the song's length and with the lyrics already found. */
export function agrees(file: { durationMs: number; lines: Line[] }, track: Track, known: Lyrics): boolean {
  if (!(Math.abs(file.durationMs - track.durationMs) <= LENGTH_TOLERANCE_MS)) return false;
  const text = known.kind === "synced" ? known.lines.map((l) => l.text).join(" ") : known.kind === "plain" ? known.text : "";
  if (!text) return known.kind === "none";
  const vocabulary = new Set(normalize(text).split(" "));
  const words = file.lines.flatMap((l) => normalize(l.text).split(" ")).filter(Boolean);
  if (words.filter((w) => vocabulary.has(w)).length < words.length / 2) return false;
  if (known.kind !== "synced") return true;

  const offsets: number[] = [];
  for (const line of file.lines) {
    const key = normalize(line.text);
    const same = key ? known.lines.filter((l) => normalize(l.text) === key).map((l) => l.t - line.t) : [];
    if (same.length) offsets.push(same.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a)));
  }
  offsets.sort((a, b) => a - b);
  return offsets.length < 3 || Math.abs(offsets[offsets.length >> 1]!) <= MAX_OFFSET_MS;
}

/** Null whenever word timing is missing or the source is down: whole-line timing is always good enough to go on with. */
export async function findWords(track: Track): Promise<ReturnType<typeof parseTtml>> {
  const seconds = track.durationMs / 1000;
  // Stored songs are keyed by whole seconds, rounded either way.
  for (const d of new Set([Math.round(seconds), Math.floor(seconds)])) {
    try {
      const query = new URLSearchParams({ s: cleanTitle(track.title), a: track.artists[0] ?? "", d: String(d) });
      const res = await fetch(`${API}?${query}`, { signal: AbortSignal.timeout(5000) });
      if (res.status === 429 || res.status >= 500) return null;
      if (!res.ok) continue;
      const { ttml } = await res.json<{ ttml?: string }>();
      return ttml ? parseTtml(ttml) : null;
    } catch {
      return null;
    }
  }
  return null;
}
