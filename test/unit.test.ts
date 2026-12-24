import { describe, expect, it } from "vitest";
import { Clock, activeLine, cueTimes, formatTime, sungPart } from "../src/client/clock.ts";
import type { Lyrics, Track } from "../src/shared/types.ts";
import { parseCommand } from "../src/worker/command.ts";
import { cleanTitle, normalize, parseLrc, pickLyrics, type LrclibRecord } from "../src/worker/lyrics.ts";
import { agrees, parseTtml } from "../src/worker/words.ts";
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

describe("remote control", () => {
  it("accepts only known commands and whole volumes from 0 to 100", () => {
    expect(parseCommand({ action: "next", extra: 1 })).toEqual({ action: "next" });
    expect(parseCommand({ action: "volume", volume: 40 })).toEqual({ action: "volume", volume: 40 });
    for (const bad of [null, "next", {}, { action: "seek" }, { action: "volume" }, { action: "volume", volume: 101 }, { action: "volume", volume: 1.5 }, { action: "volume", volume: "5&x=1" }]) {
      expect(parseCommand(bad)).toBeNull();
    }
  });
  it("hides volume when the device does not support it", () => {
    const device = { is_restricted: false, supports_volume: false, volume_percent: 100 };
    const snapshot = toSnapshot(playing({ device, actions: { disallows: { skipping_prev: true } } }) as never);
    expect(snapshot).toMatchObject({ remote: { restricted: false, next: true, previous: false, volume: null } });
  });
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
    expect([0, 100, 199, 200, 999].map((p) => activeLine(cueTimes(lines, 0), p))).toEqual([-1, 0, 0, 1, 1]);
  });
});

describe("word timing", () => {
  const ttml = `<tt><head/><body dur="3:20.5"><div>
    <p begin="10.0" end="12.0"><span begin="10.0" end="10.4">Rock</span> <span begin="10.5" end="10.9">&amp;</span> <span begin="11.0" end="11.3">rol</span><span begin="11.3" end="12.0">ling</span> <span ttm:role="x-bg"><span begin="12.1" end="12.9">(ooh)</span></span></p>
    <p begin="1:00.0" end="1:02.0"><span begin="1:00.0" end="1:02.0">Home</span></p></div></body></tt>`;
  const file = parseTtml(ttml)!;
  const known = (text: string, shift = 0): Lyrics => ({ kind: "synced", lines: file.lines.map((l) => ({ t: l.t + shift, text: text || l.text })) });

  it("keeps parts of a word together, drops backing vocals and marks long gaps", () => {
    expect(file.durationMs).toBe(200_500);
    expect(file.lines.map((l) => [l.t, l.text])).toEqual([[10_000, "Rock & rolling"], [12_500, ""], [60_000, "Home"], [62_500, ""]]);
    expect(file.lines[0]!.words!.map((w) => w.text)).toEqual(["Rock ", "& ", "rol", "ling"]);
    expect(file.lines[0]!.words![2]).toMatchObject({ t: 11_000, d: 300 });
  });
  it("ignores files that only time whole lines", () => {
    expect(parseTtml('<body dur="10.0"><p begin="1.0" end="2.0">Hey</p></body>')).toBeNull();
    expect(parseTtml("nonsense")).toBeNull();
  });
  it("accepts only the same recording of the same song", () => {
    expect(agrees(file, track, known(""))).toBe(true);
    expect(agrees(file, track, { kind: "none" })).toBe(true);
    expect(agrees(file, track, known("something else entirely"))).toBe(false);
    expect(agrees(file, track, { kind: "instrumental" })).toBe(false);
    expect(agrees(file, { ...track, durationMs: 210_000 }, known(""))).toBe(false);
    const long = { ...file, lines: [...file.lines, { t: 70_000, text: "Again" }] };
    expect(agrees(long, track, { kind: "synced", lines: long.lines.map((l) => ({ t: l.t + 4000, text: l.text })) })).toBe(false);
  });
  it("lets the last word finish before the next line takes over", () => {
    const words = [{ t: 1000, d: 900, text: "slow" }];
    expect(cueTimes([{ t: 1000, text: "slow", words }, { t: 2000, text: "b" }, { t: 5000, text: "c" }], 250)).toEqual([750, 1900, 4750]);
  });
  it("measures how much of a word is sung", () => {
    const word = { t: 1000, d: 400, text: "a" };
    expect([900, 1000, 1200, 1400, 9000].map((p) => sungPart(word, p))).toEqual([0, 0, 0.5, 1, 1]);
    expect(sungPart({ ...word, d: 0 }, 1000)).toBe(1);
  });
  it("formats times", () => expect([0, 65_900, 3_723_000].map(formatTime)).toEqual(["0:00", "1:05", "1:02:03"]));
});
