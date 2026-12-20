// Challenge Helper: the page's app code. Asked for by the owner in December 2026.
//
// How it works: the visitor chooses one map-making.app map file (JSON). The page lists the tags its
// locations have, without the tags that name a country and without "used" ("the file's tags"), and the
// visitor chooses one of them, or all locations ("10s" at first where the file has it: the owner tags
// locations with the seconds per round they suit). The page selects a number of locations at random for a
// GeoGuessr challenge (10 by default), from those with the tag chosen, by these rules ("selecting"):
//
//   - a location tagged "used" is never selected;
//   - no country or territory more than twice;
//   - at least three continents, where the locations to select from have that many;
//   - where possible, no country of the last two challenge maps downloaded since the page was opened
//     ("restingCountries"): the page tries, the rules above come first.
//
// The numbers of these three rules are the defaults; the visitor can change them under "Expert" in step 2
// (RULES, "expert").
//
// The selection is listed and shown on the map. Each location can be previewed (a link that opens it in
// Street View in a new tab, so the page needs no Google key) and removed: another random location then
// takes its place, and the removed one is left out until the file is chosen again. "Select new locations"
// draws a whole new selection.
//
// Two files download: the challenge map (the selected locations only, each as it is in the file) and the
// map that was chosen with the selected locations also tagged "used". Locations of a challenge map that
// was downloaded count as used from then on: they are not selected again and are tagged in every later
// download of the map, so several challenges can be made from one file in a row.
//
// Nothing is sent anywhere: the page talks to no server. Only the map's pictures come from OpenStreetMap.
//
// Like Distribution, this page does not use the code in src/shared/, which is about searches (settings,
// history, Google). Reading the file and finding a location's country are copied from Distribution
// (src/distribution/app.js: readMap, placeOf); the map follows src/shared/map.js.
//
// Shared state: `file` (the map file read, or null), `picked` (the selection), `pickedTag` (the tag it
// was made from), `rejected` (locations the visitor removed), `handedOut` (locations of challenge maps
// already downloaded) and `downloadedMaps` (the countries of each challenge map downloaded since the page
// was opened, for the countries that rest).
//
// Saved in the browser (localStorage, "challenge." + name): `tag` (the key of the tag chosen last, "" for
// all locations; used for the next file that has it), `count`, and the rules: `minContinents`,
// `maxPerCountry`, `restMaps`.

/* ---------- constants ---------- */
const STORE_PREFIX = "challenge.";
/* The tag chosen at first where the file has it (the owner's tags: "10s" and "40s", seconds per round). */
const DEFAULT_TAG = "10s";
/* The choice "All locations" in the list of tags: no tag. */
const ALL = "";
/* The tag of locations that were in a challenge before: never selected, and added by this page. */
const USED_TAG = "used";
/* How many locations a challenge has. */
const COUNT = { min: 1, max: 1000, default: 10 };
/* The rules of a selection, set under "Expert" in step 2 (app.js: expert): the limits of each and its
   default (the owner's values, December 2026). Each is saved under its name.
     minContinents  the continents a selection lies on, at least (1: any)
     maxPerCountry  how many locations of one country a selection may have
     restMaps       for how many challenge maps a country rests after one it was in (0: none; see
                    restingCountries) */
const RULES = {
  minContinents: { min: 1, max: 7, default: 3 },
  maxPerCountry: { min: 1, max: 1000, default: 2 },
  restMaps: { min: 0, max: 20, default: 2 },
};
/**
 * @typedef {{ minContinents: number, maxPerCountry: number, restMaps: number }} Rules
 * The rules as they are set.
 */
/** @type {Rules} */
const DEFAULT_RULES = {
  minContinents: RULES.minContinents.default,
  maxPerCountry: RULES.maxPerCountry.default,
  restMaps: RULES.restMaps.default,
};
/* The continents' names, as in Distribution. */
const CONTINENT_NAMES = {
  europe: "Europe",
  asia: "Asia",
  africa: "Africa",
  northamerica: "North America",
  southamerica: "South America",
  oceania: "Oceania",
  antarctica: "Antarctica",
};
/* Shown for a location in no country: far out at sea, and without a country code in the file. */
const UNKNOWN_NAME = "No country";
/* Larger files are refused before reading: a map of 130,000 locations is about 25 MB. */
const MAX_FILE_BYTES = 500 * 1000 * 1000;

