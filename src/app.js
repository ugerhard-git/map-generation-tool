"use strict";
/*
 * Map Generation Tool: the app code.
 *
 * The tool builds map-making.app maps of random official Google Street View locations that match what
 * the visitor chooses: no road name shown, the end of the coverage (one arrow), photos from certain years.
 * Everything runs in the visitor's browser; there is no server of our own. The build (src/build.js) puts
 * this file, the styles, the markup and the Vali data (VALI, from src/data/vali.json) into one page. The
 * plan for the next steps is in docs/plan.md.
 *
 * Most sections are shared with this repository's second tool, Unofficial (see docs/plan.md): they are
 * in src/shared/, and the build puts each in where a line below says "SHARED <file>" (src/assemble.js).
 * Read them as part of this file; a change there changes both tools. This file holds only what is this
 * tool's own: its identity and countries ("data: this tool"), Vali's maps ("step 1: distributions"), its
 * filters, tags and "More options" sections, its checks of a panorama ("what a location must have") and
 * its settings. docs/how-the-code-works.md lists the names the shared code asks each tool for.
 *
 * Much of this file is copied from Lookout (github.com/ugerhard-git/osm-tool), whose src/app.js is the
 * place to look for more shared parts. Copy a part over when a feature here needs it, not ahead of time.
 *
 * HOW A SEARCH RUNS (see startSearch)
 *   1. Step 1 sets where: chosen countries, a continent or the whole world, and with more than one
 *      country, which of Vali's maps decides their shares (areaWeights). splitTotal() turns the shares
 *      and the number from step 3 into a number of locations per country (`searchTargets`), shown in the
 *      table of locations per country (renderShares). Step 2 sets what each location must have (`wanted`:
 *      no road name, end of coverage, photo years), step 3 how many and how far to look around each spot.
 *   2. PARALLEL workers (or as many as "Lookups at the same time" says; runSearch) repeat attempt()
 *      until every country has its number or has given up, or the visitor stops:
 *      pickCountry() chooses a country that still needs locations, randomPointIn() a random spot inside
 *      it (from the country borders built into the page), lookup() asks Google's script for the nearest
 *      official panorama within the radius. The panorama's arrows (`links`) tell whether a road name is
 *      shown and whether the coverage ends; its date tells the year of the photos.
 *   3. A panorama that matches, lies in that country and is at least MIN_SPACING from every location so
 *      far becomes a Location: counted for its country (`foundBy`), drawn on the map (drawLocation, the
 *      first MAX_DRAWN only) and exported (exportJson). paint() keeps the status line, progress, counters
 *      and the table up to date.
 *   4. A country gives up after giveUpAfter() random spots in a row without a new location (miss), unless
 *      giving up is switched off (giveUpOn). If countries fell short, showShortfall() offers to fill the gap from the finished countries (fillGap,
 *      which searches on with the same results) or to keep what was found.
 *
 * MAIN SHARED STATE
 *   chosenCountries  the countries chosen in step 1 (codes), used when the area is "countries"
 *   results          the Locations found so far
 *   searchTargets    for the current or last search: locations wanted per country; foundBy: found so
 *                    far; noSpots: countries where no random spots could be made; gaveUp: countries
 *                    that used up their tries; missesInRow: each country's spots in a row without a find
 *   searchSettings   what the current search looks for, kept for going on after "Fill the gap"
 *   stats            counters for the current search (see emptyStats)
 *   running          true while a search runs; stopRequested asks the workers to finish
 *
 * SAVED IN THE BROWSER (localStorage, each name starts with "mapgen.", see `store`)
 *   scope ("countries", "continent" or "world"), countries (codes; the older single "country" is moved
 *   over on load), continent, distribution (a Vali map, "continent", "own" or "preset:<id>"), own (the distribution of one's own being
 *   edited), presets (saved distributions of one's own), noRoadName, notMajorRoad, arrows ("any", "end", "intersection" or "none"; the older tick box "deadEnd" is moved over on load), yearsOn, yearFrom, monthFrom, yearTo (a year or "now"), monthTo, camGen4, camGen23, camBad, noBadCamera, useOlder, source ("any" or "scout": Google's word for where a photo comes from), target,
 *   radius, giveUpAfter, giveUpOn, viewDirection, carAngle, dirFrom, dirTo, tiltMode, tilt, tiltMin, tiltMax, zoomMode, zoom, zoomMin, zoomMax (camera view), mapName, tagCountry, tagNoRoadName, tagDeadEnd, tagIntersection, tagNoArrows, tagYear, tagDate, sizeLimitOn, sizeLimit (the largest map file), territoryTag (how territories are tagged: "both", "own" or "parent"), tagCamera, tagSource, tagFloor (the tag "Indoor"; the name tagIndoor belonged to an option that was removed) (which tags the export
 *   gets; the older single tagFeatures is moved over to both on load), openSections (the open "More options" sections), welcomed (first-visit
 *   dialog seen), history (the last 20 searches' settings, see "history of searches"; never the key) and
 *   historyOn (whether that history is kept).
 *   An unfinished search (settings, locations, progress) is kept in IndexedDB, see "unfinished search".
 *   A visitor's own Google key is only kept in sessionStorage ("mapgen.key"), never on disk.
 *   Saved values can be edited by anyone, so everything read back is checked first.
 *
 * GROUND RULES
 *   - The page's security policy only runs scripts it knows, so events are wired up here in code;
 *     onclick="…" in the HTML would not run.
 *   - Text from outside (Google, saved values) is put on the page with textContent, or passed through
 *     esc() before it goes into innerHTML.
 *   - The sections below follow the page from top to bottom: data, helpers, random spots, step 1, step 2,
 *     step 3, more options and help, locations per country, map, Google Street View, run, time left, shortfalls, export, history of searches,
 *     settings file, unfinished search, dialogs. src/page.html and
 *     src/style.css use the same section names.
 */

/**
 * A Street View spot that made it into the results.
 * @typedef {object} Location
 * @property {number} lat
 * @property {number} lng
 * @property {number} heading    compass direction the camera faces, 0–360
 * @property {number} [pitch]    how far the camera looks up (+) or down (−), −90 to 90; 0 is level
 * @property {number} [zoom]     how far the camera is zoomed in, 0 (widest) to 4, one decimal
 * @property {string} panoId     Google's panorama id
 * @property {string} date       photo date "YYYY-MM" or "YYYY", or ""
 * @property {string} cc         two-letter country code
 * @property {boolean} noRoadName no road name shown on the arrows
 * @property {boolean} deadEnd   only one arrow: the coverage ends here
 * @property {boolean} [intersection] three or more arrows
 * @property {boolean} [noArrows] no arrows at all: a photo on its own
 * @property {string} [camera]   "gen4", "gen23", "badcam", or "" when not known (see cameraOf)
 * @property {string} [source]   Google's word for where the photo comes from ("launch", "scout"), or ""
 *                               when it was not asked or not known (see "panorama details")
 * @property {boolean} [indoor]  Google gives a floor of a building for it (see "panorama details")
 */
