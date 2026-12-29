# Friday website

[Handbook](README.md) / [Live site](https://yamiyang.github.io/friday/)

The public site lives in `website/`. It uses plain HTML, CSS and JavaScript. The browser simulates a package manifest change. It has no model client, shell or connection to a worker. Keep API keys, profiles and real tool output out of the site.

**Try demo** and **Replay** reveal a sample provider update in purple, then show the tool request. With reduced motion enabled, the transcript appears immediately. Approval displays the tool result in teal and the reply in green. Denial shows only the cancellation message. Replay and destination changes clear the previous outcome.

## Preview and verify

From the repository root, run the static tests and serve the checkout on loopback.

```sh
node --check website/app.js
node --test tests/site.mjs
python3 -m http.server 7846 --bind 127.0.0.1
```

Open [the local preview](http://127.0.0.1:7846/website/). Keep asset URLs relative so that the site also works at the GitHub Pages project path.

In a second terminal, run the browser checks with an isolated Playwright installation.

```sh
tools=$(mktemp -d)
npm install --prefix "$tools" --no-audit --no-fund --ignore-scripts playwright@1.60.0
"$tools/node_modules/.bin/playwright" install chromium --only-shell
NODE_PATH="$tools/node_modules" node tests/site.browser.cjs
```

For WebKit, install `webkit` with the same Playwright executable and pass `webkit` to the test script. Set `SITE_URL` to verify a deployed copy. The suite checks six viewport sizes, menu navigation, the local project, Docker and SSH examples, progress animation, reduced motion, approval, denial, result visibility, replay and copying with clipboard access both granted and denied.

## Publish

The [website workflow](../.github/workflows/website.yml) checks site changes on pull requests and pushes to main. Only main can publish. The deployment contains the contents of `website/`. The release badge, build link and install command must all refer to the same published CLI build. Update them together after verifying the new release asset and its checksum. Keep the current project as the initial example. Explain that a saved destination overrides the default and a local write persists.

Keep the preview image at 1200 × 630 pixels. The pixel illustrations are original artwork for Friday. The Latin variable fonts are Geist and Geist Mono from Fontsource. Keep both SIL Open Font License files next to the fonts when distributing the site.
