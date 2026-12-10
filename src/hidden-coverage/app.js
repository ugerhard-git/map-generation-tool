// Hidden coverage: the page's app code. Asked for by the owner in November 2026 as a prototype; linked
// from the other tools since December 2026.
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
//   Scan an area (step 1): the visitor places a scan area on the map and can move and resize it ("the
//   scan area"). Every map tile in it is read (its list and its blue lines); one
//   panorama per cell of `spacing` metres is checked, and so are the panoramas Google names as lying next
//   to each (that is how "line" panoramas are found: no list has them, but their neighbours name them).
//   Last, blue lines with no known panorama near them are asked for their nearest panorama ("ghost").
//
//   Check links ("Expert", a section at the bottom of the panel that is closed until asked for): each panorama id found in the pasted text (or added from a map-making.app map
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
// their panoramas (made monthly by tools/arts-and-culture.js). "Expert" can add them to the field, all or
// only those first seen since a month; a finding from that list shows the page's title and a link to it.
//
// Saved in the browser (localStorage, "hidden." + name): `spacing`, `maxTiles`, `parallel`,
// `welcomed` (the first visit's help was shown), `ignoreGen1`, `islandLimit`, `kinds` (which kinds are ticked), `area` (the scan area), `pace` (the milliseconds a request took in the last searches, for the estimate), `around` (whether the panoramas next to a link are checked too) and `view` (where the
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
 * @property {boolean} gen1       taken with Google's first camera (2007–2008)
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
 * @property {object} [own]       the location of the visitor's map file it comes from (see
 *                                locationsFromMapFile): its position, view and tags go into the map file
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
/* Gen 1, Google's first camera (2007–2008), is told by the height of the photo Google gives: 1664
   (3328 × 1664), where later cameras have 6656 or 8192. Anything up to twice that counts as Gen 1, as
   in the Map Generation Tool (src/app.js, GEN1_MAX_HEIGHT; checked there on real panoramas, and here
   again in December 2026 on San Francisco's photos of 2007 and 2008). */
const GEN1_MAX_HEIGHT = 3328;
const PANO_ID = /^[A-Za-z0-9_-]{22}$/;
/* Any panorama id, also a visitor's photosphere: letters, digits, "-" and "_", of a sane length. */
const ANY_PANO_ID = /^[A-Za-z0-9_-]{1,200}$/;
/* The most panoramas checked from one text of links or one map file. */
const MAX_IDS = 20000;
/* The most panoramas one search checks around the given ones, whatever the settings multiply to (20,000
   ids times a limit of 5,000 would be a hundred million): a search no one meant must end by itself. */
const MOST_AROUND = 200000;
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
  // As typed into a field: thousands separators and spaces are left out ("5,000", "5 000", "5.000").
  if (typeof value === "string") value = value.replace(/[\s,.'’]/g, "");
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
  if (typeof id !== "string" || !ANY_PANO_ID.test(id) || !isLat(lat) || !isLng(lng)) return null;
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
  const height = at(msg, 2, 2, 0);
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
    gen1: typeof height === "number" && height > 0 && height <= GEN1_MAX_HEIGHT,
    neighbours,
    otherDates,
    newerExists,
  };
}
/* The panorama ids in a text of Google Maps links and ids, one per line: { ids, unread } with the number
   of lines nothing was found in. Reads "…!1s<id>!2e0…" (links copied from Google Maps), "pano=", "panoid="
   and "sv_pid=" (Google Arts & Culture), and a line that is just an id. */
function idsFromText(text) {
  // A Set, and no more than MAX_IDS: a pasted text of a million lines must not freeze the page.
  const ids = new Set();
  let unread = 0;
  for (const raw of String(text).split(/\r?\n/)) {
    if (ids.size >= MAX_IDS) break;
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
    else ids.add(m[1]);
  }
  return { ids: [...ids], unread };
}
/* The locations of a map-making.app map file (its text), each checked and reduced to what the page uses:
   { lat, lng, heading, pitch, zoom, panoId, tags }; `panoId` is "" when the file gives none. Returns
   { locations, over }: at most MAX_IDS locations, and how many were left out beyond that. Locations
   without a valid position are dropped. Throws when the text is not such a file. */
function locationsFromMapFile(text) {
  const data = JSON.parse(text);
  const list = Array.isArray(data) ? data : data && data.customCoordinates;
  if (!Array.isArray(list)) throw new Error("not a map file");
  const number = v => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const locations = [];
  let over = 0;
  for (const item of list) {
    if (!item || typeof item !== "object" || !isLat(item.lat) || !isLng(item.lng)) continue;
    if (locations.length >= MAX_IDS) {
      over++;
      continue;
    }
    const tags = Array.isArray(item.extra && item.extra.tags) ? item.extra.tags : [];
    locations.push({
      lat: item.lat,
      lng: item.lng,
      heading: number(item.heading),
      pitch: number(item.pitch),
      zoom: number(item.zoom),
      panoId: typeof item.panoId === "string" && ANY_PANO_ID.test(item.panoId) ? item.panoId : "",
      // the location's own tags, as text of a sane length
      tags: tags
        .filter(tag => typeof tag === "string" && tag.trim())
        .slice(0, 50)
        .map(tag => tag.slice(0, 100)),
    });
  }
  return { locations, over };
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

/* Every request to Google goes without cookies and without saying which page it comes from. (The
   browser still names this site in the "Origin" of a request, which cannot be switched off.) */
const REQUEST = { credentials: "omit", referrerPolicy: "no-referrer" };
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
      const response = await fetch(url, {
        ...REQUEST,
        ...(body === undefined
          ? {}
          : {
              method: "POST",
              headers: { "Content-Type": "application/json+protobuf" },
              body: JSON.stringify(body),
            }),
      });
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
// On the first visit in this browser, "How it works" opens by itself, as the other tools' welcome does
// (saved as "welcomed"). Not inside another site's frame, where the app is hidden.
if (!store.get("welcomed", false) && !FRAMED) {
  openHelp("how");
  store.set("welcomed", true);
}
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
  // Shown with thousands separators, as in the other tools ("5,000").
  $(name).value = fmt(cleanSetting(name, store.get(name, SETTINGS[name].default)));
  $(name).addEventListener("change", () => {
    $(name).value = fmt(setting(name));
    store.set(name, setting(name));
    updateAreaHint();
  });
}