/**
 * One arrow of a panorama: the direction to a neighbouring panorama and the road name shown on it.
 * @typedef {object} Arrow
 * @property {number} heading    compass direction, 0–360
 * @property {string} description the road name on the arrow, or "" when none is shown
 * @property {string} pano       the id of the panorama the arrow leads to, or "" if Google did not say
 */
/**
 * Google's answer for one lookup, cleaned by cleanPano().
 * @typedef {object} PanoAnswer
 * @property {string} status     "OK", "ZERO_RESULTS", "UNKNOWN_ERROR", "NETWORK", "MALFORMED", …
 * @property {number} [lat]
 * @property {number} [lng]
 * @property {string} [panoId]
 * @property {string} [copyright] "© 2024 Google" for official coverage, else the uploader's name
 * @property {string} [date]
 * @property {Arrow[]} [links]
 * @property {number} [height]   the full image's height in pixels (8192 now, 6656 for older cameras and the
 *                               bad camera), or 0 when Google did not say
 * @property {{pano: string, date: string}[]} [older] the other photos at the same spot, newest first
 * @property {number|null} [carHeading] the direction the car faced when the photo was taken, 0–360
 *                               (Google's tiles.centerHeading), or null when Google did not say
 * @property {string} [detail]   what was wrong with the answer, if anything
 */
/* ---------- data: this tool ----------
   What sets this tool apart from the other one in this repository, Unofficial (see docs/plan.md). The
   shared code uses these names; Unofficial's app.js has its own. */
const TOOL_NAME = "Map Generation Tool";
/* Settings saved in the browser are named STORE_PREFIX + name (see store); the unfinished search is kept
   in the IndexedDB database DB_NAME. Never changed, so visitors keep what they saved. */
const STORE_PREFIX = "mapgen.",
  DB_NAME = "mapgen";
/* Countries and territories with official Street View along roads: Lookout's list, plus Lebanon (LB),
   added at the owner's request (October 2026), and Belarus (BY), Egypt (EG), Madagascar (MG), Mali (ML)
   and Pakistan (PK), whose official coverage is very limited (owner's request, November 2026). All of
   them are in Vali's map distributions. */
const COVERAGE = (
  "AD AE AL AR AS AT AU AX BA BD BE BG BM BO BR BT BW BY CA CC CH CL CO CR CW CX CY CZ DE DK DO EC EE EG ES FI " +
  "FO FR GB GE GH GI GL GR GT GU HK HR HU ID IE IL IM IN IS IT JE JO JP KE KG KH KR KZ LA LB LI LK LS LT LU LV " +
  "MC ME MG MK ML MN MO MP MT MX MY NA NG NL NO NP NZ OM PA PE PH PK PL PR PS PT PY QA RE RO RS RU RW SE SG SI " +
  "SK SM SN ST SZ TH TN TR TW UA UG US UY VI VN XK ZA"
).split(" ");
/* Every country and territory known to the page: settings, the history and an unfinished search may name
   any of them. Which can be chosen is countryOffered's to say. */
const COUNTRIES = ALL_COUNTRIES;
/* "Show all countries" (plan step 51, the owner's request, December 2026): with only "scout" panoramas
   wanted (see "Source"), countries with a few trekker or tripod panoramas and no car coverage make sense
   too. Off (the default), only countries with official coverage along roads (COVERAGE) can be chosen; on,
   every country. Only for chosen countries: a continent and the whole world keep COVERAGE. all: the
   switch, from the form, or from settings read back. */
const countryOffered = (code, all = $("allCountries").checked) =>
  COUNTRIES.includes(code) && (all || COVERAGE.includes(code));
/* Countries left out of a settings file, in words. */
const DROPPED_COUNTRY_WORDS = "not known, or without official Street View";
/* The settings file (see "settings file"): its format name, the tool in its messages, and settings that
   older versions saved under another name, which cleanSettings moves over. */
const SETTINGS_FORMAT = "map-generation-tool settings",
  TOOL_TITLE = "the Map Generation Tool",
  // (indoor and tagIndoor: the indoor filter and tag, published from 6 to 9 November 2026 and removed, as
  // Google's answer cannot tell indoor panoramas apart; files from then load without a note)
  // (lookAlong, lookAlongDepth, lookAlongSpacing, lookAlongMax: "Look along the coverage", published on 11
  // November 2026 and taken out the same day, as it made searches slower; see plan steps 33, 34 and 37)
  OLDER_SETTING_NAMES = [
    "deadEnd",
    "indoor",
    "tagIndoor",
    "lookAlong",
    "lookAlongDepth",
    "lookAlongSpacing",
    "lookAlongMax",
  ];
/* The other tool in this repository: linked in the header, and named when its settings file is loaded here. */
const OTHER_TOOL = {
  name: "Unofficial",
  address: "unofficial/", // relative, so the link works wherever the two pages are published together
  settingsFormat: "unofficial settings",
};
const RADIUS_DEFAULT = 1000; // metres around a random spot to look for a panorama
const GIVE_UP_DEFAULT = 2000; // random spots in a row without a new location before a country gives up
/* Google's sources for a lookup (see lookup): official coverage that Google counts as outdoor coverage.
   Several sources mean all of them must hold. This leaves out some indoor panoramas, but not all of
   Google's own: the owner's test (November 2026) found five of its indoor panoramas (stations, museums)
   that Google gives for "outdoor" too, and nothing in Google's answer tells them apart. They are rare in
   the results, as a random spot almost always has the street outside nearer. */
const LOOKUP_SOURCES = ["google", "outdoor"];
/* With "Only scout" (see "panorama details"), indoor panoramas are wanted too: official coverage of any
   kind (the owner's choice, December 2026). */
const LOOKUP_SOURCES_SCOUT = ["google"];
/* Words for the camera view (see "camera view"): what "Along the road" is called, what the camera's
   angle is measured from, and the drawings. */
const VIEW_WORDS = {
  road: "Along the road",
  front: "the car",
  above: "The car from above",
  side: "The car from the side",
};
/* The bad camera ("badcam"): low-quality photos, 6656 pixels high. Older cameras made images of that
   height too, so as in Vali (github.com/slashP/Vali), only photos from BAD_CAMERA_FROM on count as bad
   camera, in every country. "No bad camera" keeps it in BAD_CAMERA_KEPT, where it is much of the coverage
   (Vali's India, Nepal and Nigeria, plus Lebanon and São Tomé and Príncipe, chosen by the owner); until
   December 2026 bad camera there counted as Gen 2/3 altogether, so "Bad camera" under "Camera" and its tag
   could not find it (the owner's report: Nigeria, Lebanon, Nepal). Current photos are 8192 high. */
