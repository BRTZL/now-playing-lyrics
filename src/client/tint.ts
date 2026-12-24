/** Most common vivid hue in the cover, or a near-neutral when the cover has no real color. */
export function tintOf(pixels: Uint8ClampedArray): { h: number; s: number } {
  const buckets = Array.from({ length: 24 }, () => ({ weight: 0, x: 0, y: 0 }));
  let vivid = 0;
  const count = pixels.length / 4;
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i]! / 255, g = pixels[i + 1]! / 255, b = pixels[i + 2]! / 255;
    const max = Math.max(r, g, b);
    const chroma = max - Math.min(r, g, b);
    if (chroma < 0.12) continue;
    const sector = max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
    const angle = (sector * Math.PI) / 3;
    const bucket = buckets[Math.floor(sector * 4) % 24]!;
    bucket.weight += chroma;
    bucket.x += Math.cos(angle) * chroma;
    bucket.y += Math.sin(angle) * chroma;
    vivid += chroma;
  }
  const strength = vivid / count;
  if (strength < 0.02) return { h: 40, s: 4 };
  const top = buckets.reduce((a, b) => (b.weight > a.weight ? b : a));
  const h = Math.round(((Math.atan2(top.y, top.x) * 180) / Math.PI + 360) % 360);
  return { h, s: Math.round(Math.min(48, 14 + strength * 130)) };
}

export function applyTint(img: HTMLImageElement): void {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 32;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  try {
    ctx.drawImage(img, 0, 0, 32, 32);
    const { h, s } = tintOf(ctx.getImageData(0, 0, 32, 32).data);
    document.documentElement.style.setProperty("--h", String(h));
    document.documentElement.style.setProperty("--s", `${s}%`);
  } catch {
    // A cover served without CORS headers cannot be read; the previous tint stays.
  }
}
