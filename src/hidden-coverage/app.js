// Hidden coverage: the page's app code. A prototype, asked for by the owner in November 2026; not linked
// from the other tools yet.
//
// What it is for: Google has official Street View panoramas that cannot be reached by clicking on Google
// Maps. Google keeps (at least) three separate records of where panoramas are, and a panorama can be
// missing from any of them while its direct link still opens:
//
//   the nearest panorama   what a click on the map asks for: "which panorama is nearest to this spot?"
//   the blue lines         pictures (map tiles) of where coverage is drawn
//   the list of a tile     every panorama Google lists inside one map tile at zoom 17 (what the "Zoom"
//                          provider of other generators reads)
//
// The page checks panoramas against all three and sorts each into a kind (see KINDS and kindOf):
//
//   listed    no blue line, not the answer to a click, but in the list of a tile
//   link      no blue line, not the answer to a click, not in a list: only its link, or the panoramas
//             next to it, lead there (much of Google Arts & Culture)
//   line      a blue line is drawn, but a click there opens another panorama or none
//   noline    a click opens it, but no blue line is drawn
//   ghost     a blue line with no panorama found on it (a spot, not a panorama)
//   gone      a link the visitor gave whose panorama Google no longer has
//
// Two ways to find them:
//
//   Scan an area (step 1): every map tile in the area shown is read (its list and its blue lines); one
//   panorama per cell of `spacing` metres is checked, and so are the panoramas Google names as lying next
//   to each (that is how "line" panoramas are found: no list has them, but their neighbours name them).
//   Last, blue lines with no known panorama near them are asked for their nearest panorama ("ghost").
//
//   Check links (step 2): each panorama id found in the pasted text (or added from a map-making.app map
//   file) is checked, and from every hidden one the search goes on to the panoramas next to it, up to a
//   limit, so one link uncovers its whole group. That can be switched off, to check only what was given.
//
// An older photo of a place that has a newer one is not hidden (Google Maps shows it under "See more
// dates"), so it counts as ordinary.
//
// The requests: all go to addresses Google does not document (see "Google"), without a key. They may
// change or stop without notice; every answer is checked like any untrusted input. A request that fails
// is never read as "nothing there": the panorama is counted as "could not be checked" instead.
//
// This page uses none of src/shared/'s code (that is about the searches of the two map tools, through
// Google's script and a key), only the shared styles and the map's markup (stage.html).
//
// Shared state: `map` (Leaflet), `found` (the panoramas and spots found, by kind), `run` (the search going
// on, or null) and `counts`.
//
// Google Arts & Culture: the build puts in `ARTS`, the Street View pages of artsandculture.google.com with
// their panoramas (made monthly by tools/arts-and-culture.js). Step 2 can add them to the field, all or
// only those first seen since a month; a finding from that list shows the page's title and a link to it.
//
// Saved in the browser (localStorage, "hidden." + name): `spacing`, `maxTiles`, `parallel`,
// `islandLimit`, `around` (whether the panoramas next to a link are checked too) and `view` (where the
// map was).

/**
 * @typedef {object} Pano         A panorama as Google describes it (panoDetails, nearestPanorama).
 * @property {string} id
 * @property {number} lat
 * @property {number} lng
 * @property {boolean} official   Google's own (not a visitor's photosphere)
 * @property {string} date        "2014-11", or "" when Google gives none
 * @property {string} source      Google's word for where it comes from ("launch", "scout"), or ""
 * @property {string} country     two-letter code, or ""
 * @property {string} place       a name Google attaches ("Tippet Rise Art Center"), or ""
 * @property {number} heading     the direction the camera faced, in degrees
 * @property {{id: string, lat: number, lng: number}[]} neighbours  the panoramas next to it
 * @property {string[]} otherDates  the ids of other photos of the same place
 * @property {boolean} newerExists  a newer photo of the same place exists
 *
 * @typedef {object} Finding      What the page found: a panorama of some kind, or a spot (ghost, gone).
 * @property {string} kind        a key of KINDS
 * @property {string} [id]        the panorama id (none for a ghost)
 * @property {number} [lat]
 * @property {number} [lng]
 * @property {string} [date]
 * @property {string} [source]
 * @property {string} [country]
 * @property {string} [place]
 * @property {number} [heading]
 * @property {string} [artsPage]  the id of its Google Arts & Culture page, if it has one
 * @property {string} [artsTitle] that page's title
 */

/* ---------- constants ---------- */
const STORE_PREFIX = "hidden.";
/* The zoom of the map tiles everything is counted in: Google's list of a tile exists at this zoom only. */
const TILE_ZOOM = 17;
const TILE_PIXELS = 256;
/* A panorama counts as "the answer to a click" when the nearest panorama Google gives for its own
   position lies within this many metres. Along a road, photos are about 10 m apart, so a newer drive of
   the same road has one within this distance; a hidden side track does not, except where it meets the
   road. */
const FIND_RADIUS = 10;
/* A blue line counts as drawn at a panorama when it passes within this many metres: the lines follow
   Google's road data, a few metres off the photos. */
const LINE_REACH = 8;
/* After this many requests in a row without an answer, the search stops: Google is refusing or the
   connection is gone, and going on would only pile up requests. */
const MAX_FAILURES_IN_A_ROW = 8;
const PANO_ID = /^[A-Za-z0-9_-]{22}$/;
/* The most panoramas checked from one text of links or one map file. */
const MAX_IDS = 20000;
/* Larger map files are refused before reading. */
const MAX_FILE_BYTES = 100 * 1000 * 1000;
/* The settings, each with its default and limits. */
const SETTINGS = {
  spacing: { default: 30, min: 10, max: 200 },
  maxTiles: { default: 150, min: 1, max: 5000 },
  parallel: { default: 4, min: 1, max: 12 },
  islandLimit: { default: 300, min: 1, max: 5000 },
};
/* The kinds of findings, in the order listed: the name shown and used as the tag in the map file, a line
   of explanation, the colour of its dots, and whether it is a panorama (and so goes into the map file). */