const BAD_CAMERA_HEIGHT = 6656,
  BAD_CAMERA_FROM = 2020;
const BAD_CAMERA_KEPT = ["IN", "NP", "NG", "LB", "ST"];
/* The cameras, told apart by the image height Google gives (checked on real panoramas with the owner,
   October 2026: San Francisco and Sydney, 2007–2026): 8192 is Gen 4; 6656 is Gen 2 or 3 (they cannot be
   told apart), or bad camera (see above); 1664 (3328 × 1664, 2007–2008) is Gen 1, which is left out of
   every search (agreed with the owner). Other sizes exist (Sydney has 12000 × 6000 photos from 2017–2018,
   not ordinary car coverage): their camera is unknown, as for a panorama without a size. */
const GEN4_HEIGHT = 8192,
  GEN1_MAX_HEIGHT = 3328; // Gen 1 is 1664 high; anything up to twice that counts as Gen 1
const CAMERAS = { gen4: "Gen 4", gen23: "Gen 2/3", badcam: "Bad camera" };
const CAMERA_BOXES = { camGen4: "gen4", camGen23: "gen23", camBad: "badcam" };
/* The country each territory with official coverage belongs to, for its country tag (see countryTags).
   Copied from Lookout's TERRITORY_OF (October 2026), only the territories in COVERAGE. Hong Kong keeps
   its own tag only, as in Lookout. */
// prettier-ignore
const TERRITORY_OF = {
  AS: "US", AX: "FI", BM: "GB", CC: "AU", CW: "NL", CX: "AU", FO: "DK", GI: "GB", GL: "DK", GU: "US",
  IM: "GB", JE: "GB", MO: "CN", MP: "US", PR: "US", RE: "FR", VI: "US",
};
/*SHARED data.js*/

/*SHARED helpers.js*/

/*SHARED random-spots.js*/

/*SHARED own-distributions.js*/

/* ---------- step 1: distributions ----------
   This tool's part of step 1 (the rest is in src/shared/where.js): the continents and Vali's maps, which
   share the locations between the countries of the area. */
const DEFAULT_MAP = "aaw"; // An Arbitrary World, chosen by the owner
const DEFAULT_CONTINENT = "europe";
/* Shown in the country field's list when no country matches what was typed: with "Show all countries"
   ticked, any country. */
const noCountryMatches = () =>
  $("allCountries").checked
    ? "No country or territory matches"
    : "No country with official Street View matches";
/* A continent's name ("Europe"), or "" for a code that is not one. */
const continentName = code => (isContinent(code) ? VALI.continents[code].name : "");
/* True for the code of one of Vali's continents. */
const isContinent = code => typeof code === "string" && Object.hasOwn(VALI.continents, code);
/* The continents, from Vali, and the maps whose share of countries can be used. */
for (const [code, c] of Object.entries(VALI.continents)) {
  const o = document.createElement("option");
  o.value = code;
  o.textContent = c.name;
  $("continent").append(o);
}
/* Fills the "Share the locations like" list for the chosen area: for a continent, Vali's own
   distribution of that continent first; then the maps. Switching to a continent chooses Vali's map of
   it; switching away from it chooses An Arbitrary World; otherwise the choice is kept. */
let lastScope = "";
function renderDistributionChoices() {
  const el = $("distribution"),
    s = scope();
  let before = el.value || store.get("distribution", "");
  if (lastScope && s !== lastScope)
    before = s === "continent" ? "continent" : before === "continent" ? DEFAULT_MAP : before;
  lastScope = s;
  el.textContent = "";
  const option = (value, text) => makeElement("option", { value, textContent: text });
  // Your own first: the one being edited, then the presets
  const mine = makeElement("optgroup", { label: "Your maps" });
  if (own) mine.append(option("own", own.name ? `Your own: ${own.name}` : "Your own"));
  for (const p of loadPresets()) mine.append(option("preset:" + p.id, p.name));
  if (mine.children.length) el.append(mine);
  const vali = makeElement("optgroup", { label: "Vali's maps" });
  if (s === "continent")
    vali.append(
      option("continent", `Vali's ${VALI.continents[$("continent").value]?.name || "continent"} map`),
    );
  for (const [code, m] of Object.entries(VALI.maps).sort((a, b) => a[1].name.localeCompare(b[1].name)))
    vali.append(option(code, m.name));
  el.append(vali);
  const offered = [...el.options].map(o => o.value);
  el.value = offered.includes(before) ? before : s === "continent" ? "continent" : DEFAULT_MAP;
}
/* The distribution chosen when nothing is changed: a continent's own map for a continent, else
   DEFAULT_MAP. */
const defaultDistribution = () => (scope() === "continent" ? "continent" : DEFAULT_MAP);
/* The countries of the chosen area with their shares in the chosen Vali map (see areaWeights). Only
   countries with official coverage. A chosen country that the chosen map does not include gets 0. */
function builtInWeights() {
  const s = scope(),
    dist = $("distribution").value;
  const mapWeights = VALI.maps[dist]?.weights || {};
  const official = code => COVERAGE.includes(code);
  if (s === "countries") {
    if (chosenCountries.length === 1) return { [chosenCountries[0]]: 1 };
    return Object.fromEntries(
      chosenCountries.filter(c => countryOffered(c)).map(c => [c, mapWeights[c] || 0]),
    );
  }
  if (s === "continent") {
    const members = VALI.continents[$("continent").value]?.weights || {};
    if (dist === "continent") return Object.fromEntries(Object.entries(members).filter(([c]) => official(c)));
    return Object.fromEntries(
      Object.keys(members)
        .filter(official)
        .map(c => [c, mapWeights[c] || 0]),
    );
  }
  return Object.fromEntries(Object.entries(mapWeights).filter(([c]) => official(c)));
}
/* Countries with official coverage that none of Vali's continent lists has (October 2026), and the
   continent they belong to, so they can get a share of one's own there too. */
const OUTSIDE_VALI_CONTINENTS = { PS: "asia" };
/* The countries of the area that can get a share of one's own: the chosen countries, the continent's
   countries, or every country with official coverage. */
function ownAreaCodes() {
  const s = scope(),
    official = code => COVERAGE.includes(code);
  if (s === "countries") return chosenCountries.filter(c => countryOffered(c));
  if (s === "continent") {
    const code = $("continent").value;
    const members = Object.keys(VALI.continents[code]?.weights || {});
    for (const [c, continent] of Object.entries(OUTSIDE_VALI_CONTINENTS))
      if (continent === code && !members.includes(c)) members.push(c);
    return members.filter(official);
  }
  return [...COVERAGE];
}
/* The chosen distribution in words, or "" when it does not matter (a single country, a continent's own). */
function distributionLabel() {
  if (!distributionUsed() || $("distribution").value === "continent") return "";
  const mine = ownChosen();
  if (mine) return mine.name || "your own distribution";
  return VALI.maps[$("distribution").value]?.name || "";
}

