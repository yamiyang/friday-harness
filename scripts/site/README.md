# Friday website

The entire interface uses [Muser](https://github.com/yamiyang/muser). The browser supplies canvas hosts, native scrolling, keyboard accessibility, the clipboard and URL history. No application server or CDN is required. The interactive examples never access a Friday profile or contact a provider.

| File            | Responsibility                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------------- |
| `app.js`        | Mount the Muser roots and coordinate navigation, state and animation                            |
| `paint.js`      | Shared Muser surfaces, keyed control children, hit testing, accessibility and Muser Text layout |
| `home.js`       | Muser UI NavigationBarPainter, hero composition, device controls and callouts                   |
| `entrance.js`   | First-viewport composition for the particle animation from the Muser website                    |
| `mark.js`       | Orange asterisk shared by the wordmark and instrument surfaces                                  |
| `machine.js`    | Muser Three stage, lighting, enclosure geometry and displays                                    |
| `sections.js`   | Interactive architecture, demos, setup and footer                                               |
| `projects.json` | Bilingual project descriptions, repository links and installation recipes                       |

Each canvas root is a Muser Element. The controls use `useElement` and receive pointer events through Muser. A retained Muser Three scene supplies the device image to the home surface. The stage picks the visible mesh under each pointer or touch. Tap the display for a smile, the dial or waveform to cycle tempos, or the power switch to toggle the displays. Drag the assembled case to turn it. These interactions only affect the illustration. The animation pauses outside the viewport. Reduced motion skips the entrance and idle animation. Devices without WebGL 2 use three locally rendered views. Keyboard controls in canvas fallback content provide navigation, commands and the main view controls. Browser text selection and search have limited support for canvas text. Each command block provides a copy action.

The interactive Psyche panel in `psyche.js` uses `pulse.js` to illustrate a single outcome from [Friday Being](https://github.com/yamiyang/friday-being/blob/main/packages/being/src/psyche.ts). The calculation isolates a delivered reply or an interruption. For the repeat case it assumes three immediately preceding positive outcomes for the same strategy and domain. It excludes the baseline, earlier contributions, social feedback, rest and recovery. It never reads a live profile.

Each architecture tab has a direct link (`#agent`, `#being` or `#chat`). The diagram, text and demo link share the selected project. The Being and Chat examples follow the same release check across conversations. To change the Harness or Chat diagram, edit the three rows of `flow` in `projects.json`. Each row has one or two bilingual labels. The zero-based `focus` selects the highlighted row.

## Build

Edit the sources here. The published `website/app.js` is generated. The [Muser checkout](https://github.com/yamiyang/muser) used for this build is `00031c8dc04c23477453e96f7e26eddb335a6092` with its pinned Muser Text and Muser UI submodules. Follow the checkout's setup instructions to build Muser, Muser Text and Muser Three. From the Friday Harness repository root run the following commands.

```sh
node scripts/site/build.mjs /path/to/muser
node scripts/site/posters.cjs /path/to/muser
node scripts/site/offline.mjs /tmp/Friday.html
```

Update posters when geometry or lighting changes. The exporter renders the same component in Playwright Chromium. Keep the license files and source digest with the published bundle.

## Verify

Serve the site on loopback and open the preview address.

```sh
python3 -m http.server 7846 --directory website --bind 127.0.0.1
```

With Playwright and its browsers installed, run the following checks in another shell.

```sh
export SITE_URL=http://127.0.0.1:7846/
node --test tests/site.mjs
node tests/site.browser.cjs
node tests/site.browser.cjs webkit
```

The browser tests check the opening transition, sample navigation and display pixels, tap the 3D controls on a touch viewport, click the painted controls, exercise both locales, verify offline posters at pixel level, and check the keyboard and clipboard fallback. The Pages workflow checks the site under a repository subpath and publishes only the contents of `website/` after successful verification on main.
