import type { Now, Remote, Track } from "../shared/types.ts";

interface SpotifyImage { url: string; width: number | null }
interface SpotifyItem {
  id: string | null;
  uri: string;
  type: string;
  name: string;
  duration_ms: number;
  external_urls?: { spotify?: string };
  artists?: { name: string }[];
  album?: { name: string; images?: SpotifyImage[] };
}
export interface CurrentlyPlaying {
  is_playing: boolean;
  progress_ms: number | null;
  currently_playing_type?: string;
  item: SpotifyItem | null;
  /** Only /me/player includes the device; /me/player/currently-playing does not. */
  device?: { is_restricted: boolean; supports_volume: boolean; volume_percent: number | null };
  actions?: { disallows?: Record<string, boolean> };
}

export type Snapshot = Extract<Now, { status: "track" | "other" | "idle" }>;

export function toSnapshot(body: CurrentlyPlaying | null): Snapshot {
  if (!body) return { status: "idle" };
  const { item, is_playing: playing } = body;
  if (item?.type === "track") {
    return { status: "track", playing, progressMs: body.progress_ms ?? 0, track: toTrack(item), remote: toRemote(body) };
  }
  const type = item?.type ?? body.currently_playing_type;
  if (type === "episode" || type === "ad") return { status: "other", kind: type, playing };
  return playing ? { status: "other", kind: "unknown", playing } : { status: "idle" };
}

function toRemote({ device, actions }: CurrentlyPlaying): Remote | null {
  if (!device) return null;
  return {
    restricted: device.is_restricted,
    next: !actions?.disallows?.skipping_next,
    previous: !actions?.disallows?.skipping_prev,
    volume: device.supports_volume ? device.volume_percent : null,
  };
}

function toTrack(item: SpotifyItem): Track {
  return {
    id: item.id ?? item.uri,
    title: item.name,
    artists: (item.artists ?? []).map((a) => a.name).filter(Boolean),
    album: item.album?.name ?? "",
    art: item.album?.images?.[0]?.url ?? null,
    durationMs: item.duration_ms,
    url: item.external_urls?.spotify ?? null,
  };
}

/** Moves a snapshot forward to `now`; `ended` means the song must have finished since. */
export function advance(snapshot: Snapshot, ageMs: number): { now: Snapshot; ended: boolean } {
  if (snapshot.status !== "track" || !snapshot.playing) return { now: snapshot, ended: false };
  const progress = snapshot.progressMs + ageMs;
  const { durationMs } = snapshot.track;
  return { now: { ...snapshot, progressMs: Math.min(progress, durationMs) }, ended: progress >= durationMs };
}