const KINDS = {
  listed: {
    name: "Listed only",
    about: "No blue line and cannot be clicked, but Google lists it for its map tile.",
    color: "#d6336c",
    pano: true,
  },
  link: {
    name: "Direct link only",
    about: "No blue line, cannot be clicked, not listed: only its link or a panorama next to it leads there.",
    color: "#7048e8",
    pano: true,
  },
  line: {
    name: "Blue line, not clickable",
    about: "A blue line is drawn, but a click there opens another panorama or none.",
    color: "#f2a900",
    pano: true,
  },
  noline: {
    name: "Clickable, no blue line",
    about: "A click on the map opens it, but no blue line is drawn.",
    color: "#2f9e44",
    pano: true,
  },
  ghost: {
    name: "Blue line without a panorama",
    about: "No panorama was found on this piece of blue line. Not in the map file.",
    color: "#868e96",
    pano: false,
  },
  gone: {
    name: "No longer exists",
    about: "A link you gave whose panorama Google no longer has. Not in the map file.",
    color: "#14213d",
    pano: false,
  },
};

/* ---------- helpers ---------- */
/* The page element with this id. */
const $ = id => document.getElementById(id);
/* A number with thousands separators: 12345 -> "12,345". */
const fmt = n => n.toLocaleString("en");
/* Settings saved in this browser, under "hidden." + name. get() returns the default d when nothing is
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
/* A whole number within a setting's limits, or its default when the value is not a number. */
function cleanSetting(name, value) {
  const s = SETTINGS[name];
  const n = Math.round(Number(value));
  return Number.isFinite(n) && value !== "" && value !== null
    ? Math.min(s.max, Math.max(s.min, n))
    : s.default;
}
const wait = ms => new Promise(done => setTimeout(done, ms));
const isLat = v => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 90;
const isLng = v => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 180;
/* Metres between two positions (haversine). */
function distance(a, b) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/* ---------- map tiles ---------- */
/* Positions in pixels of the whole world at TILE_ZOOM (Web Mercator, as every web map uses). */
const WORLD_PIXELS = TILE_PIXELS * 2 ** TILE_ZOOM;
function worldPixel(lat, lng) {
  const sin = Math.min(0.9999, Math.max(-0.9999, Math.sin((lat * Math.PI) / 180)));
  return {
    x: WORLD_PIXELS * (0.5 + lng / 360),
    y: WORLD_PIXELS * (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)),
  };
}
function positionOfPixel(x, y) {
  const n = Math.PI * (1 - (2 * y) / WORLD_PIXELS);
  return { lat: (Math.atan(Math.sinh(n)) * 180) / Math.PI, lng: (x / WORLD_PIXELS) * 360 - 180 };
}
/* The tile a position lies in. */
function tileAt(lat, lng) {
  const p = worldPixel(lat, lng);
  const last = 2 ** TILE_ZOOM - 1;
  return {
    x: Math.min(last, Math.max(0, Math.floor(p.x / TILE_PIXELS))),
    y: Math.min(last, Math.max(0, Math.floor(p.y / TILE_PIXELS))),
  };
}
/* Every tile that touches an area { south, west, north, east }, row by row from the north-west. */
function tilesIn(area) {
  const a = tileAt(area.north, area.west),
    b = tileAt(area.south, area.east);
  const tiles = [];
  for (let y = a.y; y <= b.y; y++) for (let x = a.x; x <= b.x; x++) tiles.push({ x, y });
  return tiles;
}
/* How many tiles touch an area, without listing them. */
function tileCount(area) {
  const a = tileAt(area.north, area.west),
    b = tileAt(area.south, area.east);
  return Math.max(0, b.x - a.x + 1) * Math.max(0, b.y - a.y + 1);
}
/* Metres per pixel of a tile at a latitude. */
const metresPerPixel = lat => (40075016.7 * Math.cos((lat * Math.PI) / 180)) / WORLD_PIXELS;
const inArea = (p, area) =>
  p.lat >= area.south && p.lat <= area.north && p.lng >= area.west && p.lng <= area.east;

/* ---------- cells ---------- */
/* The ground is divided into cells about `spacing` metres wide; one panorama per cell is checked, and the
   last pass asks about blue lines only in cells without a known panorama. A cell's name: */
function cellKey(lat, lng, spacing) {
  const high = spacing / 111320;
  // The width in degrees follows the latitude, in whole degrees so that neighbours share one grid.
  const wide = high / Math.max(0.05, Math.cos((Math.round(lat) * Math.PI) / 180));
  return Math.floor(lat / high) + "," + Math.floor(lng / wide);
}
/* The cell of a position and the eight around it. */
function cellsAround(lat, lng, spacing) {
  const high = spacing / 111320;
  const wide = high / Math.max(0.05, Math.cos((Math.round(lat) * Math.PI) / 180));
  const keys = [];
  for (const dy of [-1, 0, 1])
    for (const dx of [-1, 0, 1]) keys.push(cellKey(lat + dy * high, lng + dx * wide, spacing));
  return keys;
}

/* ---------- reading Google's answers ---------- */
/* Google's answers are nested lists without names; these functions take out what the page needs and check
   every value, as the answers are undocumented and untrusted. The positions in the lists were worked out
   on real answers (November 2026) and match the streetlevel library by sk-zk. */

/* The value at a path of positions, or undefined: at(list, 5, 0, 1). */
function at(list, ...path) {
  let v = list;
  for (const i of path) {
    if (!Array.isArray(v)) return undefined;
    v = v[i];
  }
  return v;
}
const cleanWord = (v, pattern) => (typeof v === "string" && pattern.test(v) ? v : "");
/* The panoramas in the list of a tile: [{ id, lat, lng }], Google's own only. */
function readTileList(data) {
  const items = at(data, 1, 1);
  if (!Array.isArray(items)) return [];
  const list = [];
  for (const item of items) {
    const id = at(item, 0, 0, 1),
      lat = at(item, 0, 2, 0, 2),
      lng = at(item, 0, 2, 0, 3);
    if (at(item, 0, 0, 0) === 2 && typeof id === "string" && PANO_ID.test(id) && isLat(lat) && isLng(lng))
      list.push({ id, lat, lng });
  }
  return list;
}
/* One panorama from its description, or null when the description is not one.
   @returns {Pano | null} */