/*SHARED settlements.js*/

/*SHARED tile-maps.js*/

/*SHARED landscape.js*/

/*SHARED terrain.js*/

// "Show all countries" as last chosen, before the chosen countries are read back (see countryOffered)
$("allCountries").checked = store.get("allCountries", false) === true;
/*SHARED where.js*/

/* ---------- step 1: show all countries ----------
   The switch under the country field (see countryOffered): shown with chosen countries only; unticked,
   the countries without car coverage leave the choice. */
const showAllCountriesBox = () => ($("allCountriesBox").hidden = scope() !== "countries");
for (const r of document.querySelectorAll("input[name=scope]"))
  r.addEventListener("change", showAllCountriesBox);
showAllCountriesBox();
$("allCountries").addEventListener("change", () => {
  store.set("allCountries", $("allCountries").checked);
  chosenCountries = chosenCountries.filter(c => countryOffered(c));
  whereChanged();
});

/*SHARED period.js*/

/* ---------- step 2: filters ----------
   This tool's filters: roads and arrows, cameras and older photos (the period is shared, src/shared/period.js). */
/* The chosen cameras ("gen4", "gen23", "badcam"), or null when none is ticked (any camera but Gen 1). */
function cameras() {
  const chosen = Object.entries(CAMERA_BOXES)
    .filter(([id]) => $(id).checked)
    .map(([, cam]) => cam);
  return chosen.length ? chosen : null;
}
/* The arrows asked for: "any", "end" (one arrow: the end of the coverage), "intersection" (three or
   more) or "none" (no arrows at all: a photo on its own; added at the owner's request, November 2026).
   One choice, as they exclude each other (CONTRIBUTING.md: "A simple interface"). */
const ARROWS = ["any", "end", "intersection", "none"];
const arrows = () => document.querySelector("input[name=arrows]:checked")?.value || "any";
// Before intersections, "End of coverage" was a tick box, saved as "deadEnd": it is moved over once.
{
  let saved = store.get("arrows", null);
  if (!ARROWS.includes(saved)) saved = store.get("deadEnd", false) === true ? "end" : "any";
  store.set("arrows", saved);
  store.remove("deadEnd");
  document.querySelector(`input[name=arrows][value="${saved}"]`).checked = true;
  for (const r of document.querySelectorAll("input[name=arrows]"))
    r.onchange = () => {
      store.set("arrows", arrows());
      updateMapName();
    };
}
/* The source asked for: "any", or "scout" for only the photos Google marks with that word (see "panorama
   details"). One choice, saved as "source". */
const SOURCES = ["any", "scout"];
const sourceChosen = () => document.querySelector("input[name=source]:checked")?.value || "any";
setRadio("source", SOURCES.includes(store.get("source")) ? store.get("source") : "any");
for (const r of document.querySelectorAll("input[name=source]"))
  r.addEventListener("change", () => {
    store.set("source", sourceChosen());
    updateMapName();
  });
/* What each location must have: { noRoadName, notMajorRoad, arrows, years: {from, to} | null, cameras,
   noBadCamera, source }. "No bad camera" does not apply when cameras are chosen: the choice already says. */
const wanted = () => ({
  noRoadName: $("noRoadName").checked,
  notMajorRoad: $("notMajorRoad").checked,
  arrows: arrows(),
  settlement: settlementChosen(),
  landscape: landscapeChosen(),
  terrain: terrainChosen(),
  years: years(),
  cameras: cameras(),
  noBadCamera: $("noBadCamera").checked && !cameras(),
  source: sourceChosen(),
});
for (const id of ["noRoadName", "notMajorRoad", "noBadCamera", ...Object.keys(CAMERA_BOXES)]) {
  $(id).checked = store.get(id, false) === true;
  $(id).onchange = () => {
    store.set(id, $(id).checked);
    updateOlder();
    updateMapName();
  };
}
// Removed options: following the road to the end of coverage (walkOn, walkSteps) made finding ends
// slower, not faster, so it was taken out. So did "Look along the coverage" (lookAlong…, November 2026:
// in the owner's tests in Kazakhstan and Germany, searches took 2 to 4 times as long; plan step 37).
// Their saved values are cleared.
for (const id of ["walkOn", "walkSteps", "lookAlong", "lookAlongDepth", "lookAlongSpacing", "lookAlongMax"])
  store.remove(id);
// Using an older photo when the newest is not the camera asked for: only with chosen cameras or "No bad
// camera", and off unless ticked (on by default until October 2026, when the owner chose off; a saved
// choice is kept).
$("useOlder").checked = store.get("useOlder", false) === true;
$("useOlder").onchange = () => store.set("useOlder", $("useOlder").checked);
const useOlder = () => (!!cameras() || $("noBadCamera").checked) && $("useOlder").checked;
/* "No bad camera" does not apply while cameras are chosen, and the older-photo option only with one of
   the two: greyed out otherwise. */
function updateOlder() {
  $("noBadCamera").disabled = !!cameras();
  $("useOlder").disabled = !cameras() && !$("noBadCamera").checked;
}
updateOlder();
/* ---------- major roads ----------
   "Not on a major road" and the tag "Major road" (plan step 42, agreed with the owner in November 2026):
   Google gives no kind of road, only the road name on each arrow. Where that is a road number, the number
   often tells the kind of road (Germany: "B87" major, "K74" not), so MAJOR_ROADS has, for each country
   where it does, a pattern for the names of major roads (OpenStreetMap's motorway, trunk and primary;
   "partly": only motorways and trunk roads), from the owner's search logs (src/data/major-roads.json). A
   panorama counts as on a major road when one of its arrows is, also at a junction with a smaller road.
   Elsewhere, and where Google shows a street name or none, nothing is known: such locations are kept. */
