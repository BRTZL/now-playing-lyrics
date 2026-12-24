import type { Word } from "../shared/types.ts";
import { sungPart } from "./clock.ts";

/** Scripts written without spaces must be free to wrap anywhere. */
const UNSPACED = /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u9fff]/;
/** Small backward steps come from clock corrections; hiding them keeps the fill from twitching. */
const HOLD_MS = 600;

/** One <i> per timed part, with the parts of a word kept together on one row by a <b>. */
export function wordNodes(words: Word[]): Node[] {
  const nodes: Node[] = [];
  let group: HTMLElement | null = null;
  for (const word of words) {
    const part = document.createElement("i");
    part.textContent = word.text.trimEnd();
    if (UNSPACED.test(word.text)) {
      nodes.push(part);
      group = null;
    } else {
      if (!group) nodes.push((group = document.createElement("b")));
      group.append(part);
    }
    if (word.text.endsWith(" ")) {
      nodes.push(document.createTextNode(" "));
      group = null;
    }
  }
  return nodes;
}

/** Fills the words of the current line as they are sung. */
export class WordFill {
  private parts: HTMLElement[] = [];
  private shown: number[] = [];
  private words: Word[] = [];
  private position = 0;
  private rtl = false;

  get active(): boolean {
    return this.words.length > 0;
  }

  start(line: HTMLElement | undefined, words: Word[] | undefined): void {
    for (const part of this.parts) part.style.backgroundPosition = "";
    this.words = (line && words) || [];
    this.parts = this.active ? Array.from(line!.querySelectorAll("i")) : [];
    this.shown = this.parts.map(() => 0);
    this.position = -Infinity;
    this.rtl = this.active && getComputedStyle(line!).direction === "rtl";
    if (this.active) line!.classList.toggle("rtl", this.rtl);
  }

  show(position: number): void {
    if (position < this.position && this.position - position < HOLD_MS) return;
    this.position = position;
    this.words.forEach((word, i) => {
      const sung = sungPart(word, position);
      if (sung === this.shown[i]) return;
      this.shown[i] = sung;
      this.parts[i]!.style.backgroundPosition = `${(this.rtl ? sung : 1 - sung) * 100}% 0`;
    });
  }
}
