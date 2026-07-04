#!/usr/bin/env node
/*
 * Generates ../public/index.html from:
 *   - template.html : the TwitchTV design's <x-dc> template (imported from the
 *                     Claude Design project), curated with the small live-mode
 *                     hooks baked in (player slot, category-badge gating, official
 *                     Twitch glitch logo, bigger keyboard, chat composer overlay).
 *   - component.js  : the design's component logic, extended with live Twitch
 *                     (data, player, IRC, device-code auth, chat send, perf).
 *
 * The x-dc runtime reads the component from an inline <script data-dc-script>,
 * so the component MUST be inlined. Edit the two files, then run:
 *
 *   node build/assemble.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

const here = __dirname;
const tpl = fs.readFileSync(path.join(here, 'template.html'), 'utf8');
const comp = fs.readFileSync(path.join(here, 'component.js'), 'utf8');
const outPath = path.join(here, '..', 'public', 'index.html');

if (comp.indexOf('</script>') !== -1) throw new Error('component.js contains </script> — would break the inline script');
// sanity: the live hooks the component relies on must exist in the template
for (const must of ['id="dc-player-slot"', '{{ composeBar.fid }}', '{{ composing }}', '{{ qrStyle }}', 'twitch<span']) {
  if (tpl.indexOf(must) === -1) throw new Error('template.html missing expected hook: ' + must);
}

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>twitchtv — Twitch for the big screen</title>
<style>
  html,body,#dc-root{height:100%;margin:0;background:#0e0e10}
  #dc-player-slot iframe{width:100%;height:100%;border:0;display:block}
  #ember-banner{position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:2147483647;
    display:none;max-width:80vw;background:rgba(224,36,94,.96);color:#fff;font:600 14px/1.4 Figtree,system-ui,sans-serif;
    padding:10px 16px;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.5)}
</style>
<!-- The Twitch player SDK is loaded lazily, only when you open a stream (see ensureSdk),
     so browse/search/sign-in screens make zero requests to Twitch. -->
</head>
<body>
<div id="ember-banner"></div>
<x-dc>${tpl}</x-dc>
<script type="text/x-dc" data-dc-script>${comp}</script>
<script src="/vendor/react.production.min.js"></script>
<script src="/vendor/react-dom.production.min.js"></script>
<script src="/vendor/qrcode.js"></script>
<script src="/twitch-irc.js"></script>
<script src="/twitch-player.js"></script>
<script src="/vendor/support.js"></script>
</body>
</html>
`;

fs.writeFileSync(outPath, html);
console.log('Wrote ' + path.relative(path.join(here, '..'), outPath) + ' (' + html.length + ' bytes)');