/* "Ignore Gen 1 coverage" (a tick box under Settings, saved as "ignoreGen1"; unticked at first): panoramas
   of Google's first camera are then counted but never reported, whatever their kind. Read when a search
   starts (beginRun), so a change applies to the next search. */
$("ignoreGen1").checked = store.get("ignoreGen1", false) === true;
$("ignoreGen1").addEventListener("change", () => store.set("ignoreGen1", $("ignoreGen1").checked));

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
  // Google's pictures of the blue lines are asked for without cookies and without naming this page.
  L.tileLayer(BLUE_LINES, {
    maxZoom: 19,
    opacity: 0.6,
    attribution: "Blue lines © Google",
    crossOrigin: "anonymous",
    referrerPolicy: "no-referrer",
  }).addTo(map);
  scanned = L.layerGroup().addTo(map);
  for (const kind of Object.keys(KINDS)) {
    layers[kind] = L.layerGroup();
    if (!hiddenKinds.has(kind)) layers[kind].addTo(map); // an unticked kind is kept off the map
  }
  map.on("moveend", () => {
    const c = map.getCenter();
    store.set("view", { lat: c.lat, lng: c.lng, zoom: map.getZoom() });
  });
  initScanArea();
}
window.addEventListener("load", initMap);
/* ---------- the scan area ---------- */
/* The area a scan covers is a rectangle on the map that the visitor places, moves and resizes:
   - "Put the scan area here" places the largest area the settings allow (a square of whole map tiles,
     as many as "Largest area to scan" says) around the middle of the map;
   - the handles at its corners resize it, the handle in its middle (or, with a mouse, the area itself)
     moves it.
   It may be made larger than the settings allow: the line under the buttons then says how large it is
   and what a scan would take, and a button offers to raise the limit to that size and scan (see
   updateAreaHint and raiseAndScan). `scanArea` is { south, west, north, east } or null before one is
   placed; it is saved as "area". */
let scanArea = null;
/* Its drawing: the rectangle, four corner handles and the move handle, or null while there is none. */
let areaDrawing = null;
/* No scan area can have more tiles than "Largest area to scan" can be set to. */
const MOST_TILES_EVER = SETTINGS.maxTiles.max;
/* A saved or computed area, checked: numbers in range, south below north, west left of east; else null. */
function cleanArea(a) {
  if (!a || ![a.south, a.north].every(isLat) || ![a.west, a.east].every(isLng)) return null;
  const area = {
    south: Math.max(-85, Math.min(a.south, a.north)),
    north: Math.min(85, Math.max(a.south, a.north)),
    west: Math.min(a.west, a.east),
    east: Math.max(a.west, a.east),
  };
  return area.north > area.south && area.east > area.west ? area : null;
}
/* The largest area the settings allow around a position: a square of whole tiles, as many on a side as
   fit into "Largest area to scan" (150 tiles -> 12 by 12). */
function largestArea(centre, most) {
  const side = Math.max(1, Math.floor(Math.sqrt(most)));
  const last = 2 ** TILE_ZOOM - side;
  const middle = tileAt(centre.lat, centre.lng);
  const x = Math.min(last, Math.max(0, middle.x - Math.floor((side - 1) / 2))),
    y = Math.min(last, Math.max(0, middle.y - Math.floor((side - 1) / 2)));
  // a hair inside the outer tiles' edges, so that the tiles next to them are not touched
  const northWest = positionOfPixel(x * TILE_PIXELS + 0.01, y * TILE_PIXELS + 0.01),
    southEast = positionOfPixel((x + side) * TILE_PIXELS - 0.01, (y + side) * TILE_PIXELS - 0.01);
  return { south: southEast.lat, west: northWest.lng, north: northWest.lat, east: southEast.lng };
}
/* An area moved by a number of degrees, kept on the map. */
function movedArea(area, dLat, dLng) {
  dLat = Math.min(85 - area.north, Math.max(-85 - area.south, dLat));
  dLng = Math.min(180 - area.east, Math.max(-180 - area.west, dLng));
  return {
    south: area.south + dLat,
    north: area.north + dLat,
    west: area.west + dLng,
    east: area.east + dLng,
  };
}
const areaCorners = area => [
  [area.north, area.west],
  [area.north, area.east],
  [area.south, area.east],
  [area.south, area.west],
];
/* Sets the scan area (null takes it away), draws it and brings the numbers up to date. While a handle
   is dragged (`dragging`), only the drawing and the size follow; saving and the estimate wait for the end. */
