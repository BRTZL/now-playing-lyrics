# Now playing lyrics

A web page that shows the song you are playing on Spotify with its lyrics, in time with the music. Built for a car screen: large text, dark, big buttons, no typing. You run your own copy on Cloudflare Workers, on the free plan.

![The lyrics page on a car's center screen](docs/in-car.jpg)

![Lyrics filling word by word next to the cover and playback buttons](docs/demo.gif)

| Car or tablet | Lyrics only | Phone |
|---|---|---|
| ![Lyrics beside the cover and controls](docs/car.png) | ![Lyrics across the full screen](docs/lyrics-only.png) | ![Phone layout with the song on top](docs/phone.png) |

The song, words and cover in these pictures are made up for the demo. The car picture is [a public domain photo by Oq10pass](https://commons.wikimedia.org/wiki/File:Tesla_Model_3_Premium_2023_(3).jpg) with a screenshot of the page placed on its screen.

## Read this first

- **This app does things Spotify's rules prohibit.** The [developer policy](https://developer.spotify.com/policy) effective 7 January 2027 says not to create a product "integrated with streams or any other content from another service", "including but not limited to song lyrics" (III.5), and "Do not synchronize any sound recordings with any visual media" (III.6). Read the policy and the [terms](https://developer.spotify.com/terms) and decide for yourself. Spotify can turn off your app's access.
- **Each copy is for one person.** It shows the music of one Spotify account. Friends who want this can run their own copy.
- **Use your own Spotify app.** Never share your client secret or commit it.

This project is not affiliated with Spotify, Tesla, LRCLIB or Better Lyrics.

## What it does

- The page is private. A browser shows your music only after you sign in on it or approve it from your phone, and it then stays signed in.
- The first Spotify account to sign in owns the copy, and no other account can replace it. Spotify ends logins after 6 months; sign in again on one browser and every approved screen works again.
- A car or TV can sign in without typing: choose **Use my phone**, scan the QR code, check that both screens show the same number, and approve.

  <img src="docs/sign-in.png" alt="QR code sign-in screen" width="480">

- Previous, play, pause and next sit under the cover. Volume appears when the playing device allows it.
- **Settings** moves the song panel to the left or right, or hides it for lyrics only. Each browser remembers its own choice.
- Lyrics come from [LRCLIB](https://lrclib.net), a free database that needs no key. Songs without timed lyrics show plain text.

## Set it up

You need a free Cloudflare account and Spotify Premium. You do not need a domain. Either way takes about 10 minutes.

### One click

1. In the [Spotify dashboard](https://developer.spotify.com/dashboard), choose **Create app** and tick **Web API**. The form wants a redirect URI: enter `https://example.com/callback` for now. Then open the app's **Settings** and keep the client ID and client secret at hand.
2. Press the button and paste the two values when Cloudflare asks for them:

   [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/BRTZL/now-playing-lyrics)

3. Cloudflare shows your new address, such as `https://lyrics.<your-subdomain>.workers.dev`. Back in the Spotify app's settings, replace the redirect URI with that address followed by `/callback`.
4. In the Spotify app's **User Management**, add your own name and Spotify email. Add nobody else: until you sign in, anyone on that list could claim the page.
5. Open your address and sign in.

Cloudflare copies this repository to your GitHub account and redeploys whenever you push to it.

### From a terminal

With Node.js and pnpm installed:

```sh
git clone https://github.com/BRTZL/now-playing-lyrics
cd now-playing-lyrics
pnpm install
pnpm go-live
```

`pnpm go-live` logs you in to Cloudflare, deploys, tells you exactly what to enter in the Spotify dashboard, stores your credentials as encrypted Worker secrets, and checks that sign-in is wired up. It is safe to run again.

To do it by hand instead: `pnpm run deploy`, then `pnpm wrangler secret put SPOTIFY_CLIENT_ID` and `pnpm wrangler secret put SPOTIFY_CLIENT_SECRET`.

### Use your own domain

The domain has to be on your Cloudflare account. Copy `wrangler.jsonc` to `wrangler.production.jsonc`, which git ignores, and change these keys:

```jsonc
"workers_dev": false,
"routes": [{ "pattern": "lyrics.example.com", "custom_domain": true }],
```

Then run `pnpm go-live --config wrangler.production.jsonc`, and later `pnpm run deploy --config wrangler.production.jsonc` for updates.

### Word-by-word lyrics

By default the whole line lights up. With `WORD_TIMING` set to `"on"`, words fill as they are sung when the [Better Lyrics API](https://github.com/better-lyrics) has timing for the song. That API is unofficial, gives no promise of access to other projects, and has no timing for many songs. It is off by default for that reason.

## What is stored

Everything stays in your Cloudflare account:

- Your Spotify login and account ID, and a hash of each signed-in browser's token.
- A cache of lyrics for songs you played, and QR sign-ins that are waiting for approval.

**Settings > Sign out** signs out one browser. **Settings > Disconnect Spotify** signs out every browser and deletes all of the above at once. The next account to sign in then owns the copy.

Song title, artist, album and length are sent to LRCLIB to find lyrics, and to the Better Lyrics API if you turn it on.

## Develop

Copy `.dev.vars.example` to `.dev.vars`, fill it in, and add `http://127.0.0.1:8787/callback` as a redirect URI in the Spotify dashboard.

```sh
pnpm dev
pnpm test
pnpm typecheck
```

Tests run against a local fake of Spotify and need no credentials. Some call the lyrics sources, so they need a network connection.

## License

[MIT](LICENSE)