function readPano(msg) {
  const id = at(msg, 1, 1),
    lat = at(msg, 5, 0, 1, 0, 2),
    lng = at(msg, 5, 0, 1, 0, 3);
  if (typeof id !== "string" || !isLat(lat) || !isLng(lng)) return null;
  const dateOf = d =>
    Number.isInteger(at(d, 0)) &&
    Number.isInteger(at(d, 1)) &&
    d[0] > 1990 &&
    d[0] < 2200 &&
    d[1] >= 1 &&
    d[1] <= 12
      ? d[0] + "-" + String(d[1]).padStart(2, "0")
      : "";
  const date = dateOf(at(msg, 6, 7));
  // The panoramas Google names with this one: those next to it, and other photos of the same place
  // (the positions of those in the list are given separately, each with its date).
  const named = at(msg, 5, 0, 3, 0);
  const others = Array.isArray(named) ? named : [];
  const otherDates = [];
  let newerExists = false;
  const sameplace = new Set();
  for (const entry of Array.isArray(at(msg, 5, 0, 8)) ? at(msg, 5, 0, 8) : []) {
    const index = at(entry, 0),
      otherId = at(others, index, 0, 1);
    if (typeof otherId !== "string" || otherId === id) continue;
    sameplace.add(index);
    otherDates.push(otherId);
    const otherDate = dateOf(at(entry, 1));
    if (date && otherDate && otherDate > date) newerExists = true;
  }
  const neighbours = [];
  others.forEach((other, index) => {
    const otherId = at(other, 0, 1),
      otherLat = at(other, 2, 0, 2),
      otherLng = at(other, 2, 0, 3);
    if (sameplace.has(index) || otherId === id || at(other, 0, 0) !== 2) return;
    if (typeof otherId === "string" && PANO_ID.test(otherId) && isLat(otherLat) && isLng(otherLng))
      neighbours.push({ id: otherId, lat: otherLat, lng: otherLng });
  });
  const heading = at(msg, 5, 0, 1, 2, 0);
  const names = [at(msg, 3, 0, 0), at(msg, 3, 2, 0, 0)].filter(n => typeof n === "string" && n.trim());
  return {
    id,
    lat,
    lng,
    official: at(msg, 1, 0) === 2 && PANO_ID.test(id),
    date,
    source: cleanWord(at(msg, 6, 5, 2), /^[a-z_]{1,30}$/),
    country: cleanWord(at(msg, 5, 0, 1, 4), /^[A-Z]{2}$/),
    place: [...new Set(names)].join(", ").slice(0, 120),
    heading: typeof heading === "number" && Number.isFinite(heading) ? ((heading % 360) + 360) % 360 : 0,
    neighbours,
    otherDates,
    newerExists,
  };
}
/* The panorama ids in a text of Google Maps links and ids, one per line: { ids, unread } with the number
   of lines nothing was found in. Reads "…!1s<id>!2e0…" (links copied from Google Maps), "pano=", "panoid="
   and "sv_pid=" (Google Arts & Culture), and a line that is just an id. */
function idsFromText(text) {
  const ids = [];
  let unread = 0;
  for (const raw of String(text).split(/\r?\n/)) {
    let line = raw.trim();
    if (!line) continue;
    try {
      line = decodeURIComponent(line);
    } catch {}
    const m =
      line.match(/^([A-Za-z0-9_-]{22})$/) ||
      line.match(/!1s([A-Za-z0-9_-]{22})(?![A-Za-z0-9_-])/) ||
      line.match(/[?&](?:pano|panoid|sv_pid)=([A-Za-z0-9_-]{22})(?![A-Za-z0-9_-])/);
    if (!m) unread++;
    else if (!ids.includes(m[1])) ids.push(m[1]);
  }
  return { ids: ids.slice(0, MAX_IDS), unread };
}
/* The panorama ids of the locations of a map-making.app map file (its text): { ids, without } with the
   number of locations that have no id of Google's own kind. Throws when the text is not such a file. */
function idsFromMapFile(text) {
  const data = JSON.parse(text);
  const locations = Array.isArray(data) ? data : data && data.customCoordinates;
  if (!Array.isArray(locations)) throw new Error("not a map file");
  const ids = [];
  let without = 0;
  for (const location of locations) {
    const id = location && location.panoId;
    if (typeof id !== "string" || !PANO_ID.test(id)) without++;
    else if (!ids.includes(id)) ids.push(id);
  }
  return { ids, without };
}
/* A position from what the visitor typed into "Go to": "34.07, -118.6" or a Google Maps link
   ("…/@34.07,-118.6,17z…", "…!3d34.07!4d-118.6…"). null when none is found. */
function positionFromText(text) {
  const t = String(text);
  const m =
    t.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/) ||
    t.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/) ||
    t.match(/^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (!m) return null;
  const lat = Number(m[1]),
    lng = Number(m[2]);
  return isLat(lat) && isLng(lng) ? { lat, lng } : null;
}
/* The kind of a panorama from the three records: whether a click opens it (the nearest panorama at its
   own position), whether a blue line is drawn there, and whether a tile's list has it. */
function kindOf({ clickable, line, listed }) {
  if (clickable) return line ? "ordinary" : "noline";
  if (line) return "line";
  return listed ? "listed" : "link";
}

/* ---------- Google ---------- */
/* The addresses asked. None is documented by Google; other tools (map generators, the streetlevel
   library) use the same. The first two are what Google's own map script asks for a panorama's details and
   for the nearest panorama; the third is what Google Maps reads for the panoramas of a tile; the fourth
   is the picture of the blue lines of a tile. */
const RPC = "https://maps.googleapis.com/$rpc/google.internal.maps.mapsjs.v1.MapsJsInternalService/";
const tileListUrl = (x, y) =>
  `https://www.google.com/maps/photometa/ac/v1?pb=!1m1!1smaps_sv.tactile!6m3!1i${x}!2i${y}!3i${TILE_ZOOM}!8b1`;
/* Google's own coverage only ("!1e2"), not visitors' photospheres. {z}, {x}, {y} are filled in by Leaflet
   for the lines on the map, and by blueLineUrl for the tiles that are read. */
const BLUE_LINES =
  "https://maps.googleapis.com/maps/vt?pb=!1m7!8m6!1m3!1i{z}!2i{x}!3i{y}!2i9!3x1!2m8!1e2!2ssvv!4m2!1scc!2s*211m3*211e2*212b1*213e2*212b1*214b1!4m2!1ssvl!2s*211b0*212b1!3m8!2sen!3sus!5e1105!12m4!1e68!2m2!1sset!2sRoadmap!4e0!5m4!1e0!8m2!1e1!1e1!6m6!1e12!2i2!11e0!39b0!44e0!50e0";
const blueLineUrl = (x, y) => BLUE_LINES.replace("{z}", TILE_ZOOM).replace("{x}", x).replace("{y}", y);