function setScanArea(area, dragging = false) {
  scanArea = cleanArea(area);
  drawScanArea();
  if (!dragging) store.set("area", scanArea);
  updateAreaHint(dragging);
}
/* A handle: a small square (or the round move handle) that can be dragged, also by touch. */
function areaHandle(className, title) {
  return L.marker([0, 0], {
    draggable: true,
    keyboard: false,
    title,
    icon: L.divIcon({ className, iconSize: className === "area-move" ? [28, 28] : [18, 18] }),
    zIndexOffset: 1000,
  });
}
function drawScanArea() {
  if (!map) return;
  if (!scanArea) {
    if (areaDrawing) areaDrawing.group.remove();
    areaDrawing = null;
    return;
  }
  if (!areaDrawing) {
    const rectangle = L.rectangle(areaCorners(scanArea), {
      weight: 2.5,
      fillOpacity: 0.07,
      bubblingMouseEvents: false,
    });
    const corners = [0, 1, 2, 3].map(i => {
      const handle = areaHandle("area-handle", "Drag to resize the scan area");
      // the corner opposite the one dragged stays where it is
      handle.on("drag", () => {
        const fixed = areaDrawing.corners[(i + 2) % 4].getLatLng(),
          at = handle.getLatLng();
        setScanArea({ south: fixed.lat, north: at.lat, west: fixed.lng, east: at.lng }, true);
      });
      handle.on("dragend", () => setScanArea(scanArea));
      return handle;
    });
    const move = areaHandle("area-move", "Drag to move the scan area");
    let from = null;
    move.on("dragstart", () => (from = { area: scanArea, at: move.getLatLng() }));
    move.on("drag", () => {
      const at = move.getLatLng();
      setScanArea(movedArea(from.area, at.lat - from.at.lat, at.lng - from.at.lng), true);
    });
    move.on("dragend", () => setScanArea(scanArea));
    // With a mouse, the area itself can be dragged too. The moves are taken from the page itself, not
    // from the map: the map hands on mouse moves over its drawings only every 32 ms and drops the last
    // ones, so the area would stop short of the mouse; and letting go outside the map must end the drag.
    rectangle.on("mousedown", e => {
      const start = { area: scanArea, at: e.latlng };
      map.dragging.disable();
      const follow = event => {
        const at = map.mouseEventToLatLng(event);
        setScanArea(movedArea(start.area, at.lat - start.at.lat, at.lng - start.at.lng), true);
      };
      const end = event => {
        document.removeEventListener("mousemove", follow);
        document.removeEventListener("mouseup", end);
        follow(event);
        map.dragging.enable();
        setScanArea(scanArea);
      };
      document.addEventListener("mousemove", follow);
      document.addEventListener("mouseup", end);
    });
    areaDrawing = { rectangle, corners, move, group: L.layerGroup([rectangle, ...corners, move]).addTo(map) };
  }
  const { rectangle, corners, move } = areaDrawing;
  rectangle.setBounds(areaCorners(scanArea));
  areaCorners(scanArea).forEach((corner, i) => corners[i].setLatLng(corner));
  move.setLatLng([(scanArea.north + scanArea.south) / 2, (scanArea.east + scanArea.west) / 2]);
}
/* "Put the scan area here": the largest area the settings allow, around the middle of the map; the map
   is moved so that all of it shows. */
function placeScanArea() {
  const c = map.getCenter();
  setScanArea(
    largestArea(
      { lat: Math.max(-85, Math.min(85, c.lat)), lng: ((((c.lng + 180) % 360) + 360) % 360) - 180 },
      setting("maxTiles"),
    ),
  );
  showScanArea();
}
/* Moves the map so that the scan area shows whole, with room around it. */
function showScanArea() {
  if (scanArea) map.fitBounds(areaCorners(scanArea), { padding: [50, 50], animate: false });
}
function initScanArea() {
  scanArea = cleanArea(store.get("area", null));
  drawScanArea();
  updateAreaHint();
}
$("place").onclick = placeScanArea;
/* Raises "Largest area to scan" to the size of the scan area and starts the scan: offered when the area
   was made larger than the settings allow. */