const MAJOR_ROAD_PATTERNS = new Map(
  Object.entries(MAJOR_ROADS).map(([c, m]) => [c, new RegExp(m.major, "u")]),
);
/* True when one of the arrows of a panorama in this country is on a major road, as far as the names tell. */
function onMajorRoad(code, links) {
  const re = MAJOR_ROAD_PATTERNS.get(code);
  return !!re && links.some(l => typeof l.description === "string" && re.test(l.description.trim()));
}
/* Under the tick box: in which of the countries searched it works, when not in all of them. */
function updateMajorRoadNote() {
  const codes = Object.keys(planTargets()),
    known = codes.filter(c => MAJOR_ROAD_PATTERNS.has(c));
  const note = $("majorRoadNote");
  note.hidden = !$("notMajorRoad").checked || !codes.length || known.length === codes.length;
  if (note.hidden) return;
  note.textContent = !known.length
    ? "Major roads are not recognised in the countries searched: this has no effect."
    : codes.length <= 6
      ? `Recognised in ${known.map(countryName).join(", ")}, not in ${codes
          .filter(c => !MAJOR_ROAD_PATTERNS.has(c))
          .map(countryName)
          .join(", ")}.`
      : `Recognised in ${fmt(known.length)} of the ${fmt(codes.length)} countries searched; locations in the others are not checked for it.`;
}
// The help: how many countries, and their list with what counts (see "help-notMajorRoad" and
// "help-majorRoadsList", which the first links to)
$("help-notMajorRoad").content.querySelector(".major-roads-count").textContent = `${fmt(
  MAJOR_ROAD_PATTERNS.size,
)} countries`;
$("help-majorRoadsList")
  .content.querySelector(".major-roads")
  .append(
    ...Object.entries(MAJOR_ROADS)
      .map(([c, m]) => [countryName(c), m])
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, m]) =>
        makeElement("li", {}, `${name}${m.partly ? " (only motorways and trunk roads)" : ""}: ${m.roads}`),
      ),
  );