/* A request without an answer: the search counts the panorama as "could not be checked". */
class NoAnswer extends Error {}
let failuresInARow = 0;
/* Asks an address and returns the response. Tries a second time after a pause; throws NoAnswer when both
   fail, and stops the search after MAX_FAILURES_IN_A_ROW. `body` makes it a POST of that JSON. */
async function ask(url, body) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await wait(2000);
    counts.requests++;
    try {
      const response = await fetch(
        url,
        body === undefined
          ? {}
          : {
              method: "POST",
              headers: { "Content-Type": "application/json+protobuf" },
              body: JSON.stringify(body),
            },
      );
      if (response.ok) {
        failuresInARow = 0;
        return response;
      }
    } catch {}
  }
  failuresInARow++;
  if (failuresInARow >= MAX_FAILURES_IN_A_ROW)
    stopRun("Google is not answering. Wait a while, then try again with fewer requests at the same time.");
  throw new NoAnswer(url);
}
/* The JSON of a response; Google starts some answers with ")]}'" on a line of its own. */
async function jsonOf(response) {
  const text = await response.text();
  try {
    return JSON.parse(text.replace(/^\)\]\}'\s*/, ""));
  } catch {
    throw new NoAnswer("not JSON");
  }
}
/* The details of a panorama by its id, or null when Google has none (any more).
   @returns {Promise<Pano | null>} */
async function panoDetails(id) {
  const data = await jsonOf(
    await ask(RPC + "GetMetadata", [
      ["apiv3", null, null, null, "US", null, null, null, null, null, [[0]]],
      ["en", "US"],
      [[[2, id]]],
      [[1, 2, 3, 4, 8, 6]],
    ]),
  );
  return readPano(at(data, 1, 0));
}
/* The nearest official panorama within `radius` metres of a position, as a click on the map finds it, or
   null when there is none.
   @returns {Promise<Pano | null>} */
async function nearestPanorama(lat, lng, radius) {
  const data = await jsonOf(
    await ask(RPC + "SingleImageSearch", [
      ["apiv3"],
      [[null, null, lat, lng], radius],
      [null, ["en", "US"], null, null, null, null, null, null, [2], null, [[[2, true, 2]]]],
      [[1, 2, 3, 4, 8, 6]],
    ]),
  );
  const pano = readPano(at(data, 1));
  return pano && pano.official ? pano : null;
}
/* Each tile's list and blue lines are asked once and kept for the visit (as promises, so two panoramas in
   one tile share the request). A failed request is forgotten, so it is asked again next time. */
const tileLists = new Map(),
  blueLines = new Map();
function kept(cache, key, make) {
  if (!cache.has(key)) {
    const promise = make();
    promise.catch(() => cache.delete(key));
    cache.set(key, promise);
  }
  return cache.get(key);
}
/* Every id any tile's list has named so far. */
const listedIds = new Set();
/* The list of a tile: [{ id, lat, lng }]. */
const tileList = (x, y) =>
  kept(tileLists, x + "," + y, async () => {
    const list = readTileList(await jsonOf(await ask(tileListUrl(x, y))));
    for (const p of list) listedIds.add(p.id);
    return list;
  });
/* The blue lines of a tile: one number per pixel, row by row, 1 where a line is drawn. */
const blueLineTile = (x, y) =>
  kept(blueLines, x + "," + y, async () => {
    const picture = await createImageBitmap(await (await ask(blueLineUrl(x, y))).blob());
    const canvas = makeElement("canvas", { width: TILE_PIXELS, height: TILE_PIXELS });
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(picture, 0, 0, TILE_PIXELS, TILE_PIXELS);
    const pixels = context.getImageData(0, 0, TILE_PIXELS, TILE_PIXELS).data;
    const drawn = new Uint8Array(TILE_PIXELS * TILE_PIXELS);
    // A pixel is part of a line when it is not transparent (the fourth value of each pixel).
    for (let i = 0; i < drawn.length; i++) drawn[i] = pixels[i * 4 + 3] > 40 ? 1 : 0;
    return drawn;
  });
/* Whether a blue line passes within LINE_REACH metres of a position. */
async function blueLineAt(lat, lng) {
  const centre = worldPixel(lat, lng);
  const reach = Math.max(2, Math.ceil(LINE_REACH / metresPerPixel(lat)));
  const tiles = new Map();
  for (let dy = -reach; dy <= reach; dy++)
    for (let dx = -reach; dx <= reach; dx++) {
      const px = Math.floor(centre.x) + dx,
        py = Math.floor(centre.y) + dy;
      if (px < 0 || py < 0 || px >= WORLD_PIXELS || py >= WORLD_PIXELS) continue;
      const tx = Math.floor(px / TILE_PIXELS),
        ty = Math.floor(py / TILE_PIXELS);
      const key = tx + "," + ty;
      // The square around a position near a tile's edge reaches into the next tile.
      if (!tiles.has(key)) tiles.set(key, await blueLineTile(tx, ty));
      if (tiles.get(key)[(py - ty * TILE_PIXELS) * TILE_PIXELS + (px - tx * TILE_PIXELS)]) return true;
    }
  return false;
}

/* ---------- help and dialogs ---------- */
/* The help dialog, as in the other tools; copied from src/shared/dialogs.js and more-options.js, which
   this page cannot use whole (they also hold the welcome, the history and "More options").
   Opens a dialog (an element with class "dialog" around a "dialog-box"). While it is open, Escape and a
   click outside the box close it, and Tab keeps the keyboard inside the box. When it closes, the focus
   goes back to where it was. */
let openDialogEl = null,
  dialogBack = null;
function openDialog(id) {
  if (openDialogEl) closeDialog();
  dialogBack = document.activeElement;
  openDialogEl = $(id);
  openDialogEl.hidden = false;
  const box = openDialogEl.querySelector(".dialog-box");
  box.focus({ preventScroll: true });
  box.scrollTop = 0; // start reading at the top
}
function closeDialog() {
  if (!openDialogEl) return;
  openDialogEl.hidden = true;
  openDialogEl = null;
  if (dialogBack && dialogBack.focus && dialogBack !== document.body) dialogBack.focus();
}
document.addEventListener("click", e => {
  if (openDialogEl && e.target === openDialogEl) closeDialog(); // a click outside the box
});
document.addEventListener("keydown", e => {
  if (!openDialogEl) return;
  if (e.key === "Escape") closeDialog();
  if (e.key === "Tab") {
    // keep the keyboard inside the box: cycle through what can take the focus there
    const f = [...openDialogEl.querySelectorAll("button, input, select, textarea, a[href]")].filter(
      x => !x.disabled && !x.hidden && x.offsetParent !== null,
    );
    if (!f.length) return;
    const i = f.indexOf(document.activeElement);
    e.preventDefault();
    f[(i + (e.shiftKey ? f.length - 1 : 1) + f.length) % f.length].focus();
  }
});
$("helpX").onclick = closeDialog;
$("helpOk").onclick = closeDialog;
// A "?" button opens its text in the help dialog; so do the two links under the title.
for (const btn of document.querySelectorAll("button.help")) btn.onclick = () => openHelp(btn.dataset.help);
$("howBtn").onclick = () => openHelp("how");
$("limitsBtn").onclick = () => openHelp("limits");
/* Opens the help dialog with the text of <template id="help-…">: its first heading is the title. A
   button in it with data-help-link="…" opens another help text in its place. */
