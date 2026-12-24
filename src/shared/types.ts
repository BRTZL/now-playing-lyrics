export interface Track {
  id: string;
  title: string;
  artists: string[];
  album: string;
  art: string | null;
  durationMs: number;
  url: string | null;
}

export type Now =
  | { status: "track"; playing: boolean; progressMs: number; track: Track }
  | { status: "other"; kind: "episode" | "ad" | "unknown"; playing: boolean }
  | { status: "idle" }
  | { status: "disconnected"; reason: "new" | "expired" }
  | { status: "quota" }
  | { status: "unavailable"; retryInMs: number };

export interface Line {
  t: number;
  text: string;
}

export type Lyrics =
  | { kind: "synced"; lines: Line[] }
  | { kind: "plain"; text: string }
  | { kind: "instrumental" }
  | { kind: "none" };

export type ConnectResult = "ok" | "denied" | "wrong-account" | "not-allowed" | "failed" | "unconfigured";