/* Short description of what is searched for, for the map name: "No road name, end of coverage, May 2015 – now". */
function wantedLabel(w) {
  const parts = [];
  if (w.noRoadName) parts.push("no road name");
  if (w.notMajorRoad) parts.push("not on a major road");
  if (settlementWords(w.settlement)) parts.push(settlementWords(w.settlement));
  if (landscapeWords(w.landscape)) parts.push(landscapeWords(w.landscape));
  if (terrainWords(w.terrain)) parts.push(terrainWords(w.terrain));
  if (w.arrows === "end") parts.push("end of coverage");
  if (w.arrows === "intersection") parts.push("intersection");
  if (w.arrows === "none") parts.push("no arrows");
  if (w.years) parts.push(periodLabel(w.years, " – "));
  if (w.cameras) parts.push(w.cameras.map(c => CAMERAS[c]).join(" and "));
  else if (w.noBadCamera) parts.push("no bad camera");
  if (w.source === "scout") parts.push("scout only");
  const text = parts.join(", ") || "official coverage";
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/*SHARED how-many.js*/

/* ---------- map file tags: this tool ----------
   The tag options of this tool, and the tags of a location. The rest is in src/shared/tags.js. */
/* Which tags the export gets. The country is ticked unless the visitor unticked it; the others are not. */
const TAG_OPTIONS = {
  tagCountry: true,
  tagNoRoadName: false,
  tagDeadEnd: false,
  tagIntersection: false,
  tagNoArrows: false,
  tagMajorRoad: false,
  tagSettlement: false,
  tagLandscape: false,
  tagTerrain: false,
  tagYear: false,
  tagCamera: false,
  tagSource: false,
  tagFloor: false, // the tag "Indoor" (not "tagIndoor": that name was a removed option's, cleared below)
};
// "No road name" and "Dead end" used to be one option, tagFeatures: its saved choice becomes both.
const oldFeatures = store.get("tagFeatures", null);
if (typeof oldFeatures === "boolean")
  for (const id of ["tagNoRoadName", "tagDeadEnd"])
    if (store.get(id, null) === null) store.set(id, oldFeatures);
store.remove("tagFeatures");
// The indoor filter and tag were published for a few days (November 2026) and removed again
for (const id of ["indoor", "tagIndoor"]) store.remove(id);
/* The tags of a location for the export, from the ticked options: "Malta", "No road name", "2023" or
   "04-2023". */
function tagsFor(l) {
  const tags = [];
  if ($("tagCountry").checked) tags.push(...countryTagsOf(l));
  if ($("tagNoRoadName").checked && l.noRoadName) tags.push("No road name");
  if ($("tagDeadEnd").checked && l.deadEnd) tags.push("Dead end");
  if ($("tagIntersection").checked && l.intersection) tags.push("Intersection");
  if ($("tagNoArrows").checked && l.noArrows) tags.push("No arrows");
  if ($("tagMajorRoad").checked && l.majorRoad) tags.push("Major road");
  if ($("tagSettlement").checked && settlementTag(l)) tags.push(settlementTag(l));
  if ($("tagLandscape").checked && landscapeTag(l)) tags.push(landscapeTag(l));
  if ($("tagTerrain").checked && terrainTag(l)) tags.push(terrainTag(l));
  if ($("tagYear").checked && l.date) tags.push(dateTagOf(l));
  if ($("tagCamera").checked && l.camera) tags.push(CAMERAS[l.camera]);
  if ($("tagSource").checked && l.source) tags.push("Source: " + l.source);
  if ($("tagFloor").checked && l.indoor) tags.push("Indoor");
  return tags;
} /* This tool's tag options in words, for the summary of "Map file" (the country and date are shared). */
const TAG_WORDS = {
  tagNoRoadName: "no road name",
  tagDeadEnd: "dead end",
  tagIntersection: "intersection",
  tagNoArrows: "no arrows",
  tagMajorRoad: "major road",
  tagSettlement: "town or countryside",
  tagLandscape: "landscape",
  tagTerrain: "terrain",
  tagCamera: "camera",
  tagSource: "source",
  tagFloor: "indoor",
};

/*SHARED tags.js*/

/*SHARED camera-view.js*/

/* ---------- more options: this tool ----------
   This tool's "More options" sections for its filters (see src/shared/more-options.js), and the line
   under step 2 that says what is looked for. */
/* True when anything is asked of a location, besides official coverage. */
const anythingWanted = w =>
  w.noRoadName ||
  w.notMajorRoad ||
  w.arrows !== "any" ||
  !!w.years ||
  !!w.cameras ||
  w.noBadCamera ||
  w.source === "scout" ||
  (!!w.settlement && w.settlement !== "any") ||
  (!!w.landscape && w.landscape !== "any") ||
  (!!w.terrain && w.terrain !== "any");
/* The line under step 2 when nothing is asked. */
const ANY_LOCATION_WORDS = "Any official location. Choose more in the sections below.";
/** @type {Record<string, {summary: () => string, changed: () => boolean, reset: () => void}>} */
const MORE_TOOL = {
  moreRoads: {
    summary: () => {
      const bits = [];
      updateMajorRoadNote(); // (after every change in the form, also of the countries)
      if ($("noRoadName").checked) bits.push("no road name");
      if ($("notMajorRoad").checked) bits.push("not on a major road");
      if (arrows() === "end") bits.push("end of coverage");
      if (arrows() === "intersection") bits.push("intersection");
      if (arrows() === "none") bits.push("no arrows");
      const text = bits.join(", ") || "any road names, any arrows";
      return text.charAt(0).toUpperCase() + text.slice(1);
    },
    changed: () => $("noRoadName").checked || $("notMajorRoad").checked || arrows() !== "any",
    reset: () => {
      setControl("noRoadName", false);
      setControl("notMajorRoad", false);
      setRadio("arrows", "any");
      store.set("arrows", "any");
      updateMapName();
    },
  },
  morePhotos: {
    summary: () => {
      const bits = [years() ? periodLabel(years()) : "Any time"];
      const older = $("useOlder").checked ? ", older photos instead" : "";
      if (cameras())
        bits.push(
          cameras()
            .map(c => CAMERAS[c])
            .join(" and ") +
            " only" +
            older,
        );
      else if ($("noBadCamera").checked) bits.push("no bad camera" + older);
      if (sourceChosen() === "scout") bits.push("scout only");
      return bits.join(", ");
    },
    changed: () =>
      $("yearsOn").checked ||
      +$("yearFrom").value !== YEAR_FIRST ||
      +$("monthFrom").value !== 1 ||
      $("yearTo").value !== "now" ||
      +$("monthTo").value !== 12 ||
      $("noBadCamera").checked ||
      !!cameras() ||
      $("useOlder").checked ||
      sourceChosen() !== "any",
    reset: () => {
      setControl("yearFrom", String(YEAR_FIRST));
      setControl("monthFrom", "1");
      setControl("yearTo", "now");
      setControl("monthTo", "12");
      setControl("yearsOn", false);
      for (const id of Object.keys(CAMERA_BOXES)) setControl(id, false);
      setControl("noBadCamera", false);
      setControl("useOlder", false);
      setRadio("source", "any");
      store.set("source", "any");
      updateMapName();
    },
  },
};

/*SHARED more-options.js*/

/*SHARED locations-per-country.js*/

/*SHARED map.js*/

/*SHARED google.js*/

/* ---------- what a location must have ----------
   This tool's checks of a panorama, which the search (src/shared/run.js) asks: official coverage, the
   roads and arrows asked for, the period, the camera; with an older photo at the spot instead where that
   is allowed. Also what is kept about a location, and the counters and words of this tool. */
/* This tool's counters, added to the shared ones (see emptyStats). */
const TOOL_STATS = {
  badCamera: 0, // left out as bad camera
  gen1: 0, // left out as Gen 1, in every search
  otherCamera: 0, // left out as not one of the chosen cameras
  olderLookups: 0, // older photos looked up instead of bad camera
  olderUsed: 0, // locations that are an older photo used instead of bad camera
  majorRoad: 0, // left out as on a major road (see "major roads")
  otherSource: 0, // left out as not "scout", with "Only scout" (see "panorama details")
  sourceUnknown: 0, // left out with "Only scout", as Google did not say where the photo comes from
  detailsFailedInRow: 0, // requests for details in a row without an answer (see withDetails)
};
/* The counter of random spots with nothing found nearby, in the counters under the progress bar. */
const EMPTY_WORDS = "without official Street View nearby";
/* This tool's counters under the progress bar, after the shared ones. */
function toolTally(add) {
  if (stats.badCamera) add(stats.badCamera, "bad camera");
  if (stats.otherCamera) add(stats.otherCamera, "other cameras");
  if (stats.gen1) add(stats.gen1, "Gen 1");
  if (stats.majorRoad) add(stats.majorRoad, "on a major road");
  if (stats.olderUsed) add(stats.olderUsed, "older photos used instead");
  if (stats.otherSource) add(stats.otherSource, "not scout");
  if (stats.sourceUnknown) add(stats.sourceUnknown, "source not known");
}
/* This tool's settings for a search, besides the shared ones (see searchSettingsNow). */
const toolSearchSettings = () => ({ useOlder: useOlder() });
/* Google's sources for a lookup: official outdoor coverage; with "Only scout", indoor too. */
const lookupSources = want => (want.source === "scout" ? LOOKUP_SOURCES_SCOUT : LOOKUP_SOURCES);
/* ---------- panorama details ----------
   The source filter and the tags "Source" and "Indoor" (agreed with the owner, December 2026). Google's
   script does not say where a photo comes from, so one more request per panorama asks the address its own
   map script asks for a panorama's details (undocumented, needs no key; copied from Hidden coverage, see
   src/hidden-coverage/app.js, whose readPano has more of the answer's fields). Only made when "Only scout"
   or one of the two tags is on, and only for a panorama that passed the checks before it.
   - The source is Google's own word. In a sample of 3,453 panoramas at random spots in seven countries
     (December 2026), 98% said "launch" (car coverage) and 2% "scout": all of those from 2010 to 2019, on
     trails, ski slopes and the like. Most of Google Arts & Culture's panoramas say "scout" too; a few say
     "cultural_institute". Google explains none of these words.
   - Indoor: Google gives some panoramas a floor of a building. One with a floor that has a name ("1",
     "Ground") in a building with at least two other floors counts as indoor. Looked at by eye (63 such
     panoramas of Arts & Culture's): 7 of 8 were inside, the rest in a yard or garden of the building; about
     a third of the indoor ones had no such floor and are missed. None of 366 panoramas at random spots had
     one. So the tag is a hint, and there is no tag "Outdoor".
   The request carries no cookies and no "Referer"; Google learns the panorama id and the site's address. */
const DETAILS_ADDRESS =
  "https://maps.googleapis.com/$rpc/google.internal.maps.mapsjs.v1.MapsJsInternalService/GetMetadata";
const SOURCE_WORD = /^[a-z_]{1,30}$/;
/* Whether a search needs the details now: for the filter, or for a tag that is ticked. */
const detailsNeeded = want => want.source === "scout" || $("tagSource").checked || $("tagFloor").checked;
/* A value deep inside Google's nested lists, or undefined: at(msg, 6, 5, 2) is msg[6][5][2]. */
const at = (value, ...path) => path.reduce((v, i) => (Array.isArray(v) ? v[i] : undefined), value);
/* What is used of a panorama's details, from Google's answer: { source, indoor }, or null when the answer
   is not about this panorama. Every value is checked. */
function readDetails(data, panoId) {
  const msg = at(data, 1, 0);
  if (at(msg, 1, 1) !== panoId) return null;
  const word = at(msg, 6, 5, 2),
    source = typeof word === "string" ? word.toLowerCase() : "",
    floorName = at(msg, 5, 0, 1, 3, 2, 0),
    otherFloors = at(msg, 5, 0, 7);
  return {
    source: SOURCE_WORD.test(source) ? source : "",
    indoor:
      typeof floorName === "string" &&
      floorName !== "" &&
      Array.isArray(otherFloors) &&
      otherFloors.length >= 2,
  };
}
/* Asks Google for a panorama's details: { source, indoor }, or null when Google did not answer (asked
   twice). An answer is kept for the visit, as sparse coverage gives the same panorama again and again. */
const detailsKept = new Map(),
  DETAILS_KEPT_MOST = 20000;
async function panoDetails(panoId) {
  if (detailsKept.has(panoId)) return detailsKept.get(panoId);
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await sleep(1000);
    try {
      const response = await fetch(DETAILS_ADDRESS, {
        method: "POST",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json+protobuf" },
        signal: AbortSignal.timeout(15000), // never wait forever
        body: JSON.stringify([
          ["apiv3", null, null, null, "US", null, null, null, null, null, [[0]]],
          ["en", "US"],
          [[[2, panoId]]],
          [[1, 2, 3, 4, 8, 6]],
        ]),
      });
      if (!response.ok) continue;
      const details = readDetails(await response.json(), panoId);
      if (!details) continue;
      if (detailsKept.size >= DETAILS_KEPT_MOST) detailsKept.clear();
      detailsKept.set(panoId, details);
      return details;
    } catch {
      // no answer, or not the expected form: asked once more, then given up for this panorama
    }
  }
  return null;
}
/* The details of a panorama that matched, where the search needs them. Resolves to the panorama with its
   `source` and `indoor`, or to the name of the counter for why it is left out ("otherSource",
   "sourceUnknown"). A request that fails is never read as "not scout": with "Only scout" the panorama is
   left out as not known, and after ERROR_LIMIT in a row the search stops, as the address may be gone.
   For the tags alone, the location is kept without them. */
