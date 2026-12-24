type Side = "left" | "right" | "hidden";

const KEY = "panel";
const PORTRAIT = window.matchMedia("(orientation: portrait)");
const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("#panel-side button"));

let side: Side = "right";

/** Upright screens keep the song on top, so there it is only shown or hidden. */
function show(): void {
  document.body.setAttribute("data-panel", side);
  for (const button of buttons) {
    const value = button.value as Side;
    if (value === "left") button.hidden = PORTRAIT.matches;
    if (value === "right") button.textContent = PORTRAIT.matches ? "On top" : "Right";
    button.setAttribute("aria-pressed", String(value === side || (PORTRAIT.matches && value === "right" && side === "left")));
  }
}

/** Where the song and its controls sit. Remembered by this browser only, so the car and the phone can differ. */
export function setupPanel(onMove: () => void): void {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "left" || saved === "hidden") side = saved;
  } catch {
    // Storage can be blocked; the choice then lasts until the page closes.
  }
  for (const button of buttons) {
    button.onclick = () => {
      side = button.value as Side;
      try {
        localStorage.setItem(KEY, side);
      } catch {
        // As above.
      }
      show();
      onMove();
    };
  }
  PORTRAIT.addListener(show);
  show();
}