/* ---------- helpers ---------- */
/* The page element with this id. */
const $ = id => document.getElementById(id);
/* A number with thousands separators: 12345 -> "12,345". */
const fmt = n => n.toLocaleString("en");
/* "1 location", "2 locations". */
const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many}`;
/* Settings saved in this browser, under "challenge." + name. get() returns the default d when nothing is
   saved or storage is blocked (private windows); set() quietly does nothing then. */
const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem(STORE_PREFIX + k);
      return v === null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(STORE_PREFIX + k, JSON.stringify(v));
    } catch {}
  },
};
/* A new element with properties and children: makeElement("b", {}, "text"). Copied from Lookout. */
const makeElement = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
};
/* A name made safe for a file name: "Malta: Dead ends" -> "malta-dead-ends" ("map" if nothing is left). */
const fileBase = name =>
  String(name)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80) || "map";
let regionNames;
try {
  regionNames = new Intl.DisplayNames(["en"], { type: "region" });
} catch {}
/* The English name of a country code: from the build's data, else the browser's, else the code. */
function placeName(code) {
  if (!code) return UNKNOWN_NAME;
  if (Object.hasOwn(PLACES, code)) return PLACES[code].name;
  try {
    const n = regionNames && regionNames.of(code);
    return n && n !== code ? n : code;
  } catch {
    return code;
  }
}
/* The country or territory at a position, from country-coder (offline, simplified borders that reach out
   to sea). Territory level, so Réunion is RE rather than France. undefined far out at sea. */
function countryAt(lat, lng) {
  try {
    const c = window.countryCoder?.iso1A2Code([lng, lat], { level: "territory" });
    return typeof c === "string" && /^[A-Z]{2}$/.test(c) ? c : undefined;
  } catch {
    return undefined;
  }
}
/* A continent's name, or "" for none. */
const continentName = c => (Object.hasOwn(CONTINENT_NAMES, c) ? CONTINENT_NAMES[c] : "");
/* A number from what was typed or saved: a whole number within the limits ({ min, max, default }), the
   default for anything that is no number. */
function cleanNumber(value, limits) {
  if (typeof value === "string") value = value.replace(/[\s,.'’]/g, "");
  const n = Math.round(Number(value));
  return Number.isFinite(n) && value !== "" && value !== null && typeof value !== "boolean"
    ? Math.min(limits.max, Math.max(limits.min, n))
    : limits.default;
}
/* The number of locations asked for. */
const cleanCount = value => cleanNumber(value, COUNT);

/* ---------- step 1: reading the map file ---------- */

/**
 * @typedef {{ lat: number, lng: number, code: string, index: number, tags: string[], keys: Set<string>,
 *   place: { code: string, continent: string } }} Location
 * One location of the map file: its position, the file's country code ("" for none), where it is in the
 * file's list (`index`), its tags as written and as compared (`keys`, see tagKey), and its country and
 * continent as this page counts them (placeOf).
 */

/**
 * The locations of a map-making.app map file. Accepts the list map-making.app exports ([{ lat, lng,
 * countryCode, extra: { tags }, … }]) and GeoGuessr's shape ({ name, customCoordinates: [...] }), which
 * the other tools write. Locations without a valid position are skipped and counted. Copied from
 * Distribution, with the tags added.
 * @param {string} text the file's content
 * @returns {{ error: string } | { data: object | object[], list: object[], locations: Location[],
 *   skipped: number }} `data` is the whole file and `list` its locations, as read, for the downloads.
 */
function readMap(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { error: "This file is not a JSON file. Choose the JSON file that map-making.app exports." };
  }
  const list = Array.isArray(data)
    ? data
    : data && Array.isArray(data.customCoordinates)
      ? data.customCoordinates
      : null;
  if (!list)
    return {
      error: "This file has no list of locations. Choose a map file that map-making.app exports as JSON.",
    };
  const locations = [];
  let skipped = 0;
  for (const [index, l] of list.entries()) {
    const lat = l && l.lat,
      lng = l && l.lng;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      skipped++;
      continue;
    }
    const code = typeof l.countryCode === "string" ? l.countryCode.trim().toUpperCase() : "";
    const tags =
      l.extra && Array.isArray(l.extra.tags) ? l.extra.tags.filter(t => typeof t === "string") : [];
    const location = {
      lat,
      lng,
      code: /^[A-Z]{2}$/.test(code) ? code : "",
      index,
      tags,
      keys: new Set(tags.map(tagKey)),
    };
    location.place = placeOf(location);
    locations.push(location);
  }
  if (!locations.length)
    return {
      error: skipped
        ? "None of the locations in this file has a valid position."
        : "This map has no locations yet.",
    };
  return { data, list, locations, skipped };
}

/**
 * The country and continent of one location, as in Distribution: the file's country code comes first
 * (map-making.app takes it from Google, and it is right at land borders, where country-coder's simplified
 * borders are not); the position fills in a missing code, and makes a country's code exact where the
 * location lies in one of its territories (a location coded US in Puerto Rico counts as Puerto Rico).
 * @returns {{ code: string, continent: string }} both "" for a location in no country
 */
function placeOf(location) {
  const here = countryAt(location.lat, location.lng);
  const hereContinent = here && Object.hasOwn(PLACES, here) ? PLACES[here].continent : "";
  if (location.code) {
    const code =
      here && Object.hasOwn(PLACES, here) && PLACES[here].country === location.code ? here : location.code;
    return { code, continent: Object.hasOwn(PLACES, code) ? PLACES[code].continent : hereContinent };
  }
  return here ? { code: here, continent: hereContinent } : { code: "", continent: "" };
}

/* ---------- the file's tags ---------- */

/* A tag as it is compared: capitals and spaces around it do not matter ("Used", " 10S "). */
const tagKey = tag => tag.trim().toLowerCase();
/* True when the location has the tag (given as its key). */
const hasTag = (location, tag) => location.keys.has(tag);

/* The tags that name a country or territory, as keys: the names the other tools tag locations with (the
   owner's list, "USA"), the names in this page's data and the browser's English names. */
const COUNTRY_TAG_KEYS = new Set();
for (const code of Object.keys(PLACES)) {
  COUNTRY_TAG_KEYS.add(tagKey(PLACES[code].name));
  if (Object.hasOwn(COUNTRY_TAGS, code)) COUNTRY_TAG_KEYS.add(tagKey(COUNTRY_TAGS[code]));
  try {
    const name = regionNames && regionNames.of(code);
    if (name) COUNTRY_TAG_KEYS.add(tagKey(name));
  } catch {}
}
const isCountryTag = tag => COUNTRY_TAG_KEYS.has(tagKey(tag));

/**
 * The tags a selection can be made from: every tag of the locations, except those that name a country
 * (they say where a location is, not what kind it is) and "used". Sorted by name, numbers in their order
 * ("10s" before "40s" before "100s").
 * @param {Location[]} locations
 * @returns {{ tags: { key: string, name: string }[], countryTags: number }} `name` is the tag as first
 *   written in the file; `countryTags` how many different country tags were left out.
 */
function fileTags(locations) {
  const found = new Map(),
    countries = new Set();
  for (const l of locations)
    for (const key of l.keys) {
      if (!key || key === USED_TAG) continue;
      if (isCountryTag(key)) {
        countries.add(key);
        continue;
      }
      if (!found.has(key)) found.set(key, { key, name: l.tags.find(t => tagKey(t) === key).trim() });
    }
  const tags = [...found.values()].sort((a, b) => a.key.localeCompare(b.key, "en", { numeric: true }));
  return { tags, countryTags: countries.size };
}

/* ---------- selecting ---------- */

/* The list in a random order (Fisher–Yates). `random` gives numbers from 0 up to 1, as Math.random. */
function shuffled(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
/* The continents the locations lie on. Locations in no country count for none. */
const continentsOf = locations => new Set(locations.map(l => l.place.continent).filter(Boolean));
/* The countries and territories the locations lie in. */
const countriesOf = locations => new Set(locations.map(l => l.place.code).filter(Boolean));
/* How many of the locations each country has. Locations in no country count together, under "". */
function perCountry(locations) {
  const counts = {};
  for (const l of locations) counts[l.place.code] = (counts[l.place.code] || 0) + 1;
  return counts;
}

/**
 * `start` filled up to `count` locations with candidates in the order given, leaving out those that would
 * make a country appear more than `maxPerCountry` times.
 * @param {Location[]} start
 * @param {Location[]} candidates
 * @param {number} count
 * @param {number} [maxPerCountry]
 * @returns {Location[]}
 */
function fillUp(start, candidates, count, maxPerCountry = DEFAULT_RULES.maxPerCountry) {
  const out = [...start],
    taken = new Set(start),
    counts = perCountry(start);
  for (const l of candidates) {
    if (out.length >= count) break;
    if (taken.has(l) || (counts[l.place.code] || 0) >= maxPerCountry) continue;
    out.push(l);
    taken.add(l);
    counts[l.place.code] = (counts[l.place.code] || 0) + 1;
  }
  return out;
}

/**
 * A random selection of `count` locations from the pool, with no country more than `rules.maxPerCountry`
 * times and on at least `rules.minContinents` continents (fewer where the pool or the count has fewer). It has fewer
 * than `count` locations where the pool cannot give more within the rules.
 *
 * First a plain random draw, which keeps the pool's own spread. Where that lands on too few continents
 * (a pool that is mostly Europe, say), the draw is made again starting from one random location on each
 * of as many random continents as needed.
 *
 * Countries that rest (those of the challenge maps downloaded just before, see restingCountries) are
 * avoided where possible: their locations come after all others in both draws, so they are taken only to
 * reach the count or the continents. The other rules come first.
 * @param {Location[]} pool
 * @param {number} count
 * @param {() => number} [random]
 * @param {Set<string>} [resting] the codes of the countries to avoid
 * @param {Rules} [rules]
 * @returns {Location[]}
 */
function drawSelection(pool, count, random = Math.random, resting = new Set(), rules = DEFAULT_RULES) {
  const wanted = Math.min(rules.minContinents, count, continentsOf(pool).size);
  // In a random order, the locations of resting countries last.
  const inOrder = () => {
    const all = shuffled(pool, random);
    return [...all.filter(l => !resting.has(l.place.code)), ...all.filter(l => resting.has(l.place.code))];
  };
  // Shuffled again, so that neither the locations of resting countries nor the seeds below always come
  // at the same rounds of the challenge.
  const plain = fillUp([], inOrder(), count, rules.maxPerCountry);
  if (continentsOf(plain).size >= wanted) return shuffled(plain, random);
  const order = inOrder();
  // The continents to start from, those first that the countries not resting reach.
  const reached = continentsOf(order.filter(l => !resting.has(l.place.code)));
  const all = shuffled([...continentsOf(pool)], random);
  const continents = [...all.filter(c => reached.has(c)), ...all.filter(c => !reached.has(c))].slice(
    0,
    wanted,
  );
  const seeds = continents.map(c => order.find(l => l.place.continent === c));
  return shuffled(fillUp(seeds, order, count, rules.maxPerCountry), random);
}

/**
 * A random location to take the place of a removed one: from the pool, not selected already, and from a
 * country the selection has fewer than `rules.maxPerCountry` times. While the selection is on fewer than
 * `rules.minContinents` continents, one from a further continent, where there is one. Among those, one from a
 * country that does not rest (see drawSelection), where there is one.
 * @param {Location[]} pool
 * @param {Location[]} selection the locations that stay
 * @param {() => number} [random]
 * @param {Set<string>} [resting] the codes of the countries to avoid
 * @param {Rules} [rules]
 * @returns {Location | null} null when the pool has none left within the rules
 */
function replacement(pool, selection, random = Math.random, resting = new Set(), rules = DEFAULT_RULES) {
  const taken = new Set(selection),
    counts = perCountry(selection);
  let candidates = pool.filter(l => !taken.has(l) && (counts[l.place.code] || 0) < rules.maxPerCountry);
  const have = continentsOf(selection);
  if (have.size < rules.minContinents) {
    const further = candidates.filter(l => l.place.continent && !have.has(l.place.continent));
    if (further.length) candidates = further;
  }
  const rested = candidates.filter(l => !resting.has(l.place.code));
  if (rested.length) candidates = rested;
  return candidates.length ? candidates[Math.floor(random() * candidates.length)] : null;
}

/* ---------- the two map files ---------- */

/* The file in the shape it was read in: map-making.app's list, or { name, customCoordinates } with its
   other fields kept. */
const inFileShape = (read, list) =>
  JSON.stringify(Array.isArray(read.data) ? list : { ...read.data, customCoordinates: list });

/**
 * The challenge map: the selected locations only, in the order shown, each exactly as it is in the file
 * (position, view, panorama, tags and every other field).
 * @param {ReturnType<typeof readMap>} read
 * @param {Location[]} selection
 */
const challengeFile = (read, selection) =>
  inFileShape(
    read,
    selection.map(l => read.list[l.index]),
  );

/**
 * The map file again, with these locations also tagged "used". Nothing else changes: the other locations,
 * and each location's other tags and fields, are copied as they are.
 * @param {ReturnType<typeof readMap>} read
 * @param {Iterable<Location>} used
 */
function usedFile(read, used) {
  const list = read.list.slice();
  for (const l of used) {
    if (hasTag(l, USED_TAG)) continue;
    const item = read.list[l.index];
    list[l.index] = { ...item, extra: { ...item.extra, tags: [...item.extra.tags, USED_TAG] } };
  }
  return inFileShape(read, list);
}

/**
 * A link that opens a location of the file in Street View, facing as it does in the map: its panorama
 * where it has one, else the nearest to its position. Google's documented address for such links, so it
 * works without a key.
 * @param {object} item a location as it is in the file; its position has been checked (readMap)
 */
function previewLink(item) {
  const number = (v, fallback) => (Number.isFinite(v) ? v : fallback);
  const params = new URLSearchParams({ api: "1", map_action: "pano" });
  if (typeof item.panoId === "string" && item.panoId && item.panoId.length <= 200)
    params.set("pano", item.panoId);
  params.set("viewpoint", `${item.lat},${item.lng}`);
  params.set("heading", String(Math.round(number(item.heading, 0))));
  params.set("pitch", String(Math.round(number(item.pitch, 0))));
  // The zoom as such links take it: the field of view in degrees, 180° halved for each step of zoom, kept
  // within the 10° to 100° they accept (linkFov in src/shared/map.js).
  params.set("fov", String(Math.round(Math.min(100, Math.max(10, 180 / 2 ** number(item.zoom, 0))))));
  return "https://www.google.com/maps/@?" + params;
}

/* ---------- the page ---------- */

/** @type {null | { fileName: string, read: ReturnType<typeof readMap>,
 *   tags: ReturnType<typeof fileTags>["tags"], countryTags: number }} */
let file = null;
/** @type {Location[]} */
let picked = [];
let pickedTag = ALL;
/* Locations the visitor removed from a selection: left out until the file is chosen again. */
let rejected = new Set();
/* Locations of challenge maps already downloaded: not selected again, and tagged "used" in the download
   of the map. */
let handedOut = new Set();
/* The challenge maps downloaded since the page was opened, oldest first, whatever the file or tag: each
   with the selection it came from (`draw`, counted up by "Select locations") and its countries. A
   selection downloaded again, after a change, replaces its entry. */
/** @type {{ draw: number, countries: Set<string> }[]} */
const downloadedMaps = [];
let draw = 0;
/* The rules as set under "Expert" (app.js: expert). */
/** @type {Rules} */
const rules = { ...DEFAULT_RULES };
/* The countries that rest: those of the last `rules.restMaps` challenge maps downloaded before the
   selection shown. A new selection avoids them where it can, so with 2, the default, a country in one
   challenge map comes again in the fourth at the earliest (the owner's wish, December 2026). */
function restingCountries() {
  const before = downloadedMaps.filter(m => m.draw !== draw);
  // (slice(-0) would be all of them, so 0 is told apart)
  const last = rules.restMaps ? before.slice(-rules.restMaps) : [];
  return new Set(last.flatMap(m => [...m.countries]));
}
/* "the last 2 challenge maps", "the last challenge map": the maps whose countries rest. */
const lastMaps = () =>
  rules.restMaps === 1 ? "the last challenge map" : `the last ${rules.restMaps} challenge maps`;
/* "once", "2 times". */
const times = n => (n === 1 ? "once" : `${fmt(n)} times`);
/* How many of the locations lie in a resting country. */
const restingIn = locations => {
  const resting = restingCountries();
  return locations.filter(l => resting.has(l.place.code)).length;
};

/* True for a choice step 2 offers: one of the file's tags (as its key), or all locations. */
const isChoice = tag => tag === ALL || (!!file && file.tags.some(t => t.key === tag));
/* The tag chosen in step 2, as its key; ALL for all locations. */
const currentTag = () => (isChoice($("tag").value) ? $("tag").value : ALL);
/* ' tagged "10s"' for a tag as the file writes it, and nothing for all locations: "5 locations tagged
   "10s"", "5 locations". */
const taggedWords = tag => (tag === ALL ? "" : ` tagged "${file.tags.find(t => t.key === tag).name}"`);
/* The locations a selection may be made from: with the tag (any, for all locations), not tagged "used",
   not removed by the visitor and not in a challenge map downloaded before. */
const poolOf = tag =>
  file.read.locations.filter(
    l => (tag === ALL || hasTag(l, tag)) && !hasTag(l, USED_TAG) && !rejected.has(l) && !handedOut.has(l),
  );
/* The choice step 2 starts with for a new file: the tag chosen last time, else "10s", where the file has
   it with locations free; else its first tag that has some; else all locations. */
function firstChoice() {
  const free = tag => isChoice(tag) && poolOf(tag).length > 0;
  const saved = store.get("tag", DEFAULT_TAG);
  if (typeof saved === "string" && free(saved)) return saved;
  if (free(DEFAULT_TAG)) return DEFAULT_TAG;
  return file.tags.find(t => free(t.key))?.key ?? ALL;
}

/* ---------- step 1: choosing a file ---------- */
async function loadFile(chosen) {
  $("fileError").hidden = true;
  if (!chosen) return;
  if (chosen.size > MAX_FILE_BYTES) return showError("This file is too large: map files are much smaller.");
  $("fileInfo").hidden = false;
  $("fileInfo").textContent = "Reading " + chosen.name + "…";
  let text;
  try {
    text = await chosen.text();
  } catch {
    return showError("This file could not be read. Try choosing it again.");
  }
  const read = readMap(text);
  if (read.error) return showError(read.error);
  file = { fileName: chosen.name.slice(0, 200), read, ...fileTags(read.locations) };
  startOver();
  render(firstChoice());
}
function showError(text) {
  file = null;
  startOver();
  $("fileInfo").hidden = true;
  $("fileError").textContent = text;
  $("fileError").hidden = false;
  render();
}
/* Forgets the selection and everything remembered about the file before. */
function startOver() {
  picked = [];
  rejected = new Set();
  handedOut = new Set();
  $("selectNote").hidden = $("downloadStatus").hidden = true;
}
$("file").addEventListener("change", () => {
  loadFile($("file").files[0]);
  $("file").value = ""; // so choosing the same file again reads it again
});
// A file dropped anywhere on the page is read; the browser would open it otherwise.
window.addEventListener("dragover", e => {
  e.preventDefault();
  $("drop").classList.add("over");
});
window.addEventListener("dragleave", e => {
  if (!e.relatedTarget) $("drop").classList.remove("over");
});
window.addEventListener("drop", e => {
  e.preventDefault();
  $("drop").classList.remove("over");
  loadFile(e.dataTransfer?.files?.[0]);
});

/* ---------- step 2: which locations and how many ---------- */
$("tag").addEventListener("change", () => {
  store.set("tag", currentTag());
  render();
});
$("count").addEventListener("change", () => {
  const count = cleanCount($("count").value);
  $("count").value = fmt(count);
  store.set("count", count);
});

/* Shows a note under "Select locations", or hides it when there is nothing to say. */
function showSelectNote(text) {
  $("selectNote").textContent = text;
  $("selectNote").hidden = !text;
}

/* A new selection, replacing the one shown. Says so when the rules or the file leave fewer locations, or
   fewer continents, than asked for. */
$("select").addEventListener("click", () => {
  if (!file) return;
  const tag = currentTag(),
    count = cleanCount($("count").value),
    pool = poolOf(tag);
  $("count").value = fmt(count);
  draw++;
  picked = drawSelection(pool, count, Math.random, restingCountries(), rules);
  pickedTag = tag;
  $("downloadStatus").hidden = true;
  const notes = [];
  if (picked.length < count)
    notes.push(
      picked.length === pool.length
        ? `Only ${plural(pool.length, "location", "locations")}${taggedWords(tag)} ${pool.length === 1 ? "is" : "are"} free to select.`
        : `Only ${plural(picked.length, "location", "locations")} could be selected: the ${fmt(pool.length)} free locations${taggedWords(tag)} lie in ${plural(countriesOf(pool).size, "country", "countries")}, and none may appear more than ${times(rules.maxPerCountry)}.`,
    );
  const continents = continentsOf(picked).size;
  if (picked.length >= rules.minContinents && continents < rules.minContinents)
    notes.push(
      `The free locations${taggedWords(tag)} lie on only ${plural(continents, "continent", "continents")}.`,
    );
  const resting = restingIn(picked);
  if (resting)
    notes.push(
      `${plural(resting, "location lies", "locations lie")} in a country of ${lastMaps()} downloaded: the other free locations were not enough.`,
    );
  showSelectNote(notes.join(" "));
  render();
  showSelection();
});

/* ---------- step 3: the selected locations ---------- */

/* Takes a location out of the selection and puts another random one in its place. */
function removeLocation(location) {
  const at = picked.indexOf(location);
  if (at < 0) return;
  rejected.add(location);
  const rest = picked.filter(l => l !== location);
  const next = replacement(poolOf(pickedTag), rest, Math.random, restingCountries(), rules);
  picked = next ? picked.map(l => (l === location ? next : l)) : rest;
  $("downloadStatus").hidden = true;
  showSelectNote(
    next
      ? restingIn([next])
        ? `Its place is taken by a location in a country of ${lastMaps()} downloaded: no other was free.`
        : ""
      : `No other location${taggedWords(pickedTag)} is free to take its place: ${plural(picked.length, "location is", "locations are")} left.`,
  );
  render();
  showSelection();
}

/* "Europe", or "" for a location in no country. */
const continentOf = location => continentName(location.place.continent);

/* The row of a selected location in the list: its number, where it is (a button that shows it on the
   map), "Preview" and "Remove". */
function pickedRow(location, number) {
  const where = makeElement(
    "button",
    { type: "button", className: "linkbtn where", title: "Show on the map" },
    placeName(location.place.code),
    makeElement("small", {}, continentOf(location) || "No continent"),
  );
  where.addEventListener("click", () => openPin(location));
  const remove = makeElement("button", { type: "button", className: "linkbtn rm" }, "Remove");
  remove.setAttribute("aria-label", `Remove location ${number}, ${placeName(location.place.code)}`);
  remove.addEventListener("click", () => removeLocation(location));
  return makeElement(
    "li",
    {},
    makeElement("span", { className: "number" }, String(number)),
    where,
    previewAnchor(location, number),
    remove,
  );
}
/* The "Preview" link of a location: Street View in a new tab. Google is not told which page the visitor
   comes from. */
function previewAnchor(location, number, className = "") {
  const a = makeElement(
    "a",
    {
      href: previewLink(file.read.list[location.index]),
      target: "_blank",
      rel: "noopener noreferrer",
      className,
    },
    className ? "Preview in Street View" : "Preview",
  );
  a.setAttribute(
    "aria-label",
    `Preview location ${number}, ${placeName(location.place.code)}, in Street View`,
  );
  return a;
}

/* ---------- step 4: downloads ---------- */
/* Lets the browser download the content as a file. */
function download(content, fileName, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = makeElement("a", { href: url, download: fileName });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
/* Today's date for a file name, as the visitor's clock has it: "2026-12-20". */
function today() {
  const d = new Date();
  const two = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
/* The start of both files' names: the chosen file's, without the ending this page gave an earlier
   download of it ("my-map-used-2026-12-20.json" -> "my-map"), so the names do not grow. */
const downloadBase = () =>
  fileBase(file.fileName.replace(/\.json$/i, "")).replace(/-used-\d{4}-\d{2}-\d{2}$/, "") || "map";

function showDownloadStatus(text) {
  $("downloadStatus").textContent = text;
  $("downloadStatus").hidden = false;
}
$("downloadChallenge").addEventListener("click", () => {
  if (!file || !picked.length) return;
  download(
    challengeFile(file.read, picked),
    // The tag is part of the name ("my-map-challenge-10s-2026-12-20.json"); all locations have none.
    `${downloadBase()}-challenge-${pickedTag === ALL ? "" : fileBase(pickedTag) + "-"}${today()}.json`,
    "application/json",
  );
  // From now on these locations count as used, whatever is selected next, and their countries rest.
  for (const l of picked) handedOut.add(l);
  const entry = { draw, countries: countriesOf(picked) };
  const at = downloadedMaps.findIndex(m => m.draw === draw);
  if (at < 0) downloadedMaps.push(entry);
  else downloadedMaps[at] = entry;
  showDownloadStatus(
    `Challenge map downloaded: ${plural(picked.length, "location", "locations")}. Download your map with "used" tags too, so they are not selected again.`,
  );
  render();
});
$("downloadUsed").addEventListener("click", () => {
  if (!file || !picked.length) return;
  const used = new Set([...handedOut, ...picked]);
  download(usedFile(file.read, used), `${downloadBase()}-used-${today()}.json`, "application/json");
  const pending = picked.some(l => !handedOut.has(l));
  showDownloadStatus(
    `Your map downloaded, with ${plural(used.size, "location", "locations")} newly tagged "used".` +
      (pending ? " Download the challenge map of this selection too." : ""),
  );
});

/* ---------- map ---------- */
let map = null,
  layer = null;
/* The pin of each selected location, to open its popup from the list. */
const pins = new Map();
function initMap() {
  if (FRAMED || map) return;
  map = L.map("map", { worldCopyJump: true }).setView([25, 10], 2);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  layer = L.layerGroup().addTo(map);
  drawPins();
}
window.addEventListener("load", initMap);

/* Draws the selection: a pin with its number in the list for each location, with a popup that names the
   country and has "Preview" and "Remove". The popup is made of elements, never of HTML text, as country
   codes come from the file. */
function drawPins() {
  if (!map) return;
  layer.clearLayers();
  pins.clear();
  picked.forEach((location, i) => {
    const number = i + 1;
    const remove = makeElement("button", { type: "button", className: "linkbtn rm" }, "Remove");
    remove.addEventListener("click", () => removeLocation(location));
    const popup = makeElement(
      "div",
      { className: "pop" },
      makeElement("b", {}, `${number}. ${placeName(location.place.code)}`),
      continentOf(location),
      previewAnchor(location, number, "sv"),
      remove,
    );
    const pin = L.marker([location.lat, location.lng], {
      // (the number is the pin's only content: a number this page counted, not text from the file)
      icon: L.divIcon({ className: "pin", html: String(number), iconSize: [26, 26] }),
      title: `${number}. ${placeName(location.place.code)}`,
      alt: `Location ${number}, ${placeName(location.place.code)}`,
    })
      .bindPopup(popup, { minWidth: 200 })
      .addTo(layer);
    pins.set(location, pin);
  });
}
/* Moves the map so the whole selection is in view. */
function showSelection() {
  if (!map || !picked.length) return;
  map.closePopup();
  map.fitBounds(L.latLngBounds(picked.map(l => [l.lat, l.lng])), { padding: [40, 40], maxZoom: 6 });
}
/* Shows one location on the map and opens its popup. */
function openPin(location) {
  const pin = pins.get(location);
  if (!map || !pin) return;
  map.setView([location.lat, location.lng], Math.max(map.getZoom(), 5));
  pin.openPopup();
}

/* ---------- the page as a whole ---------- */
/* Shows the page as the state has it. `choose` sets the choice of step 2 (for a new file); without it
   the choice stays. */
function render(choose) {
  // Step 2: the file's tags, each with the locations it still has to select from.
  const tag = file && isChoice(choose) ? choose : file ? currentTag() : ALL;
  const option = (value, text, free) => makeElement("option", { value, disabled: !free }, text);
  if (file) {
    // Counted in one pass over the locations, as a map may have many tags.
    const free = { [ALL]: 0 };
    for (const l of poolOf(ALL)) {
      free[ALL]++;
      for (const key of l.keys) free[key] = (free[key] || 0) + 1;
    }
    $("tag").replaceChildren(
      ...file.tags.map(t => option(t.key, `${t.name} (${fmt(free[t.key] || 0)} free)`, free[t.key])),
      option(ALL, `All locations (${fmt(free[ALL])} free)`, free[ALL]),
    );
    $("tag").value = tag;
  } else $("tag").replaceChildren(option(ALL, "Choose a map file first", true));
  $("tag").disabled = !file;
  $("select").disabled = !file || !poolOf(currentTag()).length;
  $("select").textContent = picked.length ? "Select new locations" : "Select locations";
  // Step 1: what the file has.
  if (file) {
    const all = file.read.locations;
    const used = all.filter(l => hasTag(l, USED_TAG)).length;
    $("fileInfo").hidden = false;
    $("fileInfo").textContent =
      `${plural(all.length, "location", "locations")}, ${fmt(used)} tagged "${USED_TAG}". ` +
      (file.tags.length
        ? `${plural(file.tags.length, "tag", "tags")} to select from`
        : "No tags to select from") +
      (file.countryTags ? `; ${plural(file.countryTags, "country tag", "country tags")} left out.` : ".") +
      (file.read.skipped ? ` ${fmt(file.read.skipped)} skipped: no valid position.` : "");
  }
  // Step 3: the selection.
  $("pickedEmpty").hidden = $("pickedSummary").hidden = $("pickedHint").hidden = true;
  if (picked.length) {
    $("pickedSummary").hidden = $("pickedHint").hidden = false;
    $("pickedSummary").textContent =
      `${plural(picked.length, "location", "locations")}${taggedWords(pickedTag)} in ` +
      `${plural(countriesOf(picked).size, "country", "countries")} on ` +
      `${plural(continentsOf(picked).size, "continent", "continents")}.`;
  } else $("pickedEmpty").hidden = false;
  $("picked").replaceChildren(...picked.map((l, i) => pickedRow(l, i + 1)));
  // Step 4
  $("downloadChallenge").disabled = $("downloadUsed").disabled = !picked.length;
  drawPins();
}

/* ---------- expert: the rules of a selection ---------- */
/* The fields under "Expert" in step 2, one per rule, with the rule's name as the field's id. Closed until
   asked for: the defaults suit most challenges (the owner's wish, December 2026). A changed rule counts
   from the next selection or replacement on; the selection shown stays as it is. */

/* Shows the rules: in their fields, as the one-line summary of the closed section with "changed" where
   they differ from the defaults (as "More options" in the other tools), and in the hint of step 2. */
function showRules() {
  for (const name of Object.keys(RULES)) $(name).value = fmt(rules[name]);
  $("sumExpert").textContent =
    `${plural(rules.minContinents, "continent", "continents")}, ${fmt(rules.maxPerCountry)} per country, ` +
    (rules.restMaps ? `rest for ${plural(rules.restMaps, "map", "maps")}` : "no rest");
  const changed = Object.keys(RULES).some(name => rules[name] !== RULES[name].default);
  $("expert").classList.toggle("changed", changed);
  $("expert").querySelector(".more-changed")?.remove();
  if (changed) $("sumExpert").after(makeElement("span", { className: "more-changed" }, "changed"));
  $("rulesHint").textContent =
    "Chosen at random" +
    (rules.minContinents > 1 ? `, from at least ${fmt(rules.minContinents)} continents` : "") +
    `, with no country more than ${times(rules.maxPerCountry)}. Locations tagged "${USED_TAG}" are left out.` +
    (rules.restMaps
      ? ` When you make several challenge maps in a row, the countries of ${lastMaps()} you downloaded are avoided where possible.`
      : "");
}
for (const name of Object.keys(RULES))
  $(name).addEventListener("change", () => {
    rules[name] = cleanNumber($(name).value, RULES[name]);
    store.set(name, rules[name]);
    showRules();
  });
$("rulesReset").addEventListener("click", () => {
  for (const name of Object.keys(RULES)) {
    rules[name] = RULES[name].default;
    store.set(name, rules[name]);
  }
  showRules();
});

/* ---------- start ---------- */
{
  $("count").value = fmt(cleanCount(store.get("count", COUNT.default)));
  for (const name of Object.keys(RULES)) rules[name] = cleanNumber(store.get(name, null), RULES[name]);
  showRules();
  render();
}