function openHelp(topic) {
  const t = document.getElementById("help-" + topic);
  if (!(t instanceof HTMLTemplateElement)) return;
  const body = t.content.cloneNode(true);
  const title = body.querySelector("h2");
  $("helpTitle").textContent = title ? title.textContent : "Help";
  if (title) title.remove();
  $("helpBody").replaceChildren(body);
  for (const link of $("helpBody").querySelectorAll("[data-help-link]"))
    link.onclick = () => openHelp(link.dataset.helpLink);
  // (from a link inside the help, the dialog stays open, at the top of the new text)
  if (openDialogEl === $("help")) $("helpBody").closest(".dialog-box").scrollTop = 0;
  else openDialog("help");
}

/* ---------- settings ---------- */
const setting = name => cleanSetting(name, $(name).value);
for (const name of Object.keys(SETTINGS)) {
  $(name).value = cleanSetting(name, store.get(name, SETTINGS[name].default));
  $(name).addEventListener("change", () => {
    $(name).value = setting(name);
    store.set(name, setting(name));
    updateAreaHint();
  });
}

/* ---------- map ---------- */
let map = null;
/* One layer of dots per kind, so a kind can be hidden; `scanned` outlines the areas scanned. */
const layers = {};
let scanned = null;
function initMap() {
  if (FRAMED || map) return;
  // Canvas drawing keeps thousands of dots fast.
  map = L.map("map", { worldCopyJump: true, preferCanvas: true });
  const view = store.get("view", null);
  if (view && isLat(view.lat) && isLng(view.lng) && Number.isFinite(view.zoom))
    map.setView([view.lat, view.lng], Math.min(19, Math.max(1, view.zoom)));
  else map.setView([25, 10], 2);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  L.tileLayer(BLUE_LINES, { maxZoom: 19, opacity: 0.6, attribution: "Blue lines © Google" }).addTo(map);
  scanned = L.layerGroup().addTo(map);
  for (const kind of Object.keys(KINDS)) layers[kind] = L.layerGroup().addTo(map);
  map.on("moveend", () => {
    const c = map.getCenter();
    store.set("view", { lat: c.lat, lng: c.lng, zoom: map.getZoom() });
    updateAreaHint();
  });
  updateAreaHint();
}
window.addEventListener("load", initMap);
/* The area the map shows, as { south, west, north, east }. */
function shownArea() {
  const b = map.getBounds();
  return {
    south: Math.max(-85, b.getSouth()),
    west: Math.max(-180, b.getWest()),
    north: Math.min(85, b.getNorth()),
    east: Math.min(180, b.getEast()),
  };
}
/* Street View at a panorama, by its id: this opens hidden panoramas too. */
const streetViewLink = f =>
  `https://www.google.com/maps/@?api=1&map_action=pano&pano=${encodeURIComponent(f.id)}&heading=${Math.round(f.heading || 0)}`;
/* The Google Arts & Culture page of a panorama, by the page's id (the site's own links leave out the name
   that search engines see before it). */
const artsLink = page => `https://artsandculture.google.com/streetview/${encodeURIComponent(page)}`;
/* Google Maps at a position, zoomed in, for a blue line without a panorama. */
const mapsLink = f => `https://www.google.com/maps/@${f.lat.toFixed(6)},${f.lng.toFixed(6)},19z`;
/* Draws a finding as a dot in its kind's colour, with a popup of what is known and a link. Built from
   elements, never from HTML text: the place name comes from Google. */
function drawFinding(f) {
  if (!map || !isLat(f.lat) || !isLng(f.lng)) return;
  const kind = KINDS[f.kind];
  const facts = [
    f.artsTitle ? "Arts & Culture: " + f.artsTitle : "",
    f.place,
    f.date ? "Photo from " + f.date : "",
    f.source ? "Source: " + f.source : "",
    f.id || "",
  ].filter(Boolean);
  const popup = makeElement(
    "div",
    { className: "pop" },
    makeElement("b", {}, kind.name),
    ...facts.map(text => makeElement("div", { className: "facts" }, text)),
    makeElement(
      "a",
      { className: "sv", href: f.id ? streetViewLink(f) : mapsLink(f), target: "_blank", rel: "noopener" },
      f.id ? "Open in Street View" : "Open Google Maps here",
    ),
    ...(f.artsPage
      ? [
          makeElement(
            "a",
            { className: "arts", href: artsLink(f.artsPage), target: "_blank", rel: "noopener" },
            "Its Arts & Culture page",
          ),
        ]
      : []),
  );
  L.circleMarker([f.lat, f.lng], {
    radius: 6,
    weight: 1.5,
    color: "#14213d",
    fillColor: kind.color,
    fillOpacity: 1,
  })
    .bindPopup(popup, { minWidth: 200 })
    .addTo(layers[f.kind]);
}

/* ---------- Google Arts & Culture ---------- */
/* The list the build put in, checked like any outside data: each place is [page id, panorama id, title,
   date added ("" for the first import)]. */
const ARTS_PLACES = (Array.isArray(ARTS && ARTS.places) ? ARTS.places : []).filter(
  place =>
    Array.isArray(place) &&
    /^[A-Za-z0-9_-]{6,40}$/.test(place[0]) &&
    PANO_ID.test(place[1]) &&
    typeof place[2] === "string" &&
    (place[3] === "" || /^\d{4}-\d{2}-\d{2}$/.test(place[3])),
);
/* The first place of each panorama (some panoramas have a page in several collections). */
const artsByPano = new Map();
for (const place of ARTS_PLACES) if (!artsByPano.has(place[1])) artsByPano.set(place[1], place);
/* The panorama ids of the places first seen in or after a month ("2026-12"), or of all for "". */
const artsIds = since =>
  [...artsByPano.values()].filter(place => !since || place[3].slice(0, 7) >= since).map(place => place[1]);
