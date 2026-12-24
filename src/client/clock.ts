import type { Line } from "../shared/types.ts";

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

/** Index of the line being sung, or -1 before the first one. */
export function activeLine(lines: Line[], positionMs: number): number {
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (lines[mid]!.t <= positionMs) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}
