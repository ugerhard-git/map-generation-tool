# Map Generation Tool

Builds maps for [map-making.app](https://map-making.app) and GeoGuessr: random official Google Street View locations in one or more countries, a continent or the whole world, optionally only where Street View shows no road name, not on a major road (recognised from the road numbers Google shows, in 94 countries), where the coverage ends (one arrow), at intersections (three or more arrows) or where there are no arrows at all, where the photos are from a certain period (month and year), from certain camera generations (Gen 4, Gen 2/3 or the low-quality "bad camera") or without bad camera (using an older photo at the spot instead, where there is one), or any mix of these. The first camera generation (Gen 1) is always left out.

Two more tools live in this repository: **[Unofficial](#unofficial)** finds random _unofficial_ Street View coverage instead, such as photospheres, drone shots and road coverage that Google did not take itself, and **[Distribution](#distribution)** shows how the locations of any map file are spread over countries and continents, and downloads the numbers.

**Work in progress.** See [the plan](docs/plan.md) for what comes next.

## How it works

1. **Choose where, what to look for and how many** (up to 130,000). Where is one or more countries, a continent or the whole world. Everything beyond that (the filters: road names, arrows, the photo period and camera; the distribution, the photo period (month and year) and bad camera, the search radius, the map name and tags) are in closed "More options" sections, each showing what is set; a "?" next to a setting explains it.
2. **Share between countries.** With more than one country, the locations are shared between them like in a well-known GeoGuessr map you choose (An Arbitrary World by default, A Community World, A Balanced World and others), using the country distributions from [Vali](https://github.com/slashP/Vali) by slashP. A table shows how many each country gets. You can also make your own distribution, starting from one of these or with equal shares for every country: enter each country's share as a percentage, or an exact number of locations, in the table (the × next to a share takes a country out), and save it as a preset in your browser ("Your maps").
3. **Random spots.** The page picks random spots on land inside each country (the country borders reach far out to sea, so a built-in land map keeps spots out of the water) and asks Google for the nearest official panorama within a chosen radius.
4. **Check the arrows.** A panorama whose arrows carry no street name has no road name; one whose arrows carry the number of a major road, such as "B87" in Germany, is on a major road (`src/data/major-roads.json`, written by hand from search logs); a panorama with a single arrow is where the coverage ends, one with three or more is an intersection, one with none is a photo on its own; its date gives the month and year of the photos (Google's default photos at that spot, normally the newest). Under "Photos", "Source" can keep only the panoramas Google marks "scout" (trails, ski slopes and other special collections, indoors too; about 1 in 50 of what random spots find), read with one more request to Google per panorama that needs no key. Matching locations at least 100 m apart are kept. At the end of the coverage, the camera faces where it stops. Under "Camera view" you can instead choose the camera's direction relative to the Street View car (front, right, back, left or anything in between) or a random one, anywhere or within a range around the car, and how far it tilts up or down, fixed or random within a range; you set both on drawings of the car. The zoom, too, can be set for every location or be random within a range. A country where matching locations are too rare gives up after a set number of tries; you can then fill the gap from the other countries. Giving up can be switched off, so the search keeps trying until it has every location or you stop it.
5. **Export** as a map-making.app JSON file, at the end or after stopping the search. The download button shows the file's size; over the size limit (20 MB by default, as for Discord uploads) you can make it smaller, each country keeping its share, by an even spread (dropping the locations closest to others) or at random, and undo it. The map on the page shows the first 20,000 locations, to stay quick; the file has all of them. Each location gets its country code and the tags you tick: the country (ticked by default; its tag comes from the owner's list in `src/data/country-tags.json`, such as "USA" and "UAE"; a territory such as Puerto Rico gets its own name and its country's tag by default, or one of the two, as chosen under "Tag territories with"), "No road name", "Dead end" and "Intersection" (each a separate option) where they apply, and the date of the photos, as the year (2023) or month and year (04-2023), and the camera (Gen 4, Gen 2/3, Bad camera), Google's source word ("Source: scout", "Source: launch"), and "Indoor" where Google gives a floor of a building (a hint: about 7 of 8 such panoramas are inside, and about a third of indoor ones have no floor). The last two must be ticked before the search, as they need one more request per location.

While a search runs, the status line shows a forecast of the time left, learnt from how fast it finds locations in each country. The counters below it show how long the search has been running.

A search you stop can be continued from where it stopped, as long as its settings stay the same (the map name, tags and size limit may change); with changed settings, a new search starts from scratch, and the page says so. A long search is also saved in your browser as it runs: if you close the tab, you can continue it, or download what it found, the next time you open the page.

Your last 20 searches are kept in your browser (only their settings, never the key), so you can run one again or reuse its settings under "History".

Under "Settings file" you can save all your settings to a file (`….settings.json`, readable in any text editor) and load them again later, or give them to someone else. The file never holds your Google key.

It runs entirely in the browser as a single HTML page. There is no server of its own. It shares much of its code with [Lookout (osm-tool)](https://github.com/ugerhard-git/osm-tool).

**Use it here: [ugerhard-git.github.io/map-generation-tool](https://ugerhard-git.github.io/map-generation-tool/)**

## Unofficial

**Use it here: [ugerhard-git.github.io/map-generation-tool/unofficial](https://ugerhard-git.github.io/map-generation-tool/unofficial/)**

The second tool builds map-making.app maps of random **unofficial** Street View locations: everything Google shows that Google did not take itself. It works like the Map Generation Tool and shares most of its code, with these differences:

- **Every country and territory** can be chosen, Antarctica too, not only those with official coverage. The continents are the UN regions.
- **Distributions:** by land area (the default), population, population density (people per km² of land) or in equal shares, besides your own. The whole world leaves out Antarctica unless you choose it. With population density, small crowded places such as Singapore and Monaco get the most, so it suits a few countries better than the whole world.
- **The lookup:** Google can be asked for its own coverage only, but not for unofficial coverage only. So each random spot asks for the nearest photo of any kind, and keeps it only if it is not Google's own. Where Google's own coverage is nearer, it hides any unofficial photo next to it, so most locations are found away from Google's roads, and a search takes far longer. Indoor photos are found too: Google does not say which photospheres are indoors.
- **Filters:** the photo period, whole 360° photos only, the image size, with or without arrows (connected to other photos, or a photo on its own), and uploaders to leave out or to keep only. No road names or cameras.
- **Tags:** the country, the uploader's name, "Arrows" or "No arrows", and the date.
- **Giving up:** a country gives up after 5,000 random spots in a row without a new location (2,000 in the Map Generation Tool), as unofficial coverage is rarer.
- **No camera view:** every location faces as the photo faces (the middle of the photo), level, at zoom 0. The settings for direction, tilt and zoom are left out, to keep the page simple.

Its settings are saved in your browser apart from the Map Generation Tool's, and each tool has its own history and settings files.

## Distribution

**Use it here: [ugerhard-git.github.io/map-generation-tool/distribution](https://ugerhard-git.github.io/map-generation-tool/distribution/)**

The third tool reads one map-making.app map file (JSON) and counts its locations per country, territory and continent, with each one's share of the whole map. It needs no Google key: the file is read in your browser and never uploaded.

- **Three views:** every country and territory on its own (Puerto Rico apart from the United States); countries with their territories counted in (France's overseas departments, Hong Kong, Macao, Åland and Svalbard still stay on their own; the table lists what each country took in); and continents, where a territory counts where it lies (Réunion in Africa). The table sorts by any column.
- **Which country:** the country code in the map file, which map-making.app takes from Google; where a location has none, the country at its position (from country-coder's borders, which reach out to sea). A location coded as a country but lying in one of its territories (coded US, in Puerto Rico) counts as the territory.
- **Downloads:** the view shown as CSV, in the order shown, with numbers written as your spreadsheet expects them (decimal point and commas between columns, or decimal comma and semicolons; by default as in your browser), all views as an Excel file with one tab each and an "About" tab, which Google Sheets imports with its tabs, and all views as an HTML page with share bars, to open, keep, print or put online (it has no scripts and loads nothing). A button copies the view shown as a plain HTML table, to paste into a forum post or a web page.
- **Country tags:** the map file downloads again with each location's country as a tag, the same tags as the Map Generation Tool's (your list, such as "USA"), with the same "Tag territories with" choice (both, own name or their country; France's overseas departments, Hong Kong, Macao, Åland and Svalbard always get their own name). Everything else in the file stays, tags the locations already have included, and a missing country code is filled in from the position; a code the file has is never changed.
- **Make a map like this one:** a settings file for the Map Generation Tool with the map's countries and territories (each on its own, as that tool lists them) and their shares as percentages, as a distribution of your own, and the map's number of locations. Load it there under "Settings file"; settings it does not name go back to their defaults. Places that tool cannot search (no official coverage, or no country) are left out, and the page says which.

## Hidden coverage

The fourth tool, at `hidden-coverage/`, looks for official Street View panoramas that exist but cannot be clicked on Google Maps, and sorts them by what hides them:

- **Listed only:** no blue line and no click opens it, but Google lists it for its map tile (what the "Zoom" provider of other generators finds).
- **Direct link only:** no blue line, no click, not listed. Only its link, or a panorama next to it, leads there (much of Google Arts & Culture).
- **Blue line, not clickable:** a blue line is drawn, but a click there opens another panorama or none.
- **Clickable, no blue line**, **Blue line without a panorama** and, for links you give, **No longer exists**.

Put the scan area on the map, move and resize it, and scan it; the tool says beforehand about how many requests and how much time that takes. Or, under "Expert" at the bottom of the panel, paste Google Maps links or panorama ids, or choose a map-making.app map file: each is checked, and the hidden panoramas around it too. A map file comes back reduced to its hidden locations, each with its own position, view and tags. The panoramas of Google Arts & Culture's Street View pages come with the tool, in a list brought up to date once a month: check all of them, or only those added since a month. The panoramas download as a map-making.app file, tagged with their kind, year and Google's source word. "How it works" on the page and the "?" buttons next to every step and setting explain what each does and what the tool can get wrong. It needs no Google key, but it asks addresses of Google that are not documented, so it may stop working without notice. How it decides is in [How the code works](docs/how-the-code-works.md).

## Using it

Open the published page, or build it yourself (below) and open `dist/index.html` (Unofficial: `dist/unofficial/index.html`, Distribution: `dist/distribution/index.html`) in a browser.

A Google API key with the **Maps JavaScript API** enabled is needed for the Street View lookups. Either the site has one built in, or visitors enter their own. A large search makes many requests, so set a daily quota on the key.

## Building

Requires Node.js 20 or newer.

```sh
npm install
npm run build                          # both pages without a key
GOOGLE_API_KEY=your-key npm run build  # both pages with your key built in
```

The build writes one self-contained file for each tool, `dist/index.html`, `dist/unofficial/index.html` and `dist/distribution/index.html`. Each embeds the country-coder country lookup and the Overpass font, the two search tools also the Leaflet map library and a land map made from Natural Earth, and each page has a Content Security Policy that only allows its own scripts to run (Distribution's allows no outside connections at all). The two search tools also share files next to them in `dist/data/`: the map of towns and villages for "Town or countryside" (`settlements.<fingerprint>.bin`), which a page loads only when that is used, the landscape map for "Landscape" (`landscape/<tile>.<fingerprint>.bin`, tiles of 10°) and the terrain map for "Terrain" (`terrain/…`, the same way), of which a page loads only the tiles it looks at, when that is used. These are the only things their policy lets them fetch from their own site.

For hosting the tools on a server of your own, the build also writes them split up, in `dist/split/`: the same pages, `index.html`, `unofficial/index.html` and `distribution/index.html`, with their scripts and styles as files in `dist/split/assets/`. Both pages load the same files for what they share (Leaflet, country-coder, the land map, the font and the shared styles), so a browser that opens both downloads those once; each tool's data and app code is a file of its own. The file names carry a fingerprint, so the server can let browsers keep them for a long time (for example `Cache-Control: max-age=31536000, immutable` for `assets/`). Upload the whole folder, keeping its layout. Its security policy allows scripts from the page's own server and Google's, and every script and style sheet carries its fingerprint, so a changed file is refused.

Never commit a key. The key is inserted by the build from the `GOOGLE_API_KEY` environment variable; the published site gets it from a GitHub secret.

## Tests

```sh
npx playwright install chromium   # once
npm run build
npm test                          # all test files
npm test -- search                # only files whose name starts with "search"
npm run test:split                # all test files, against the split build (dist/split/)
```

The tests drive the page in a headless browser. Google's script and the map tiles are simulated, so they need no network and no key.

## Project layout

| Path                             | What it is                                                                           |
| -------------------------------- | ------------------------------------------------------------------------------------ |
| `src/page.html`                  | The Map Generation Tool's markup and site owner settings                             |
| `src/style.css`                  | The Map Generation Tool's styles                                                     |
| `src/icon.svg`                   | The page icon; `npm run icons` makes the PNG versions next to it                     |
| `src/app.js`                     | The Map Generation Tool's own app code                                               |
| `src/unofficial/`                | Unofficial's markup, styles and own app code                                         |
| `src/distribution/`              | Distribution's markup, styles and app code                                           |
| `src/challenge-helper/`          | Challenge Helper's markup, styles and app code (not linked from the other tools yet) |
| `src/hidden-coverage/`           | Hidden coverage's markup, styles and app code                                        |
| `src/shared/`                    | Code, markup and styles both tools use                                               |
| `src/assemble.js`                | Puts a page's files and the shared parts together                                    |
| `src/build.js`                   | Builds both pages into `dist/`                                                       |
| `src/land.js`                    | Makes the land map for the pages, during the build                                   |
| `src/countries.js`               | Land area, continent and country per place, for Unofficial and Distribution (build)  |
| `src/data/vali.json`             | Country distributions and continents from Vali (generated)                           |
| `tools/vali.js`                  | Updates `src/data/vali.json` from Vali; runs monthly on GitHub                       |
| `src/data/country-tags.json`     | The tag each country gets in the map file (edited by hand)                           |
| `src/data/population.json`       | Unofficial's populations, from Natural Earth (generated)                             |
| `tools/population.js`            | Updates `src/data/population.json` from Natural Earth (by hand)                      |
| `src/data/arts-and-culture.json` | Google Arts & Culture's Street View pages and panoramas (generated)                  |
| `tools/arts-and-culture.js`      | Updates it from the site's sitemap; runs monthly on GitHub                           |
| `src/data/settlements.bin`       | Where the towns, villages and cities are, from the GHSL (generated; see `.json`)     |
| `tools/settlements.js`           | Makes `src/data/settlements.bin` from the GHSL's degree of urbanisation (by hand)    |
| `src/data/landscape/`            | The landscape map, from ESA WorldCover (generated; see `landscape.json` beside it)   |
| `tools/landscape.js`             | Makes the landscape map `src/data/landscape/` from ESA WorldCover (on GitHub)        |
| `src/data/terrain/`              | The terrain map, from the Copernicus DEM (generated; see `terrain.json` beside it)   |
| `tools/terrain.js`               | Makes the terrain map `src/data/terrain/` from the Copernicus DEM (on GitHub)        |
| `tests/`                         | Browser tests, one file per feature area                                             |
| `docs/`                          | [How the code works](docs/how-the-code-works.md), for developers                     |
| `CONTRIBUTING.md`                | How to make a change, and the rules                                                  |
| `SECURITY.md`                    | How to report a security problem, and the protections                                |

## Credits

The country distributions of well-known GeoGuessr maps and the continent lists come from [Vali](https://github.com/slashP/Vali) by slashP (GPL-3.0). Country borders, and Unofficial's continents and territories, come from [country-coder](https://github.com/rapideditor/country-coder), the land map and Unofficial's populations from [Natural Earth](https://www.naturalearthdata.com) (public domain) through [world-atlas](https://github.com/topojson/world-atlas) (ISC), the map from [Leaflet](https://leafletjs.com) and [OpenStreetMap](https://www.openstreetmap.org/copyright). Where the towns and villages are comes from the European Commission's [Global Human Settlement Layer](https://human-settlement.emergency.copernicus.eu/) (GHS-SMOD R2023A; Schiavina, Melchiorri and Pesaresi 2023, Joint Research Centre, CC BY 4.0). The landscape comes from [ESA WorldCover](https://esa-worldcover.org/) 10 m 2021 v200 (European Space Agency; Zanaga et al. 2022, CC BY 4.0). The terrain comes from the [Copernicus DEM GLO-90](https://registry.opendata.aws/copernicus-dem/) (© DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018, provided under COPERNICUS by the European Union and ESA).

## Licence

MIT, see [LICENSE](LICENSE).