/* The months in which places were first seen, newest first. */
const artsMonths = () =>
  [...new Set(ARTS_PLACES.map(place => place[3].slice(0, 7)).filter(Boolean))].sort().reverse();
const monthName = month =>
  new Date(month + "-01T00:00:00Z").toLocaleDateString("en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

/* ---------- results ---------- */
/** What was found so far, by kind. @type {Record<string, Finding[]>} */
const found = Object.fromEntries(Object.keys(KINDS).map(kind => [kind, []]));
/* The kinds the visitor has unticked: left off the map and out of the map file. */
const hiddenKinds = new Set();
const counts = { requests: 0, checked: 0, ordinary: 0, unofficial: 0, failed: 0, tilesDone: 0, tiles: 0 };
/* The list of kinds with their numbers, each with a tick box. */
function renderKinds() {
  $("kinds").replaceChildren(
    ...Object.entries(KINDS).map(([key, kind]) => {
      const box = makeElement("input", { type: "checkbox", checked: !hiddenKinds.has(key) });
      box.addEventListener("change", () => {
        if (box.checked) hiddenKinds.delete(key);
        else hiddenKinds.add(key);
        if (map) (box.checked ? map.addLayer : map.removeLayer).call(map, layers[key]);
        paint();
      });
      const dot = makeElement("span", { className: "dot" });
      dot.style.background = kind.color;
      return makeElement(
        "li",
        {},
        makeElement(
          "label",
          {},
          box,
          dot,
          makeElement("span", { className: "what" }, kind.name, makeElement("small", {}, kind.about)),
        ),
        makeElement("span", { className: "kind-count", id: "count-" + key }, "0"),
      );
    }),
  );
}
renderKinds();
/* Adds a finding to the results and the map; one from the Arts & Culture list gets its page there. */
function addFinding(f) {
  const arts = f.id && artsByPano.get(f.id);
  if (arts) Object.assign(f, { artsPage: arts[0], artsTitle: arts[2] });
  found[f.kind].push(f);
  drawFinding(f);
}
/* The panoramas that go into the map file: every kind that is a panorama and is ticked. */
const exported = () =>
  Object.keys(KINDS)
    .filter(kind => KINDS[kind].pano && !hiddenKinds.has(kind))
    .flatMap(kind => found[kind]);
/* The tags of a panorama in the map file: its kind, the year of the photo and Google's source word. */
const tagsFor = f =>
  [
    KINDS[f.kind].name,
    f.date ? f.date.slice(0, 4) : "",
    f.source ? "Source: " + f.source : "",
    f.artsPage ? "Arts & Culture" : "",
  ].filter(Boolean);
/* The country of a position, from the built-in borders, when Google gave none. */
function countryAt(lat, lng) {
  try {
    return window.countryCoder?.iso1A2Code([lng, lat], { level: "territory" }) || null;
  } catch {
    return null;
  }
}
/* The panoramas in map-making.app's format: { name, customCoordinates: [{ lat, lng, heading, pitch, zoom,
   panoId, countryCode, extra: { tags } }] }. */
function exportJson(list = exported()) {
  return JSON.stringify({
    name: "Hidden coverage",
    customCoordinates: list.map(f => ({
      lat: +f.lat.toFixed(7),
      lng: +f.lng.toFixed(7),
      heading: +(f.heading || 0).toFixed(1),
      pitch: 0,
      zoom: 0,
      panoId: f.id,
      countryCode: f.country || countryAt(f.lat, f.lng),
      extra: { tags: tagsFor(f) },
    })),
  });
}
$("download").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([exportJson()], { type: "application/json" }));
  a.download = "hidden-coverage.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(exportJson());
    $("copy").textContent = "Copied";
  } catch {
    $("copy").textContent = "Copy failed";
  }
  setTimeout(() => ($("copy").textContent = "Copy"), 1500);
};
$("clear").onclick = () => {
  if (run) return;
  for (const kind of Object.keys(KINDS)) {
    found[kind].length = 0;
    if (map) layers[kind].clearLayers();
  }
  if (scanned) scanned.clearLayers();
  Object.assign(counts, {
    requests: 0,
    checked: 0,
    ordinary: 0,
    unofficial: 0,
    failed: 0,
    tilesDone: 0,
    tiles: 0,
  });
  $("now").textContent = "Ready.";
  paint();
};
/* Brings the numbers, the progress and the buttons up to date. */
function paint() {
  for (const kind of Object.keys(KINDS)) $("count-" + kind).textContent = fmt(found[kind].length);
  const inFile = exported().length;
  $("count").textContent = fmt(inFile);
  $("download").disabled = $("copy").disabled = inFile === 0;
  const any = Object.values(found).some(list => list.length) || counts.checked > 0;
  $("clear").disabled = !!run || !any;
  $("ordinary").textContent = counts.checked
    ? `${fmt(counts.checked)} panoramas checked, ${fmt(counts.ordinary)} of them ordinary.`
    : "";
  $("tally").textContent = [
    counts.tiles ? `${fmt(counts.tilesDone)} of ${fmt(counts.tiles)} map tiles` : "",
    counts.checked ? `${fmt(counts.checked)} panoramas checked` : "",
    counts.unofficial ? `${fmt(counts.unofficial)} not Google's own` : "",
    counts.failed ? `${fmt(counts.failed)} could not be checked` : "",
    counts.requests ? `${fmt(counts.requests)} requests` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  if (run) {
    const waiting = jobs.length + active;
    $("fill").style.width = Math.round((100 * run.done) / Math.max(1, run.done + waiting)) + "%";
  }
  $("scan").disabled = !!run || !scanAllowed();
  $("check").disabled = !!run;
  $("stop").hidden = !run;
}

/* ---------- run ---------- */
/* The search going on: { mode: "scan" | "links", spacing, area?, budget, offered, done, stopped } or null.
   Its work is a line of jobs (functions that return a promise); as many run at once as "Requests to
   Google at the same time" says. Jobs add more jobs (a panorama's neighbours), so the line is drained
   until it is empty and nothing is running. */
let run = null;
const jobs = [];
let active = 0,
  whenIdle = null;
/* Positions offered so far (seenIds) and the cells that have a known panorama (knownCells). */
const seenIds = new Set(),
  knownCells = new Set();
function addJob(job) {
  jobs.push(job);
  startJobs();
}
function startJobs() {
  while (run && !run.stopped && active < setting("parallel") && jobs.length) {
    const job = jobs.shift();
    active++;
    job()
      .catch(error => {
        // A request without an answer: counted, never read as "nothing there". Anything else is a
        // mistake in the code and should be seen.
        if (error instanceof NoAnswer) counts.failed++;
        else throw error;
      })
      .finally(() => {
        active--;
        if (run) run.done++;
        paint();
        startJobs();
      });
  }
  if (!active && (!jobs.length || !run || run.stopped) && whenIdle) {
    const done = whenIdle;
    whenIdle = null;
    done();
  }
}
/* Resolves when every job has finished (or the search was stopped and the running ones have ended). */
const allJobsDone = () =>
  new Promise(done => {
    whenIdle = done;
    startJobs();
  });
/* Stops the search; with a text, shows it as an error. The jobs still running finish first. */
function stopRun(errorText) {
  if (!run) return;
  run.stopped = true;
  jobs.length = 0;
  if (errorText) showError(errorText);
}
$("stop").onclick = () => stopRun();
function showError(text) {
  $("error").textContent = text;
  $("error").hidden = !text;
}
/* Offers a panorama for checking. Only the first of each cell is checked; the others are remembered as
   known, so the last pass does not ask about their blue line again. */
function offer(pano) {
  if (seenIds.has(pano.id)) return;
  if (run.mode === "scan" ? !inArea(pano, run.area) : run.offered >= run.budget) return;
  seenIds.add(pano.id);
  const cell = cellKey(pano.lat, pano.lng, run.spacing);
  if (knownCells.has(cell)) return;
  knownCells.add(cell);
  run.offered++;
  addJob(() => checkPano(pano.id, false));
}
/* Checks one panorama against the three records and files it under its kind. `given` is true for an id
   the visitor gave: only then is "no longer exists" worth reporting. */
async function checkPano(id, given) {
  const pano = await panoDetails(id);
  if (!pano) {
    if (given) addFinding({ kind: "gone", id });
    return;
  }
  // A visitor's photosphere, not Google's own: only counted.
  if (!pano.official) return void counts.unofficial++;
  for (const other of pano.otherDates) seenIds.add(other);
  knownCells.add(cellKey(pano.lat, pano.lng, run.spacing));
  let kind = "ordinary";
  // An older photo of a place with a newer one is reached through "See more dates": not hidden.
  if (!pano.newerExists) {
    const tile = tileAt(pano.lat, pano.lng);
    const [nearest, line] = await Promise.all([
      nearestPanorama(pano.lat, pano.lng, FIND_RADIUS),
      blueLineAt(pano.lat, pano.lng),
      tileList(tile.x, tile.y),
    ]);
    kind = kindOf({ clickable: !!nearest, line, listed: listedIds.has(pano.id) });
  }
  counts.checked++;
  if (kind === "ordinary") counts.ordinary++;
  else addFinding({ ...pano, kind });
  // From links, the search only goes on from hidden panoramas, so it stays within their group; a scan
  // goes on from every panorama, as ordinary ones name the hidden ones next to them.
  if (run && (run.mode === "scan" || kind !== "ordinary")) pano.neighbours.forEach(offer);
}
/* Starts a search of the given mode; false when one is already going on. */
function beginRun(mode, extra) {
  if (run) return false;
  showError("");
  failuresInARow = 0;
  seenIds.clear();
  knownCells.clear();
  run = { mode, spacing: setting("spacing"), offered: 0, done: 0, stopped: false, ...extra };
  $("fill").style.width = "0%";
  return true;
}
/* Google's list of a tile leaves out some panoramas of a stretch it lists others of (seen in November
   2026: 13 of 20 along one road). So a "link" panorama close to a "listed" one is filed as listed too,
   and so on along the stretch; what stays "link" is a group no list has any part of. */
function joinListedGroups(spacing) {
  const reach = Math.max(100, 3 * spacing);
  let moved = true;
  while (moved) {
    moved = false;
    for (const f of [...found.link]) {
      if (!found.listed.some(l => distance(f, l) <= reach)) continue;
      found.link.splice(found.link.indexOf(f), 1);
      found.listed.push({ ...f, kind: "listed" });
      moved = true;
    }
  }
  if (!map) return;
  for (const kind of ["listed", "link"]) {
    layers[kind].clearLayers();
    found[kind].forEach(drawFinding);
  }
}
function endRun() {
  joinListedGroups(run.spacing);
  const stopped = run.stopped;
  run = null;
  $("fill").style.width = stopped ? $("fill").style.width : "100%";
  $("now").textContent = (stopped ? "Stopped. " : "") + foundText();
  paint();
}
const foundText = () => {
  const hidden = found.listed.length + found.link.length + found.line.length;
  return `${fmt(hidden)} hidden ${hidden === 1 ? "panorama" : "panoramas"} found so far.`;
};

/* ---------- step 1: scanning an area ---------- */
const scanAllowed = () => !!map && tileCount(shownArea()) <= setting("maxTiles");
/* Says how large the area shown is, and why it cannot be scanned when it is too large. */
function updateAreaHint() {
  if (!map) return;
  const n = tileCount(shownArea()),
    most = setting("maxTiles");
  $("areaHint").textContent =
    n <= most
      ? `The area shown is ${fmt(n)} map ${n === 1 ? "tile" : "tiles"}.`
      : n > 100 * most
        ? `Zoom in to scan: the area shown is far larger than the ${fmt(most)} map tiles allowed (see Settings).`
        : `Zoom in to scan: the area shown is ${fmt(n)} map tiles, more than the ${fmt(most)} allowed (see Settings).`;
  $("scan").title = n <= most ? "" : "Zoom in first: the area shown is too large";
  paint();
}
$("goToButton").onclick = goTo;
$("goTo").addEventListener("keydown", e => e.key === "Enter" && goTo());
function goTo() {
  const p = positionFromText($("goTo").value);
  if (!p) return showError("No position found. Enter a latitude and longitude, or a Google Maps link.");
  showError("");
  map.setView([p.lat, p.lng], 16);
}
/* The spots of a tile's blue lines to ask about in the last pass: one per cell of `spacing` metres that
   has a line, lies in the area and has no known panorama in or around it. */
function lineSpots(tile, drawn, area, spacing) {
  const spots = [];
  const middle = positionOfPixel((tile.x + 0.5) * TILE_PIXELS, (tile.y + 0.5) * TILE_PIXELS);
  const step = Math.max(4, Math.round(spacing / metresPerPixel(middle.lat)));
  for (let top = 0; top < TILE_PIXELS; top += step)
    for (let left = 0; left < TILE_PIXELS; left += step) {
      // the first pixel with a line in this block of the tile, if any
      let first = null;
      for (let y = top; y < Math.min(TILE_PIXELS, top + step) && !first; y++)
        for (let x = left; x < Math.min(TILE_PIXELS, left + step) && !first; x++)
          if (drawn[y * TILE_PIXELS + x]) first = { x, y };
      if (!first) continue;
      const spot = positionOfPixel(
        tile.x * TILE_PIXELS + first.x + 0.5,
        tile.y * TILE_PIXELS + first.y + 0.5,
      );
      if (!inArea(spot, area)) continue;
      if (cellsAround(spot.lat, spot.lng, spacing).some(cell => knownCells.has(cell))) continue;
      knownCells.add(cellKey(spot.lat, spot.lng, spacing));
      spots.push(spot);
    }
  return spots;
}
$("scan").onclick = scan;
async function scan() {
  const area = shownArea();
  if (!scanAllowed() || !beginRun("scan", { area })) return;
  const tiles = tilesIn(area);
  counts.tiles += tiles.length;
  L.rectangle(
    [
      [area.south, area.west],
      [area.north, area.east],
    ],
    { color: "#14213d", weight: 1.5, fill: false, dashArray: "6 6", interactive: false },
  ).addTo(scanned);
  paint();

  // 1. Every tile's list and blue lines.
  $("now").textContent = "Reading the map tiles…";
  const lists = [];
  for (const tile of tiles)
    addJob(async () => {
      try {
        const [list] = await Promise.all([tileList(tile.x, tile.y), blueLineTile(tile.x, tile.y)]);
        lists.push(list);
      } finally {
        counts.tilesDone++;
      }
    });
  await allJobsDone();

  // 2. One panorama per cell, and the panoramas next to each.
  if (!run.stopped) {
    $("now").textContent = "Checking panoramas…";
    for (const list of lists) list.forEach(offer);
    await allJobsDone();
  }

  // 3. Blue lines with no known panorama near them.
  if (!run.stopped) {
    $("now").textContent = "Checking blue lines without a known panorama…";
    for (const tile of tiles)
      addJob(async () => {
        const drawn = await blueLineTile(tile.x, tile.y);
        for (const spot of lineSpots(tile, drawn, area, run.spacing))
          addJob(async () => {
            const nearest = await nearestPanorama(spot.lat, spot.lng, run.spacing);
            if (nearest) knownCells.add(cellKey(nearest.lat, nearest.lng, run.spacing));
            else addFinding({ kind: "ghost", lat: spot.lat, lng: spot.lng });
          });
      });
    await allJobsDone();
  }
  endRun();
}

/* ---------- step 2: checking links ---------- */
$("around").checked = store.get("around", true) !== false;
$("around").addEventListener("change", () => store.set("around", $("around").checked));
/* Google Arts & Culture: "All", then one choice per month in which places were first seen. */
$("artsSince").replaceChildren(
  makeElement("option", { value: "" }, `All (${fmt(artsIds("").length)})`),
  ...artsMonths().map(month =>
    makeElement(
      "option",
      { value: month },
      `Added since ${monthName(month)} (${fmt(artsIds(month).length)})`,
    ),
  ),
);
$("artsInfo").textContent = ARTS_PLACES.length
  ? `The list is from ${ARTS && typeof ARTS.updated === "string" ? ARTS.updated : "an unknown date"}.`
  : "The list is empty.";
$("artsAdd").disabled = !ARTS_PLACES.length;
$("artsAdd").onclick = () => {
  const ids = artsIds($("artsSince").value);
  const field = $("links");
  const have = new Set(field.value.split(/\s+/));
  const fresh = ids.filter(id => !have.has(id));
  if (fresh.length) field.value = (field.value.trim() ? field.value.trim() + "\n" : "") + fresh.join("\n");
  $("artsInfo").textContent =
    `${fmt(fresh.length)} ${fresh.length === 1 ? "panorama" : "panoramas"} added to the field.`;
};
/* A map file: the panorama ids of its locations are added to the field, one per line, so the visitor sees
   what will be checked. The file is read in the browser and never uploaded. */
$("mapFile").addEventListener("change", async () => {
  const file = $("mapFile").files[0];
  $("mapFile").value = "";
  if (!file) return;
  showError("");
  try {
    if (file.size > MAX_FILE_BYTES) throw new Error("too large");
    const { ids, without } = idsFromMapFile(await file.text());
    const field = $("links");
    field.value = (field.value.trim() ? field.value.trim() + "\n" : "") + ids.join("\n");
    $("mapFileInfo").textContent =
      `${fmt(ids.length)} ${ids.length === 1 ? "panorama" : "panoramas"} added` +
      (without ? `; ${fmt(without)} locations have no panorama id of Google's own kind.` : ".");
  } catch {
    $("mapFileInfo").textContent = "";
    showError("This file could not be read. Choose a map file exported from map-making.app (JSON).");
  }
});
$("check").onclick = checkLinks;
async function checkLinks() {
  const { ids, unread } = idsFromText($("links").value);
  if (!ids.length)
    return showError(
      "No panorama id found. Paste Google Maps links of a Street View, or ids, one per line. Short links (maps.app.goo.gl) cannot be read here.",
    );
  const budget = $("around").checked ? ids.length * setting("islandLimit") : 0;
  if (!beginRun("links", { budget })) return;
  if (unread)
    showError(
      `${fmt(unread)} ${unread === 1 ? "line has" : "lines have"} no panorama id and ${unread === 1 ? "was" : "were"} left out.`,
    );
  $("now").textContent = "Checking panoramas…";
  const before = new Set(Object.values(found).flat());
  for (const id of ids) {
    seenIds.add(id);
    addJob(() => checkPano(id, true));
  }
  paint();
  await allJobsDone();
  // Show what these links led to.
  const places = Object.values(found)
    .flat()
    .filter(f => !before.has(f) && isLat(f.lat) && isLng(f.lng))
    .map(f => [f.lat, f.lng]);
  if (map && places.length) map.fitBounds(places, { padding: [40, 40], maxZoom: 17 });
  endRun();
}

paint();
