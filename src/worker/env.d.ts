// Secrets are not in wrangler.jsonc, so `wrangler types` cannot know about them.
interface Env {
  SPOTIFY_CLIENT_ID?: string;
  SPOTIFY_CLIENT_SECRET?: string;
  SPOTIFY_FAKE_URL?: string;
}
