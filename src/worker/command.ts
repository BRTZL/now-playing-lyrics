import type { Command } from "../shared/types.ts";

export function parseCommand(body: unknown): Command | null {
  if (typeof body !== "object" || body === null || !("action" in body)) return null;
  const { action } = body;
  if (action === "play" || action === "pause" || action === "next" || action === "previous") return { action };
  if (action !== "volume" || !("volume" in body)) return null;
  const { volume } = body;
  return typeof volume === "number" && Number.isInteger(volume) && volume >= 0 && volume <= 100 ? { action, volume } : null;
}
