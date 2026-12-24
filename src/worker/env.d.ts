// Secrets are not in wrangler.jsonc, so `wrangler types` cannot know about them.
interface Env {
  /** Set only when the address cannot be taken from the request, as with local proxies. */
  PUBLIC_URL?: string;
  SPOTIFY_CLIENT_ID?: string;
  SPOTIFY_CLIENT_SECRET?: string;
  SPOTIFY_FAKE_URL?: string;
}
