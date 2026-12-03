# web/

The viewer: a static page that turns a `#d=...` link into twelve cards. No build step, no backend,
no external requests. Deploy this folder as it is (see the main README), or run
`npx llm-wrapped --serve` to open it on `127.0.0.1`.

```
index.html          landing page, story stage, Share Studio
styles.css          page chrome: paper and ink, light and dark
fonts/              Archivo (normal, italic) and Martian Mono, woff2, self-hosted
src/main.js         controller: decodes the link, routing, toggles, handle, roast, downloads
src/cards.js        the twelve cards: pure functions (share data, options) -> HTML + inline SVG
src/story.js        story mode: commentary beside each card, three guess-first quizzes (pure, no DOM)
src/export-png.js   2x PNG export: the card, its stylesheet and the fonts inside one SVG -> canvas
src/web-import.js   ChatGPT / Claude.ai exports, `--json` payloads, and the phone path:
                    memoryPrompt() out, parsePromptReply() back in. All parsed in the tab
src/demo-data.js    an invented year for the demo
src/hash.js         GENERATED copy of ../src/hash.mjs (the #d= codec)
src/core/           GENERATED copies of the other browser-safe modules of ../src/
```

Do not edit `src/hash.js` or `src/core/*`: change the file in `../src/` and run
`node scripts/sync-web.mjs`. The test suite checks that the copies are fresh.

## Contract with the CLI

1. The CLI prints `<viewer-url>#d=<data>`.
2. `<data>` is `base64url(deflate-raw(JSON))` of the compact share object built by `packShare`.
3. The viewer reads `location.hash`, decodes it and renders. URL fragments are not sent in HTTP
   requests, so the data never leaves the device that opens the link.

```js
import { decodeHash, unpackShare } from './src/hash.js';

const view = unpackShare(await decodeHash(location.hash));
// view.totals, view.providers, view.models, view.eras, view.compass.{command,vibe,stack},
// view.peak_chaos, view.heatmap, view.reflexes, view.talk, view.swear_jar, view.survival_odds,
// view.agent (an injected roast), view.handle, view.web (set for chat exports)
```

Optional parameters after the data pick the first view: `&card=1..8`, `&compass=command|vibe|stack`,
`&theme=light|dark`, `&view=studio`. `#demo` loads the demo. Story mode asks three guess-first
questions before cards 2, 4 and 6; `&card=`, `&view=studio`, `&quiz=0` and `?quiz=0` skip them.

`view.is_memory_estimate` is true for a share built from a pasted prompt reply (`wx[6]` in the
compact object). The cards then print "From chat memory" and only what the assistant was asked for.

## PNG export

A card is HTML with fixed pixel dimensions (348 x 590; the summary is 540 x 675). The exporter
serialises the card, wraps it in an SVG `<foreignObject>` with the card stylesheet and the three
font files as base64 data URIs, loads that SVG as an image and draws it on a canvas at 2x. Nothing
inside the SVG points outside it, so the canvas is never tainted. Verified in Chromium; the
warm-up and retry path for engines that decode embedded fonts lazily (Safari) is untested here.
