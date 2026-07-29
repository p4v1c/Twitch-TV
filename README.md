# twitchtv 📺

A **controller-first Twitch client for the big screen.** twitchtv is the
[`TwitchTV.dc.html`](https://claude.ai/design/p/e1eb7b88-e969-499c-9dee-3fe196ee5030)
design concept wired up to **real Twitch**:

- 🎮 **D-pad / gamepad / remote navigation** — every element is reachable with arrow
  keys or a controller. No mouse needed.
- 🔐 **Sign in from your phone** — Twitch **Device-Code** flow (scan a QR or type a
  short code at `twitch.tv/activate`). No password typing on the TV.
- 📺 **Real live streams** via the official [Twitch embed player](https://dev.twitch.tv/docs/embed/video-and-clips/).
- 🔎 **Real data** — top streams, categories, per-game directories, and search ([Helix API](https://dev.twitch.tv/docs/api/)).
- 💬 **Real chat — read *and* post.** Live messages render in-UI; signed in, you can
  write comments with the on-screen keyboard.
- ⭐ **Following** — your real followed channels that are live (or a local favourites
  list as a guest).
- ⚙️ **Profiles, sign-out, quality control** for weaker devices.

Inspired by [SmartTwitchTV](https://github.com/fgl27/SmartTwitchTV).

---

## Quick start (demo mode — zero setup)

```bash
node server.js
```

Open **http://localhost:8097**. Arrow keys move, **Enter** selects, **Esc/Backspace**
goes back. With no credentials it runs in **demo mode** (the prototype with mock data) —
choose **Browse as guest** on the sign-in screen to explore. Requires **Node 18+**; no
`npm install` (React + a tiny QR encoder are vendored).

---

## Going live (real Twitch)

1. **Create a Twitch app** at <https://dev.twitch.tv/console/apps> (your Twitch account
   needs 2-factor enabled). Set **OAuth Redirect URL** to `http://localhost:8097`,
   **Category** *Application Integration*, **Client Type** *Confidential*. Copy the
   **Client ID** and generate a **Client Secret**.
2. Put them in `config.json` (copy `config.example.json`):
   ```json
   { "clientId": "YOUR_CLIENT_ID", "clientSecret": "YOUR_CLIENT_SECRET", "port": 8097 }
   ```
   …or as env vars: `TWITCH_CLIENT_ID=… TWITCH_CLIENT_SECRET=… node server.js`.
3. Start the server → the console prints `twitchtv (live Twitch)`.

No special scopes or app review are needed for browsing — the server uses a
client-credentials *app token* for public data. **Signing in** additionally requests
`user:read:follows chat:read chat:edit` via the device flow (see below).

### Sign in (no typing)

On the **Sign in** screen the app shows a **QR code** and a short **code**. Scan the QR
(or go to `twitch.tv/activate`) on your phone, enter the code, approve. The TV polls and
signs you in automatically. Your token is stored locally in `.twitch-user.json`
(git-ignored) so you stay signed in. Signing in unlocks:

- **Following** — your real followed channels that are live.
- **Posting in chat** — focus the chat bar on a stream → on-screen keyboard → **Send**.
- **Profile + Sign out** from the account screen.

> Sign-in is **code-only** by design: Twitch doesn't allow third-party apps to accept a
> username/password, so the device-code flow is the only (and the recommended) path.
> The **Subscribe** button is decorative (subscribing needs a logged-in payment flow).

---

## Watch on a TV (HTTPS)

Twitch's player only loads over **HTTPS** for any non-`localhost` host. To watch from a
separate TV:

```bash
./start-tv.sh          # generates a self-signed cert (cert/) and serves HTTPS
```

On the **same machine**, `https://localhost:8097` works with no further setup — accept
the one-time certificate warning (Chrome: *Advanced → Proceed*; Firefox: *Advanced →
Accept the Risk*).

> ### ⚠ Reaching EmberTV from another device
>
> EmberTV binds **127.0.0.1** by default, and that default is a security boundary, not
> a nuisance. **No route here is authenticated.** Once you have signed in, the OAuth
> token (`chat:edit`) is stored in `.twitch-user.json` and *every* route acts as your
> Twitch account — so anyone who can reach the port can post to chat as you, read your
> profile and following list, or sign you out. A single `curl` is enough.
>
> To watch from a separate TV, put an **authenticating reverse proxy** in front of
> EmberTV and leave the bind on loopback. Set `BASE_PATH` to the prefix you mount it
> under (e.g. `BASE_PATH=/twitch` for `https://box:8443/twitch/`) — the client is built
> from absolute URLs, so EmberTV strips the prefix itself and a proxy-side path strip
> would break every asset. Pass the original `Host` through: the CSRF guard accepts a
> POST only when the `Origin` host matches it. GameCore does exactly this; see
> `install/Caddyfile` there for a working route.
>
> Setting `HOST=0.0.0.0` puts your Twitch account on the LAN. EmberTV prints a warning
> at startup when you do.

### Run at boot (systemd autostart)

On a dedicated box (e.g. a living-room machine with the project in `/opt/Twitch-TV`),
install the user service once:

```bash
./install-autostart.sh
```

This writes and enables `~/.config/systemd/user/embertv.service`, which runs
`start-tv.sh` (HTTPS, port from `config.json`, 8097 by default) at every login and
restarts it on failure. Useful commands:

```bash
systemctl --user status embertv      # state
journalctl --user -u embertv -f      # live logs
systemctl --user restart embertv     # restart
./install-autostart.sh --uninstall   # remove
```

Gamepad navigation on the box is handled system-wide by
[gamepad-tv-bridge](https://github.com/p4v1c/gamepad-tv-bridge) (a daemon that
translates gamepad input to keyboard events, with a `twitch_tv_local` profile) —
the in-page JS gamepad loop was removed in favour of it.

---

## Controls

| Action | Keyboard | Gamepad |
|---|---|---|
| Move focus | Arrows | D-pad / left stick |
| Select / type a key | Enter / Space | A |
| Back / cancel compose | Esc / Backspace | B |

On a stream: focus the on-screen controls to **play/pause, mute, captions, theatre,
toggle chat, fullscreen, follow**, and the **chat bar** to write a comment.

URL params: `?screen=home|search|games|following|settings|signin|account`,
`?watch=<login>` to deep-link a stream, `?accent=%2300c2a8` to recolour.

---

## Performance

- **Chat is batched** — incoming messages buffer and flush ~4×/second, so a busy
  channel (tens of messages/second) doesn't trigger a re-render per message. The list is
  capped at 80 lines.
- **Lower video quality** — Settings → *Lower video quality (smoother)* caps the player
  at ~480p, which helps a lot on a weak device/VM. Default is auto.
- The UI is the design's own React-based runtime; live behaviour is additive and falls
  back to demo data (with a banner) if a request fails.

---

## Project layout

```
server.js              Zero-dependency Node server: static host + Helix proxy
                         (app token) + Device-Code auth + token refresh/persist.
public/
  index.html           Generated page (template + inlined component + runtime).
  twitch-player.js     Wrapper around the official embed player (+ quality).
  twitch-irc.js        Twitch IRC over WebSocket: anonymous read, authed send.
  vendor/              React + ReactDOM + the design's x-dc runtime + a QR encoder.
build/
  template.html        Imported design template (source of truth, curated).
  component.js         Component logic: demo + live. Source of truth.
  assemble.js          node build/assemble.js → regenerates public/index.html.
```

After editing `build/template.html` or `build/component.js`, run `node build/assemble.js`.

## Privacy

- **We add no analytics or trackers** — no Google Analytics, no telemetry, no pixels.
  React, the QR encoder, and the runtime are **vendored locally**.
- **Fonts are self-hosted** (`public/vendor/fonts/`) — no requests to Google.
- The **Twitch player is loaded lazily**, only when you open a stream, so the browse /
  search / sign-in screens make **zero** requests to Twitch.
- Live data goes through *your* server, so your browser never talks to the Twitch API
  directly (only the server's IP does). Thumbnails do load from Twitch's image CDN.
- **Unavoidable:** while you're *watching*, the official Twitch player iframe runs
  Twitch's own analytics/ad telemetry. That lives inside their iframe; the only way to
  remove it is to abandon the official player, which would break Twitch's terms.

## Notes

- All data uses **official, public Twitch APIs** — no scraping or unofficial stream extraction.
- `config.json` and `.twitch-user.json` hold secrets/tokens and are git-ignored.
- Twitch, the Twitch glitch logo, the embed player, and Helix are products of Twitch Interactive, Inc.