async function withDetails(r, code, want) {
  // (no request for a panorama that the checks after this one leave out anyway)
  if (!detailsNeeded(want) || !cameraWanted(r, code, want) || countryAt(r.lat, r.lng) !== code) return r;
  const details = await panoDetails(r.panoId);
  if (!details) {
    if (++stats.detailsFailedInRow >= ERROR_LIMIT && want.source === "scout")
      fatal =
        'Google stopped saying where its photos come from, so "Only scout" cannot be checked. Try again later, or search with "Any" source.';
    return want.source === "scout" ? "sourceUnknown" : r;
  }
  stats.detailsFailedInRow = 0;
  if (want.source === "scout" && details.source !== "scout") return "otherSource";
  return { ...r, ...details };
}
/* One panorama by its id, with its arrows; used for older photos at a spot. @returns {Promise<PanoAnswer>} */
async function lookupPano(panoId, key) {
  const sv = await loadGoogleScript(key);
  const a = await askGoogle(sv, { pano: panoId });
  if (a.status !== "OK" || !a.data?.location) return { status: a.status };
  const d = a.data;
  return cleanPano({
    status: "OK",
    lat: d.location.latLng?.lat(),
    lng: d.location.latLng?.lng(),
    panoId: d.location.pano,
    copyright: d.copyright,
    date: d.imageDate,
    height: d.tiles?.worldSize?.height,
    width: d.tiles?.worldSize?.width,
    carHeading: d.tiles?.centerHeading,
    time: d.time,
    links: d.links,
  });
}
/* Whether a panorama is bad camera: 6656 pixels high and a photo from BAD_CAMERA_FROM on. Without a known
   height or year, it is not counted as bad camera. */
function isBadCamera(r) {
  const year = parseInt(r.date, 10);
  return r.height === BAD_CAMERA_HEIGHT && Number.isFinite(year) && year >= BAD_CAMERA_FROM;
}
/* A panorama's camera: "gen4", "gen23", "badcam", "gen1", or "" when it is not known (no size given, or a
   size none of these cameras makes). The same in every country. */
function cameraOf(r) {
  if (!r.height) return "";
  if (r.height === GEN4_HEIGHT) return "gen4";
  if (r.height === BAD_CAMERA_HEIGHT) return isBadCamera(r) ? "badcam" : "gen23";
  if (r.height <= GEN1_MAX_HEIGHT) return "gen1";
  return "";
}
/* Whether a panorama in a country has the camera asked for: never Gen 1; one of the chosen cameras when
   some are chosen (an unknown camera then does not count); not bad camera with "No bad camera", except in
   the countries where that keeps it (BAD_CAMERA_KEPT). */
function cameraWanted(r, code, want) {
  const cam = cameraOf(r);
  if (cam === "gen1") return false;
  if (want.cameras) return want.cameras.includes(cam);
  return !(want.noBadCamera && cam === "badcam" && !BAD_CAMERA_KEPT.includes(code));
}
/* An older photo at the same spot with the camera asked for, for a panorama without it: the newest of
   up to OLDER_TRIES other photos that Google confirms as official, with a wanted camera and, if a period
   is chosen, from that period (an older photo outside it would be left out anyway). One lookup each.
   @returns {Promise<PanoAnswer|null>} */
const OLDER_TRIES = 3;
async function olderPhoto(r, code, key, want) {
  const candidates = r.older.filter(o => !want.years || inYears(o.date, want.years));
  for (const o of candidates.slice(0, OLDER_TRIES)) {
    if (stopRequested || fatal) return null;
    stats.olderLookups++;
    const a = await lookupPano(o.pano, key);
    if (a.status === "OK" && isOfficial(a.copyright) && cameraWanted(a, code, want)) return a;
  }
  return null;
}
/* Whether a panorama found for a country matches what is asked (want): it is official, has the roads and
   arrows and is from the period asked for. Where the camera is not one asked for and an older photo is
   allowed, the newest older photo at the spot with it is used instead, and checked the same way, as its
   arrows and date can differ. (Gen 1 is never asked for and is the oldest, so it is not looked for.)
   Resolves to { pano, facts, fromOlder }, or null when it does not match. */
async function panoramaWanted(r, code, key, want) {
  let facts = arrowFacts(r.links);
  let fromOlder = false;
  if (
    searchSettings.useOlder &&
    isOfficial(r.copyright) &&
    cameraOf(r) !== "gen1" &&
    !cameraWanted(r, code, want)
  ) {
    const older = await olderPhoto(r, code, key, want);
    if (keyRefused) {
      fatal = "Google refused the API key. Check that it is right and has the Maps JavaScript API enabled.";
      return null;
    }
    if (older) {
      fromOlder = true;
      r = older;
      facts = arrowFacts(r.links);
    }
  }
  if (
    !isOfficial(r.copyright) ||
    (want.noRoadName && !facts.noRoadName) ||
    (want.arrows === "end" && !facts.deadEnd) ||
    (want.arrows === "intersection" && !facts.intersection) ||
    (want.arrows === "none" && r.links.length > 0) ||
    (want.years && !inYears(r.date, want.years))
  )
    return null;
  if (want.notMajorRoad && onMajorRoad(code, r.links)) return "majorRoad";
  // where the photo comes from and whether it is indoors, when asked (see "panorama details")
  const detailed = await withDetails(r, code, want);
  if (typeof detailed === "string") return detailed;
  return { pano: detailed, facts, fromOlder };
}
/* The checks after the one that the panorama lies in the country: never Gen 1, and the camera asked for.
   Counts why a panorama was left out. */
