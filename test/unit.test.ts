import { describe, expect, it } from "vitest";
import { Clock, activeLine } from "../src/client/clock.ts";
import type { Track } from "../src/shared/types.ts";
import { cleanTitle, normalize, parseLrc, pickLyrics, type LrclibRecord } from "../src/worker/lyrics.ts";
import { advance, toSnapshot } from "../src/worker/spotify.ts";
import { playing } from "./fake-spotify.ts";

const track: Track = { id: "1", title: "Song - 2011 Remaster", artists: ["Tarkan"], album: "A", art: null, durationMs: 200_000, url: null };
const record = (o: Partial<LrclibRecord>): LrclibRecord => ({
  trackName: "Song", artistName: "Tarkan", duration: 200, instrumental: false, plainLyrics: "plain", syncedLyrics: "[00:01.00] a", ...o,
});

describe("parseLrc", () => {
  it("reads repeated stamps, fractions, word stamps and metadata", () => {
    expect(parseLrc("[ar:X]\n[00:10.5][01:00.123]Hey <00:11.00>you\n[00:02.00]\nnoise")).toEqual([
      { t: 2000, text: "" },
      { t: 10_500, text: "Hey you" },
      { t: 60_123, text: "Hey you" },
    ]);
  });
  it("applies the offset tag", () => expect(parseLrc("[offset:500]\n[00:02.00]a")[0]!.t).toBe(1500));
});

describe("titles", () => {
  it.each([
    ["Song - 2011 Remaster", "Song"],
    ["Song (feat. Someone)", "Song"],
    ["Song (Radio Edit)", "Song"],
    ["Stay (I Missed You)", "Stay (I Missed You)"],
    ["Anti-Hero", "Anti-Hero"],
  ])("%s", (a, b) => expect(cleanTitle(a)).toBe(b));
  it("folds Turkish letters", () => expect(normalize("Şımarık İĞÜ")).toBe("simarik igu"));
});

describe("pickLyrics", () => {
  it("syncs when lengths agree", () => expect(pickLyrics([record({})], track).kind).toBe("synced"));
  it("falls back to plain text for a different cut", () => expect(pickLyrics([record({ duration: 215 })], track)).toEqual({ kind: "plain", text: "plain" }));
  it("rejects another artist or song", () => {
    expect(pickLyrics([record({ artistName: "Other" }), record({ trackName: "Song Two" })], track).kind).toBe("none");
  });
  it("prefers a synced record over a closer plain one", () => {
    expect(pickLyrics([record({ syncedLyrics: null }), record({ duration: 202 })], track).kind).toBe("synced");
  });
  it("reports instrumentals", () => expect(pickLyrics([record({ instrumental: true, plainLyrics: null, syncedLyrics: null })], track).kind).toBe("instrumental"));
});

describe("playback", () => {
  it("maps Spotify states", () => {
    expect(toSnapshot(null).status).toBe("idle");
    expect(toSnapshot({ is_playing: true, progress_ms: 0, currently_playing_type: "ad", item: null })).toMatchObject({ status: "other", kind: "ad" });
    expect(toSnapshot({ is_playing: false, progress_ms: 0, item: null }).status).toBe("idle");
    expect(toSnapshot(playing({}, { id: null }) as never)).toMatchObject({ track: { id: "spotify:track:kuzu" } });
  });
  it("advances only while playing and flags the end", () => {
    const s = toSnapshot(playing() as never);
    expect(advance(s, 1000)).toMatchObject({ now: { progressMs: 61_000 }, ended: false });
    expect(advance(s, 180_000)).toMatchObject({ now: { progressMs: 233_000 }, ended: true });
    expect(advance({ ...s, playing: false } as never, 9000)).toMatchObject({ now: { progressMs: 60_000 } });
  });
  it("eases jitter, snaps on seeks and freezes on pause", () => {
    const c = new Clock();
    c.set(10_000, true, 0);
    c.correct(11_500, true, 1000);
    expect(c.position(1000)).toBe(11_150);
    c.correct(90_000, true, 1000);
    expect(c.position(2000)).toBe(91_000);
    c.correct(91_000, false, 2000);
    expect(c.position(9000)).toBe(91_000);
  });
  it("finds the active line", () => {
    const lines = [{ t: 100, text: "" }, { t: 200, text: "" }];
    expect([0, 100, 199, 200, 999].map((p) => activeLine(lines, p))).toEqual([-1, 0, 0, 1, 1]);
  });
});
