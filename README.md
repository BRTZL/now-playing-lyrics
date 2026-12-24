# Now playing lyrics

A web page that shows the song playing on your Spotify account with its lyrics, line by line in time with the music. Built for a car screen: large text, dark, no typing. Runs on Cloudflare Workers.

## How it works

- A single Durable Object holds the Spotify login and polls the current song. Every open page shares that one connection, so viewers never sign in.
- Lyrics come from [LRCLIB](https://lrclib.net), a free database that needs no key. Songs without timed lyrics show plain text.
- The page estimates the position between polls and takes its background color from the album cover.

**The page is public.** Anyone with the URL can see what you are playing. The first Spotify account to connect owns the page, and no other account can replace it.

## Set it up

You need a Cloudflare account with a domain, Node.js, pnpm, and Spotify Premium.

1. Create an app in the [Spotify dashboard](https://developer.spotify.com/dashboard) with Web API enabled, the redirect URI `https://<your-domain>/callback`, and your own account on its user list.
2. Install dependencies and create your own config:

   ```sh
   pnpm install
   cp wrangler.jsonc wrangler.production.jsonc
   ```

3. In `wrangler.production.jsonc`, replace `lyrics.example.com` with your domain in both places.
4. Deploy, then add the Spotify credentials:

   ```sh
   pnpm run deploy
   pnpm wrangler secret put SPOTIFY_CLIENT_ID --config wrangler.production.jsonc
   pnpm wrangler secret put SPOTIFY_CLIENT_SECRET --config wrangler.production.jsonc
   ```

5. Open your domain and choose Connect. Spotify ends logins after 6 months, and the page then asks you to reconnect.

## Develop

Copy `.dev.vars.example` to `.dev.vars`, fill it in, and add `http://127.0.0.1:8787/callback` as a redirect URI in the Spotify dashboard.

```sh
pnpm dev
pnpm test
pnpm typecheck
```

Tests run against a local fake of Spotify and need no credentials. One of them calls LRCLIB, so it needs a network connection.

## Before you use it

Spotify's API documentation says "You may not synchronize any sound recordings with any visual media." Check the [Spotify developer terms](https://developer.spotify.com/terms) for your use. This project is not affiliated with Spotify or LRCLIB.
