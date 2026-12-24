export interface Track {
  id: string;
  title: string;
  artists: string[];
  album: string;
  art: string | null;
  durationMs: number;
  url: string | null;
}

/** What the device playing the music lets us do. */
export interface Remote {
  restricted: boolean;
  next: boolean;
  previous: boolean;
  /** Null when the device does not allow remote volume, as on iPhones. */
  volume: number | null;
}

export type Command = { action: "play" | "pause" | "next" | "previous" } | { action: "volume"; volume: number };
export type CommandResult = "ok" | "signed-out" | "refused" | "no-device" | "failed";

export interface Pairing {
  url: string;
  check: string;
}

export type Now =
  | { status: "track"; playing: boolean; progressMs: number; track: Track; remote: Remote | null }
  | { status: "other"; kind: "episode" | "ad" | "unknown"; playing: boolean }
  | { status: "idle" }
  | { status: "disconnected"; reason: "new" | "expired" }
  | { status: "quota" }
  | { status: "unavailable"; retryInMs: number };

/** A word, or part of one: `text` ends with a space only when the word does. */
export interface Word {
  t: number;
  d: number;
  text: string;
}

export interface Line {
  t: number;
  text: string;
  /** Only when the source times every word. */
  words?: Word[];
}

export type Lyrics =
  | { kind: "synced"; lines: Line[] }
  | { kind: "plain"; text: string }
  | { kind: "instrumental" }
  | { kind: "none" };

export type ConnectResult = "ok" | "denied" | "wrong-account" | "not-allowed" | "failed" | "unconfigured";