$("raise").onclick = () => {
  const n = scanArea ? tileCount(scanArea) : 0;
  if (!n || n > MOST_TILES_EVER || run) return;
  $("maxTiles").value = fmt(n);
  store.set("maxTiles", n);
  updateAreaHint();
  scan();
};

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
    f.date ? "Photo from " + f.date + (f.gen1 ? " (Gen 1 camera)" : "") : f.gen1 ? "Gen 1 camera" : "",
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
      {
        className: "sv",
        href: f.id ? streetViewLink(f) : mapsLink(f),
        target: "_blank",
        rel: "noopener noreferrer",
      },
      f.id ? "Open in Street View" : "Open Google Maps here",
    ),
    ...(f.artsPage
      ? [
          makeElement(
            "a",
            { className: "arts", href: artsLink(f.artsPage), target: "_blank", rel: "noopener noreferrer" },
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
/* At first, only the two kinds that neither a click nor a blue line leads to are ticked (the owner's choice,
   December 2026); the visitor's own ticks are saved as "kinds" ({ listed: true, line: false, … }). */
const TICKED_AT_FIRST = ["listed", "link", "gone"];
const hiddenKinds = new Set(Object.keys(KINDS).filter(kind => !TICKED_AT_FIRST.includes(kind)));
{
  const saved = store.get("kinds", null);
  if (saved && typeof saved === "object")
    for (const kind of Object.keys(KINDS)) {
      if (saved[kind] === true) hiddenKinds.delete(kind);
      if (saved[kind] === false) hiddenKinds.add(kind);
    }
}
const counts = {
  requests: 0,
  checked: 0,
  ordinary: 0,
  gen1: 0, // left out as Gen 1, when "Ignore Gen 1 coverage" is ticked
  unofficial: 0,
  failed: 0,
  tilesDone: 0,
  tiles: 0,
};
/* The list of kinds with their numbers, each with a tick box. */
function renderKinds() {
  $("kinds").replaceChildren(
    ...Object.entries(KINDS).map(([key, kind]) => {
      const box = makeElement("input", { type: "checkbox", checked: !hiddenKinds.has(key) });
      box.addEventListener("change", () => {
        if (box.checked) hiddenKinds.delete(key);
        else hiddenKinds.add(key);
        if (map) (box.checked ? map.addLayer : map.removeLayer).call(map, layers[key]);
        store.set(
          "kinds",
          Object.fromEntries(Object.keys(KINDS).map(kind => [kind, !hiddenKinds.has(kind)])),
        );
        paint();
      });
      const dot = makeElement("span", { className: "dot" });
      dot.style.background = kind.color;
      return makeElement(
        "li",
        { id: "kind-" + key },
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
    f.gen1 ? "Gen 1" : "",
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
    customCoordinates: list.map(f => {
      // A finding from the visitor's map file stays their location: its position, view and tags, with
      // the tags of the finding added.
      const own = f.own;
      return {
        lat: +(own ? own.lat : f.lat).toFixed(7),
        lng: +(own ? own.lng : f.lng).toFixed(7),
        heading: +(own ? own.heading : f.heading || 0).toFixed(1),
        pitch: own ? +own.pitch.toFixed(1) : 0,
        zoom: own ? +own.zoom.toFixed(2) : 0,
        panoId: f.id,
        countryCode: f.country || countryAt(f.lat, f.lng),
        extra: { tags: own ? [...new Set([...own.tags, ...tagsFor(f)])] : tagsFor(f) },
      };
    }),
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
    gen1: 0,
    unofficial: 0,
    failed: 0,
    tilesDone: 0,
    tiles: 0,
  });
  $("now").textContent = "Ready.";
  tallyWidths = new Map();
  paint();
};
/* The widest each counter's number has been in this search, in characters (see paint). */
let tallyWidths = new Map();
/* Brings the numbers, the progress and the buttons up to date. */
function paint() {
  for (const kind of Object.keys(KINDS)) $("count-" + kind).textContent = fmt(found[kind].length);
  // "No longer exists" only comes from panoramas the visitor gave under "Expert": listed once there is one.
  $("kind-gone").hidden = found.gone.length === 0;
  const inFile = exported().length;
  $("count").textContent = fmt(inFile);
  $("download").disabled = $("copy").disabled = inFile === 0;
  // anything to clear: findings, or numbers in the line at the bottom
  const any =
    Object.values(found).some(list => list.length) ||
    counts.checked + counts.gen1 + counts.unofficial + counts.failed > 0;
  $("clear").disabled = !!run || !any;
  // The running numbers: each is a piece that does not break, with its number in a box that keeps the
  // room it has needed in this search (tallyWidths), so a line does not jitter or wrap back and forth as
  // the numbers grow. Copied from the other tools' paint (src/shared/run.js).
  // (roomOf says how much room a number's text needs, in widths of a digit: by default one per character)
  const piece = (n, label, roomOf = text => text.length) => {
    const span = document.createElement("span"),
      number = document.createElement("b");
    number.textContent = typeof n === "number" ? fmt(n) : n;
    const width = Math.max(tallyWidths.get(label) || 0, roomOf(number.textContent));
    tallyWidths.set(label, width);
    number.style.minWidth = width + "ch";
    span.append(number, " " + label);
    return span;
  };
  // Under "What was found" (its labels end in "," and "." and so keep their own widths). Here the
  // numbers stand in a sentence, so their boxes are no wider than the text: a thousands separator is
  // about a third as wide as a digit.
  const inSentence = text =>
    Math.round((text.replace(/\D/g, "").length + text.replace(/\d/g, "").length * 0.3) * 10) / 10;
  const ordinary = $("ordinary");
  ordinary.textContent = "";
  if (counts.checked)
    ordinary.append(
      piece(counts.checked, "panoramas checked,", inSentence),
      " ",
      piece(counts.ordinary, "of them ordinary.", inSentence),
    );
  // in the bar at the bottom
  const tally = $("tally");
  tally.textContent = "";
  const add = (n, label) => tally.append(piece(n, label));
  if (counts.tiles) add(`${fmt(counts.tilesDone)} of ${fmt(counts.tiles)}`, "map tiles");
  if (counts.checked) add(counts.checked, "panoramas checked");
  if (counts.gen1) add(counts.gen1, "Gen 1 left out");
  if (counts.unofficial) add(counts.unofficial, "not Google's own");
  if (counts.failed) add(counts.failed, "could not be checked");
  if (counts.requests) add(counts.requests, "requests");
  // While a search runs, the status line says what it is doing and about how long it will still take.
  if (run && run.doing) {
    const left = timeLeftText();
    $("now").textContent = run.doing + (left ? " " + left[0].toUpperCase() + left.slice(1) + "." : "");
  }
  if (run) {
    const waiting = jobs.length + active;
    $("fill").style.width = Math.round((100 * run.done) / Math.max(1, run.done + waiting)) + "%";
  }
  $("scan").disabled = !!run || !scanAllowed();
  $("raise").disabled = !!run;
  $("check").disabled = !!run;
  $("checkMap").hidden = !mapFile;
  $("checkMap").disabled = !!run;
  // "Stop" is under the button that started the search.
  $("stop").hidden = !run || run.mode !== "scan";
  $("stopLinks").hidden = !run || run.mode !== "links";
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
$("stop").onclick = $("stopLinks").onclick = () => stopRun();
/* Shows an error under step 1 ("" takes it away). From "Expert", further down, it is scrolled into view. */
function showError(text) {
  $("error").textContent = text;
  $("error").hidden = !text;
  if (text && $("error").scrollIntoView) $("error").scrollIntoView({ block: "nearest" });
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
   the visitor gave: only then is "no longer exists" worth reporting. `own` is the location of the
   visitor's map file the panorama comes from, if any: the finding keeps it, for the map file. */
async function checkPano(id, given, own = null) {
  const pano = await panoDetails(id);
  if (!pano) {
    if (given) addFinding({ kind: "gone", id });
    return;
  }
  // A visitor's photosphere, not Google's own: only counted.
  if (!pano.official) return void counts.unofficial++;
  for (const other of pano.otherDates) seenIds.add(other);
  knownCells.add(cellKey(pano.lat, pano.lng, run.spacing));
  // "Ignore Gen 1 coverage": counted and left out, without asking Google more about it. A scan still goes
  // on to the panoramas next to it, which may be of a later camera.
  if (pano.gen1 && run.ignoreGen1) {
    counts.gen1++;
    if (run.mode === "scan") pano.neighbours.forEach(offer);
    return;
  }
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
  else addFinding(own ? { ...pano, kind, own } : { ...pano, kind });
  // From links, the search only goes on from hidden panoramas, so it stays within their group; a scan
  // goes on from every panorama, as ordinary ones name the hidden ones next to them.
  if (run && (run.mode === "scan" || kind !== "ordinary")) pano.neighbours.forEach(offer);
}
/* Says in the status line what the search is doing now; paint adds the time left to it. */
function doing(text) {
  run.doing = text;
  $("now").textContent = text;
}
/* Starts a search of the given mode; false when one is already going on. */
function beginRun(mode, extra) {
  if (run) return false;
  showError("");
  failuresInARow = 0;
  seenIds.clear();
  knownCells.clear();
  tallyWidths = new Map();
  run = {
    mode,
    spacing: setting("spacing"),
    offered: 0,
    done: 0,
    stopped: false,
    // for the time left and the pace: when it began, the requests made before, the slots, the estimate
    started: Date.now(),
    requestsAtStart: counts.requests,
    parallel: setting("parallel"),
    ignoreGen1: $("ignoreGen1").checked,
    estimate: null,
    lastPass: false,
    doing: "",
    ...extra,
  };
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
  if (!stopped) savePace();
  run = null;
  estimate = null; // the tiles are kept now, and the pace is known better
  $("estimate").textContent = "";
  scheduleEstimate();
  $("fill").style.width = stopped ? $("fill").style.width : "100%";
  $("now").textContent = (stopped ? "Stopped. " : "") + foundText();
  paint();
}
const foundText = () => {
  const hidden = found.listed.length + found.link.length + found.line.length;
  return `${fmt(hidden)} hidden ${hidden === 1 ? "panorama" : "panoramas"} found so far.`;
};

/* ---------- step 1: scanning an area ---------- */
const scanAllowed = () => !!map && !!scanArea && tileCount(scanArea) <= setting("maxTiles");
/* An estimate is also made for an area larger than the settings allow, so that the visitor sees what it
   would take before raising the limit. */
const estimateAllowed = () => !!map && !!scanArea && tileCount(scanArea) <= MOST_TILES_EVER;
/* Says how large the scan area is; when it is larger than the settings allow, offers to raise the limit
   to its size. While a handle is dragged (`dragging`) the estimate waits. */
function updateAreaHint(dragging = false) {
  if (!map) return;
  const n = scanArea ? tileCount(scanArea) : 0,
    most = setting("maxTiles");
  const tiles = `${fmt(n)} map ${n === 1 ? "tile" : "tiles"}`;
  $("areaHint").textContent = !scanArea
    ? "No scan area yet. Move the map to the place you want to search, then put the scan area on it."
    : n <= most
      ? `The scan area is ${tiles}.`
      : n <= MOST_TILES_EVER
        ? `The scan area is ${tiles}, more than the ${fmt(most)} the settings allow.`
        : `The scan area is ${tiles}: too large. At most ${fmt(MOST_TILES_EVER)} can be scanned; make it smaller.`;
  // the area is drawn in amber while it is larger than the settings allow
  if (areaDrawing) areaDrawing.rectangle.setStyle({ color: n > most ? "#b36b00" : "#14213d" });
  $("place").textContent = scanArea ? "Move the scan area here" : "Put the scan area here";
  $("place").classList.toggle("primary", !scanArea);
  $("raise").hidden = !scanArea || n <= most || n > MOST_TILES_EVER;
  $("raise").textContent = `Allow ${tiles} and scan`;
  $("scan").hidden = !$("raise").hidden;
  $("scan").title = !scanArea
    ? "Put the scan area on the map first"
    : n <= most
      ? ""
      : "The scan area is too large";
  if (dragging) {
    clearTimeout(estimateTimer);
    estimateTurn++;
    estimate = null;
    $("estimate").textContent = "";
  } else scheduleEstimate();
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
/* One spot on the blue lines of a tile for every block of about `spacing` metres that has a line and lies
   in the area: the position of the block's first pixel with a line. */
function lineCells(tile, drawn, area, spacing) {
  const spots = [];
  const middle = positionOfPixel((tile.x + 0.5) * TILE_PIXELS, (tile.y + 0.5) * TILE_PIXELS);
  const step = Math.max(4, Math.round(spacing / metresPerPixel(middle.lat)));
  for (let top = 0; top < TILE_PIXELS; top += step)
    for (let left = 0; left < TILE_PIXELS; left += step) {
      let first = null;
      for (let y = top; y < Math.min(TILE_PIXELS, top + step) && !first; y++)
        for (let x = left; x < Math.min(TILE_PIXELS, left + step) && !first; x++)
          if (drawn[y * TILE_PIXELS + x]) first = { x, y };
      if (!first) continue;
      const spot = positionOfPixel(
        tile.x * TILE_PIXELS + first.x + 0.5,
        tile.y * TILE_PIXELS + first.y + 0.5,
      );
      if (inArea(spot, area)) spots.push(spot);
    }
  return spots;
}

/* ---------- the estimate before a scan ---------- */
/* How many requests a scan of the scan area will make, and how long it will take, shown above the
   button. A scan makes two requests for every tile (its list and its blue lines), two for every panorama
   it checks, and one for every piece of blue line without a known panorama.
   Measured on real scans and tile readings in December 2026 (open country, suburbs, Paris, Tokyo, Lagos,
   Reykjavik, Alice Springs; spacings of 10 to 150 m):
   - the panoramas checked are the cells that hold a listed panorama, plus up to 7% found through
     neighbours (a third more where a large hidden group turned up);
   - pieces of blue line to ask about add 0 to 3% (15% in central Tokyo);
   - a tile's list has every panorama inside the tile, and some of its neighbours'. So that no cell is
     counted in two tiles, a cell counts for the tile its centre lies in: summed over all tiles, that came
     to the cells there really are, to within 2 to 9%, for every spacing.
   So the estimate reads the lists of up to SAMPLE_TILES tiles spread over the area (they are kept, and the
   scan does not ask for them again), counts the cells with a listed panorama, and scales them to the whole
   area. On ten real scans of 16 to 64 tiles (up to 30 of them read) it was within 10% of the requests
   made; on four scans of about 210 tiles, with 30 read, 13 to 16% off. (Reading only 12 tiles, the count
   of cells was off by half where coverage comes in clumps.)
   The time is the requests times the pace: the milliseconds one request takes, measured in this browser
   on the last searches (saved as "pace") and divided among the requests open at once. */
const SAMPLE_TILES = 30;
/* Requests for every cell with a listed panorama: two for each panorama checked, 5% more panoramas
   through neighbours, a few blue lines asked about, and the cells the count by centres misses. */
const REQUESTS_PER_CELL = 2.1;
/* Milliseconds per request before anything was measured here, and the limits a measured pace is kept in. */
const DEFAULT_PACE = 200,
  PACE_LIMITS = [20, 5000];
const savedPace = () => {
  const p = store.get("pace", DEFAULT_PACE);
  return typeof p === "number" && p >= PACE_LIMITS[0] && p <= PACE_LIMITS[1] ? p : DEFAULT_PACE;
};
/* The requests still to make: `toRead` for tiles not read yet, and REQUESTS_PER_CELL for every cell with a
   listed panorama: the `cells` counted in the `sampled` tiles, scaled to all `tiles`. */
function estimateRequests({ tiles, sampled, cells, toRead }) {
  return Math.round(toRead + (sampled ? (REQUESTS_PER_CELL * cells * tiles) / sampled : 0));
}
/* The cells of a tile's list that count for this tile: those whose centre lies in it and that hold a
   listed panorama inside the area. */
function cellsOfTile(tile, list, area, spacing) {
  const high = spacing / 111320;
  const cells = new Set();
  for (const pano of list) {
    if (!inArea(pano, area)) continue;
    // the centre of the panorama's cell (the same grid as cellKey)
    const wide = high / Math.max(0.05, Math.cos((Math.round(pano.lat) * Math.PI) / 180));
    const centre = tileAt(
      (Math.floor(pano.lat / high) + 0.5) * high,
      (Math.floor(pano.lng / wide) + 0.5) * wide,
    );
    if (centre.x === tile.x && centre.y === tile.y) cells.add(cellKey(pano.lat, pano.lng, spacing));
  }
  return cells.size;
}
/* A number of requests as it is shown: two leading digits, as the estimate is no more exact (1,234 ->
   1,200). */
function roundedRequests(n) {
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, n))) - 1);
  return Math.round(n / unit) * unit;
}
/* A length of time in words: "a few seconds", "about 40 seconds", "about 3 minutes", "about 2 hours". */
function durationText(seconds) {
  if (seconds < 8) return "a few seconds";
  if (seconds < 52) return `about ${Math.round(seconds / 10) * 10} seconds`;
  if (seconds < 90) return "about a minute";
  if (seconds < 5400) return `about ${Math.round(seconds / 60)} minutes`;
  const hours = Math.round(seconds / 1800) / 2;
  return `about ${hours} ${hours === 1 ? "hour" : "hours"}`;
}
/* The tiles to sample: all when few, otherwise `most` of them, evenly spread through the list. */
function sampleOf(tiles, most) {
  if (tiles.length <= most) return tiles;
  return Array.from({ length: most }, (x, i) => tiles[Math.floor(((i + 0.5) * tiles.length) / most)]);
}
/* Reads the lists of the sampled tiles of an area and returns { requests, seconds, exact } for a scan of
   it with the current settings; `exact` when every tile was read. Throws NoAnswer when Google does not
   answer. */
async function estimateScan(area) {
  const spacing = setting("spacing"),
    tiles = tilesIn(area),
    sample = sampleOf(tiles, SAMPLE_TILES);
  let cells = 0;
  // four tiles at a time
  for (let i = 0; i < sample.length; i += 4) {
    const tiles4 = sample.slice(i, i + 4);
    const lists = await Promise.all(tiles4.map(tile => tileList(tile.x, tile.y)));
    lists.forEach((list, n) => (cells += cellsOfTile(tiles4[n], list, area, spacing)));
  }
  // what the scan still has to read: a tile's list and lines, unless they are kept already
  let toRead = 0;
  for (const tile of tiles)
    toRead += (tileLists.has(tile.x + "," + tile.y) ? 0 : 1) + (blueLines.has(tile.x + "," + tile.y) ? 0 : 1);
  const requests = estimateRequests({
    tiles: tiles.length,
    sampled: sample.length,
    cells,
    toRead,
  });
  return {
    requests,
    seconds: (requests * savedPace()) / setting("parallel") / 1000,
    exact: sample.length === tiles.length,
  };
}
/* The estimate shown, and what it is for ("x0,y0,x1,y1,spacing,parallel"), so the same area is not
   estimated twice. It is made a moment after the map stops moving. */
let estimate = null,
  estimateTimer = 0,
  estimateTurn = 0;
function estimateKey(area) {
  const a = tileAt(area.north, area.west),
    b = tileAt(area.south, area.east);
  return [a.x, a.y, b.x, b.y, setting("spacing"), setting("parallel")].join();
}
function scheduleEstimate() {
  clearTimeout(estimateTimer);
  if (!map || run) return;
  if (!estimateAllowed()) {
    estimate = null;
    estimateTurn++;
    $("estimate").textContent = "";
    return;
  }
  const area = scanArea,
    key = estimateKey(area);
  if (estimate && estimate.key === key) return;
  estimateTimer = setTimeout(async () => {
    const turn = ++estimateTurn;
    $("estimate").textContent = "Estimating…";
    let text;
    try {
      const result = await estimateScan(area);
      if (turn !== estimateTurn) return; // the map has moved on
      estimate = { key, ...result };
      // "would" for an area the settings do not allow yet
      text = `A scan ${scanAllowed() ? "will" : "would"} make about ${fmt(roundedRequests(result.requests))} requests to Google and take ${durationText(result.seconds)}.`;
    } catch (error) {
      if (!(error instanceof NoAnswer)) throw error;
      if (turn !== estimateTurn) return;
      estimate = null;
      text = "No estimate: Google gave no answer.";
    }
    $("estimate").textContent = text;
    paint();
  }, ESTIMATE_DELAY);
}
/* How long the map must rest before its area is estimated, in milliseconds. */
const ESTIMATE_DELAY = 800;
/* While a search runs: the time it still needs ("about 40 seconds left"), from the requests made so far
   and those still to come (two for every job waiting; for a scan, at least what the estimate said). "" in
   the first seconds. Shown after what the search is doing, in the status line (see paint). */
function timeLeftText() {
  if (!run || run.stopped) return "";
  const elapsed = Date.now() - run.started,
    made = counts.requests - run.requestsAtStart;
  if (elapsed < 3000 || made < 20) return "";
  const waiting = jobs.length + active;
  const left = run.lastPass ? waiting : Math.max(2 * waiting, run.estimate ? run.estimate - made : 0);
  return durationText((left * elapsed) / made / 1000) + " left";
}
/* After a search of some size: the pace it had, saved for the next estimates (half the old value, half
   the new, so one slow search does not decide). */
function savePace() {
  const made = counts.requests - run.requestsAtStart;
  if (made < 60 || failuresInARow) return;
  const measured = ((Date.now() - run.started) * run.parallel) / made;
  const pace = Math.min(PACE_LIMITS[1], Math.max(PACE_LIMITS[0], measured));
  store.set("pace", Math.round(store.get("pace", null) === null ? pace : (savedPace() + pace) / 2));
}

/* The spots of a tile's blue lines to ask about in the last pass: one per cell of `spacing` metres that
   has a line, lies in the area and has no known panorama in or around it. */
function lineSpots(tile, drawn, area, spacing) {
  const spots = [];
  for (const spot of lineCells(tile, drawn, area, spacing)) {
    if (cellsAround(spot.lat, spot.lng, spacing).some(cell => knownCells.has(cell))) continue;
    knownCells.add(cellKey(spot.lat, spot.lng, spacing));
    spots.push(spot);
  }
  return spots;
}
$("scan").onclick = scan;
async function scan() {
  const area = scanArea;
  const expected = estimate && estimate.key === estimateKey(area) ? estimate.requests : null;
  if (!scanAllowed() || !beginRun("scan", { area, estimate: expected })) return;
  clearTimeout(estimateTimer);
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
  doing("Reading the map tiles…");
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
    doing("Checking panoramas…");
    for (const list of lists) list.forEach(offer);
    await allJobsDone();
  }

  // 3. Blue lines with no known panorama near them.
  if (!run.stopped) {
    doing("Checking blue lines without a known panorama…");
    run.lastPass = true;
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

/* ---------- expert: checking links ---------- */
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
/* A map file is checked straight from the file: choosing one reads its locations (in the browser; the
   file is never uploaded) and shows "Check this map". The text field is for pasted links and ids only. */
let mapFile = null; // { name, locations, over } once a file is chosen
/* A location without a panorama id is looked up by its position: the nearest panorama within this many
   metres, as map-making.app and the game do. */
const LOOKUP_RADIUS = 50;
$("mapFile").addEventListener("change", async () => {
  const file = $("mapFile").files[0];
  $("mapFile").value = "";
  if (!file) return;
  showError("");
  try {
    if (file.size > MAX_FILE_BYTES) throw new Error("too large");
    mapFile = { name: file.name.slice(0, 80), ...locationsFromMapFile(await file.text()) };
    if (!mapFile.locations.length) throw new Error("no locations");
    const n = mapFile.locations.length,
      looked = mapFile.locations.filter(location => !location.panoId).length;
    $("mapFileInfo").textContent =
      `${mapFile.name}: ${fmt(n)} ${n === 1 ? "location" : "locations"}` +
      (looked ? `, ${fmt(looked)} of them without a panorama id (looked up by position)` : "") +
      (mapFile.over
        ? `; ${fmt(mapFile.over)} more are left out, as at most ${fmt(MAX_IDS)} are checked`
        : "") +
      ".";
  } catch {
    mapFile = null;
    $("mapFileInfo").textContent = "";
    showError("This file could not be read. Choose a map file exported from map-making.app (JSON).");
  }
  paint();
});
$("checkMap").onclick = checkMapFile;
/* Checks every location of the chosen map file: its panorama, or, when it has none, the nearest one to its
   position. Hidden ones are found with the location's own position, view and tags, for the map file. */
async function checkMapFile() {
  if (!mapFile) return;
  const { locations } = mapFile;
  const budget = $("around").checked ? Math.min(MOST_AROUND, locations.length * setting("islandLimit")) : 0;
  if (!beginRun("links", { budget })) return;
  doing("Checking the locations of the map…");
  const before = new Set(Object.values(found).flat());
  let nothingNear = 0;
  for (const location of locations)
    addJob(async () => {
      let id = location.panoId;
      // a photosphere or another panorama that is not Google's own (their ids are longer): only counted
      if (id && !PANO_ID.test(id)) return void counts.unofficial++;
      if (!id) {
        const nearest = await nearestPanorama(location.lat, location.lng, LOOKUP_RADIUS);
        if (!nearest) return void nothingNear++;
        id = nearest.id;
      }
      // two locations with the same panorama: checked once, under the first
      if (seenIds.has(id)) return;
      seenIds.add(id);
      await checkPano(id, true, location);
    });
  paint();
  await allJobsDone();
  showFound(before);
  if (nothingNear)
    $("mapFileInfo").textContent +=
      ` ${fmt(nothingNear)} ${nothingNear === 1 ? "location has" : "locations have"} no panorama within ${LOOKUP_RADIUS} m.`;
  endRun();
}
/* Moves the map to what a search under "Expert" led to: the findings that were not there `before`. */
function showFound(before) {
  const places = Object.values(found)
    .flat()
    .filter(f => !before.has(f) && isLat(f.lat) && isLng(f.lng))
    .map(f => [f.lat, f.lng]);
  if (map && places.length) map.fitBounds(places, { padding: [40, 40], maxZoom: 17 });
}
$("check").onclick = checkLinks;
async function checkLinks() {
  const { ids, unread } = idsFromText($("links").value);
  if (!ids.length)
    return showError(
      "No panorama id found. Paste Google Maps links of a Street View, or ids, one per line. Short links (maps.app.goo.gl) cannot be read here.",
    );
  const budget = $("around").checked ? Math.min(MOST_AROUND, ids.length * setting("islandLimit")) : 0;
  if (!beginRun("links", { budget })) return;
  if (unread)
    showError(
      `${fmt(unread)} ${unread === 1 ? "line has" : "lines have"} no panorama id and ${unread === 1 ? "was" : "were"} left out.`,
    );
  doing("Checking panoramas…");
  const before = new Set(Object.values(found).flat());
  for (const id of ids) {
    seenIds.add(id);
    addJob(() => checkPano(id, true));
  }
  paint();
  await allJobsDone();
  showFound(before);
  endRun();
}

paint();
