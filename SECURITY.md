# Security

## Reporting a problem

Please do not report security problems in public issues. Use GitHub's private reporting instead: on the repository page, open the **Security** tab and choose **Report a vulnerability**. Describe what you found and how to reproduce it. You will get an answer as soon as possible.

## How the app protects itself

- Everything the page receives from outside (Google, saved settings) is checked before use and shown as text, never as HTML. Panorama ids, dates and copyrights from Google must have the expected form; `tests/hostile.js` checks this with hostile answers. `tests/stored.js` does the same with hostile values saved in the browser (your own distributions, presets, the camera view, the history) and in settings files.
- A Content Security Policy only lets the page's own scripts run, plus Google's Street View script. The build fingerprints the page's scripts, so changed or injected scripts are refused. The page may only connect to Google's Maps service and its own site; from its own site it fetches only the map of towns and villages (for "Town or countryside") and the tiles of the landscape and terrain maps (for "Landscape" and "Terrain"), and only with each file's integrity value, so a changed file is refused. The split build (`dist/split/`, scripts and styles as files on the page's own server) allows scripts from that server and Google's; every script and style sheet tag carries its file's fingerprint (`integrity`), so a file changed on the server or on the way is refused, and no script is written into the page.
- Hidden coverage (a prototype, `hidden-coverage/`) loads no Google script and needs no key. Its policy lets it connect only to `maps.googleapis.com` and `www.google.com`, and show pictures only from the map tiles and `maps.googleapis.com` (the blue lines). It asks addresses Google does not document; every answer is checked before use and shown as text (`tests/hidden.js`).
- The page refuses to run inside another site's frame.
- The country distributions from Vali are checked by `tools/vali.js` and built into the page; the page never contacts GitHub. The monthly update only proposes changes as a pull request for the owner to review. Its checks (which run the npm packages) have no write access; the job that pushes the branch and opens the pull request runs no outside code. `tools/vali.js` refuses shares that are out of range.
- No libraries are loaded from CDNs at runtime; they are embedded by the build (Leaflet, country-coder, the land map from world-atlas), pinned to exact versions and covered by the script fingerprints.
- API keys are never committed. The site's Google key is added at publish time from a GitHub secret. It is visible in the published page, as for any browser app, so it must be restricted in the Google Cloud console to the site's address and to the Maps JavaScript API, with a daily quota.
- A visitor's own Google key is kept only for the browser tab, and never shown in error messages.
- An unfinished search (its settings, the locations found and each country's progress) is kept in the visitor's browser only, in IndexedDB, never with the key, and is checked when read back.
- A loaded settings file is treated as untrusted: it is size-limited and must have the expected format, every setting is checked (anything not well-formed gets its default) and shown as text only. Saved settings files never hold the Google key.
- Distributions of one's own and their presets are kept in the visitor's browser only, and checked when read back or loaded from a settings file (only countries with official coverage, shares in range, names cut to length and shown as text).
- The history of searches is kept in the visitor's browser only. It holds the search settings, never the key or the results, and is checked when read back.