function laterChecks(r, code, want) {
  if (cameraOf(r) === "gen1") {
    stats.gen1++;
    return false;
  }
  if (!cameraWanted(r, code, want)) {
    if (cameraOf(r) === "badcam" && !want.cameras) stats.badCamera++;
    else stats.otherCamera++;
    return false;
  }
  return true;
}
/* What this tool keeps about a location, besides the shared fields (see Location). */
const locationFields = (r, code, facts) => ({
  noRoadName: facts.noRoadName,
  deadEnd: facts.deadEnd,
  intersection: facts.intersection,
  noArrows: r.links.length === 0,
  majorRoad: onMajorRoad(code, r.links),
  camera: cameraOf(r),
  // (only when the details were asked for, see withDetails)
  ...(typeof r.source === "string" ? { source: r.source, indoor: r.indoor === true } : {}),
});
/* What a location has, in words, for its popup on the map. */
const locationFacts = l =>
  [
    l.noRoadName && "No road name",
    l.deadEnd && "End of coverage",
    l.intersection && "Intersection",
    l.noArrows && "No arrows",
    l.majorRoad && "Major road",
    l.source && "Source: " + l.source,
    l.indoor && "Indoor",
  ].filter(Boolean);
/* Where the camera faces with "Along the road" (see locationView). */
const roadHeading = (r, facts) => cameraHeading(r.links, facts);
/* Where the camera faces along the road. At the end of the coverage: away from the one arrow, towards
   where it stops. Elsewhere: in the direction of a random arrow (any direction if there is none). */
function cameraHeading(links, facts) {
  if (facts.deadEnd) return (links[0].heading + 180) % 360;
  if (links.length) return links[Math.floor(Math.random() * links.length)].heading;
  return Math.random() * 360;
}

/*SHARED run.js*/

/*SHARED search-log.js*/

/*SHARED continuing.js*/

/*SHARED time-left.js*/

/*SHARED shortfalls.js*/

/*SHARED export.js*/
/*SHARED map-file-size.js*/

/* ---------- settings: this tool ----------
   This tool's settings in the shared description of the settings (see "history of searches"): what the
   filters add to currentSettings, cleanSettings and applySettings, how the history describes them, and
   what an unfinished search keeps about each location. */
/* This tool's filter settings in the form now (see currentSettings). */
const toolSettings = () => ({
  noRoadName: $("noRoadName").checked,
  notMajorRoad: $("notMajorRoad").checked,
  arrows: arrows(),
  ...Object.fromEntries(Object.keys(CAMERA_BOXES).map(id => [id, $(id).checked])),
  noBadCamera: $("noBadCamera").checked,
  useOlder: $("useOlder").checked,
  source: sourceChosen(),
  allCountries: $("allCountries").checked,
});
/* This tool's filter settings read back from outside, checked (see cleanSettings). */
const cleanToolSettings = r => ({
  noRoadName: r.noRoadName === true,
  notMajorRoad: r.notMajorRoad === true,
  // (settings from before intersections have deadEnd instead)
  arrows: ARROWS.includes(r.arrows) ? r.arrows : r.deadEnd === true ? "end" : "any",
  ...Object.fromEntries(Object.keys(CAMERA_BOXES).map(id => [id, r[id] === true])),
  noBadCamera: r.noBadCamera === true,
  useOlder: r.useOlder === true,
  // (settings from before the source filter have none: any)
  source: SOURCES.includes(r.source) ? r.source : "any",
  // (settings from before "Show all countries" have none: off)
  allCountries: r.allCountries === true,
});
/* Puts this tool's filter settings into the form and saves them (see applySettings). */
function applyToolSettings(s) {
  document.querySelector(`input[name=arrows][value="${s.arrows}"]`).checked = true;
  store.set("arrows", s.arrows);
  for (const id of ["noRoadName", "notMajorRoad", ...Object.keys(CAMERA_BOXES), "noBadCamera", "useOlder"]) {
    $(id).checked = s[id];
    store.set(id, s[id]);
  }
  setRadio("source", s.source);
  store.set("source", s.source);
  $("allCountries").checked = s.allCountries;
  store.set("allCountries", s.allCountries);
  updateOlder();
}
/* A distribution read back from outside that is not one of your own: one of Vali's maps, or a continent's
   own map; else the default map. */
const cleanBuiltIn = d =>
  d === "continent" || (typeof d === "string" && Object.hasOwn(VALI.maps, d)) ? d : DEFAULT_MAP;
/* The built-in distribution of settings in words, for the history: "Vali's Europe map", "An Arbitrary World". */
const builtInWords = s =>
  s.distribution === "continent"
    ? `Vali's ${continentName(s.continent) || "continent"} map`
    : VALI.maps[s.distribution]?.name || s.distribution;
/* The chosen built-in distribution's name, for the table of locations per country. */
const builtInName = () => VALI.maps[$("distribution").value]?.name || "this map";
/* What settings ask of each location, as wanted() gives it for the form. */
const wantedOf = s => ({
  noRoadName: s.noRoadName,
  notMajorRoad: s.notMajorRoad,
  settlement: s.settlement,
  landscape: s.landscape,
  terrain: s.terrain,
  arrows: s.arrows,
  years: s.yearsOn ? periodOf(s) : null,
  cameras: Object.entries(CAMERA_BOXES).some(([id]) => s[id])
    ? Object.entries(CAMERA_BOXES)
        .filter(([id]) => s[id])
        .map(([, cam]) => cam)
    : null,
  noBadCamera: s.noBadCamera && !Object.keys(CAMERA_BOXES).some(id => s[id]),
  source: s.source,
});
/* More about settings in words, for the history, after what each location must have. */
const toolDetails = s =>
  (s.noBadCamera || Object.keys(CAMERA_BOXES).some(id => s[id])) && s.useOlder
    ? ["older photos instead"]
    : [];
/* This tool's fields of a location read back from an unfinished search, checked (see cleanLocation). */
const cleanLocationFields = l => ({
  noRoadName: l.noRoadName === true,
  majorRoad: l.majorRoad === true,
  deadEnd: l.deadEnd === true,
  intersection: l.intersection === true,
  noArrows: l.noArrows === true,
  camera: typeof l.camera === "string" && Object.hasOwn(CAMERAS, l.camera) ? l.camera : "",
  ...(typeof l.source === "string" && SOURCE_WORD.test(l.source) ? { source: l.source } : {}),
  ...(l.indoor === true ? { indoor: true } : {}),
});

/*SHARED history.js*/

/*SHARED settings-file.js*/

/*SHARED unfinished-search.js*/

/*SHARED dialogs.js*/
