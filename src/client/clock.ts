import type { Line, Word } from "../shared/types.ts";

/** Reports closer than this to the local estimate are network jitter, not a seek. */
const JITTER_MS = 1200;

/** Estimates the playback position between server reports. */
export class Clock {
  private base = 0;
  private at = 0;
  private playing = false;

  set(progressMs: number, playing: boolean, now: number): void {
    this.base = progressMs;
    this.at = now;
    this.playing = playing;
  }

  /** Eases small corrections in so lines do not flicker back and forth; seeks and pauses apply at once. */
  correct(progressMs: number, playing: boolean, now: number): void {
    const drift = progressMs - this.position(now);
    const smooth = playing && this.playing && Math.abs(drift) < JITTER_MS;
    this.set(smooth ? this.position(now) + drift * 0.3 : progressMs, playing, now);
  }

  position(now: number): number {
    return this.playing ? this.base + (now - this.at) : this.base;
  }
}

/** When each line takes over: up to `leadMs` early, but not while the words of the line before are still being sung. */
export function cueTimes(lines: Line[], leadMs: number): number[] {
  return lines.map((line, i) => {
    const last = lines[i - 1]?.words?.at(-1);
    return last ? Math.max(line.t - leadMs, Math.min(line.t, last.t + last.d)) : line.t - leadMs;
  });
}

/** Index of the line being sung, or -1 before the first one. */
export function activeLine(cues: number[], positionMs: number): number {
  let low = 0;
  let high = cues.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (cues[mid]! <= positionMs) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

/** 3:07, or 1:02:03 from an hour up. */
export function formatTime(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return minutes < 60 ? `${minutes}:${seconds}` : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${seconds}`;
}

/** How much of a word has been sung, from 0 to 1. */
export function sungPart(word: Word, positionMs: number): number {
  if (positionMs < word.t) return 0;
  return word.d > 0 ? Math.min(1, (positionMs - word.t) / word.d) : 1;
}
