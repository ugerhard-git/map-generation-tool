// Collects the Street View panoramas of Google Arts & Culture (https://artsandculture.google.com) into
// src/data/arts-and-culture.json, which the build puts into the Hidden coverage page. About one in eleven
// of them cannot be clicked on Google Maps (November 2026), and each is the way into a group of more.
//
//   node tools/arts-and-culture.js [--summary <file>] [--out <file>] [--all]
//   node tools/arts-and-culture.js --check <file>      only checks that a data file is well-formed
//
// How it works:
//   1. The site's sitemap lists every page: an index of about 240 files, each with about 60 Street View
//      pages among 40,000 others (artworks, stories). Every file is read; only the Street View pages
//      (".../streetview/<name>/<page id>") are kept. A page appears once per language; the page id is the
//      same, so each is counted once.
//   2. Pages already in the data file are left alone. Each new page is fetched once: its panorama id and
//      its title are in the page's own text. Only Google's own panoramas (ids of 22 characters) are kept;
//      pages that name a photosphere or only a position are remembered in "without", so they are not
//      fetched again every month. --all fetches every page again.
//   3. Pages that are no longer in the sitemap are dropped.
//
// It does not check which panoramas are hidden: that changes over time, and the Hidden coverage page does
// it when asked. Each place keeps the date it was first seen ("added"; empty for the first import), which
// is how the page offers "only what is new".
//
// Before writing, everything is checked (ids and dates of the expected form, titles cut to length), and
// the run stops with an error instead of writing a broken file: when a sitemap file cannot be read (its
// pages would look removed), when far fewer pages are found than before, or when many pages fail. If
// nothing changed, the file is left alone. With --summary it writes what changed, in Markdown, for the
// update pull request (.github/workflows/arts-and-culture.yml). --out writes somewhere else than
// src/data/arts-and-culture.json (for the tests).
//
// Needs only Node (22 or newer, for fetch); no packages. The pages are fetched slowly (see PAGES_AT_ONCE).
const fs = require("fs"),
  path = require("path");

const DATA_FILE = path.join(__dirname, "../src/data/arts-and-culture.json");
const SITEMAP_INDEX =
  "https://artsandculture.google.com/sitemaps/artsandculture_google_com/sitemap-index.xml";
/* The only addresses followed from the index and the sitemaps, so nothing else is ever fetched. */
const SITEMAP_FILE =
  /^https:\/\/www\.gstatic\.com\/culturalinstitute\/sitemaps\/artsandculture_google_com\/sitemap-\d{1,5}\.xml$/;
const PAGE_ADDRESS = "https://artsandculture.google.com/streetview/";
/* The sites whose text is read, also after a redirect. */
const ALLOWED_HOSTS = ["artsandculture.google.com", "www.gstatic.com"];
function fromAllowedSite(address) {
  try {
    const url = new URL(address);
    return url.protocol === "https:" && ALLOWED_HOSTS.includes(url.host);
  } catch {
    return false;
  }
}
const PAGE_ID = /^[A-Za-z0-9_-]{6,40}$/;
/* A panorama of Google's own: visitors' photospheres have longer ids. */
const PANO_ID = /^[A-Za-z0-9_-]{22}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TITLE_LENGTH = 120;
/* Characters a title must not hold: control characters, and angle brackets, so a title can never be read
   as markup. (Written with \p{Cc}, the name for control characters.) */
const CONTROL_OR_BRACKET = /[\p{Cc}<>]/u;
/* How many requests are open at once: the sitemap files come from a server made for many requests; the
   pages are fetched slowly, two at a time with a pause after each, as the site answers a burst of
   requests with "too many requests" (seen in November 2026 after a few thousand at 30 a second). A first
   import of 7,000 pages takes about half an hour; a monthly run fetches a few dozen. */
const SITEMAPS_AT_ONCE = 4,
  PAGES_AT_ONCE = 2,
  PAUSE_AFTER_PAGE = 500;
/* After this many pages in a row that cannot be fetched, the run stops instead of asking on. */
const MOST_FAILURES_IN_A_ROW = 10;
/* The run stops when fewer than this share of the pages known before are found (the site changed, or
   the sitemap is incomplete), or when more than this share of the new pages cannot be fetched. */
const LEAST_SHARE_FOUND = 0.7,
  MOST_SHARE_FAILED = 0.2;

function fail(message) {
  console.error("arts-and-culture: " + message);
  process.exit(1);
}

/* ---------- reading the site ---------- */
/* The sitemap files named in the index. */
function readIndex(text) {
  return [...text.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1].trim()).filter(u => SITEMAP_FILE.test(u));
}
/* The Street View pages named in one sitemap file: page id -> address (without the language). */
function readSitemap(text) {
  const pages = new Map();
  for (const m of text.matchAll(/<loc>(https:\/\/artsandculture\.google\.com\/streetview\/[^<]+)<\/loc>/g)) {
    const address = m[1].split("?")[0];
    const id = address.slice(address.lastIndexOf("/") + 1);
    if (PAGE_ID.test(id) && !pages.has(id)) pages.set(id, address);
  }
  return pages;
}
/* Text from a page as plain text: the few HTML names for characters turned back, control characters and
   angle brackets removed, cut to length. */
function cleanTitle(text) {
  const names = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return text
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, code) => {
      if (code[0] !== "#") return Object.hasOwn(names, code.toLowerCase()) ? names[code.toLowerCase()] : all;
      const n = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return n > 31 && n < 0x110000 ? String.fromCodePoint(n) : "";
    })
    .replace(new RegExp(CONTROL_OR_BRACKET, "gu"), " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, TITLE_LENGTH);
}
/* What a Street View page says: { pano, title }. `pano` is "" when the page names no panorama of
   Google's own (a photosphere, or only a position). The panorama is in the address of the page's preview
   picture, written with "=" for "=". */
function readPage(html) {
  const pano =
    html.match(/[?&]pano(?:\\u003d|=)([A-Za-z0-9_-]+)/) || html.match(/\\u0026pano\\u003d([A-Za-z0-9_-]+)/);
  const title = html.match(/<title>([^<]*?)\s+—\s+Google Arts/);
  return {
    pano: pano && PANO_ID.test(pano[1]) ? pano[1] : "",
    title: title ? cleanTitle(title[1]) : "",
  };
}

/* ---------- the data file ---------- */
/* Stops unless `data` is a well-formed data file; returns it. Used before writing and by --check. */
function checkData(data, where = "the data") {
  const bad = what => {
    throw new Error(`${where}: ${what}`);
  };
  if (!data || typeof data !== "object" || Array.isArray(data)) bad("not an object");
  if (!DAY.test(data.updated)) bad('no date in "updated"');
  if (!Array.isArray(data.places) || !Array.isArray(data.without))
    bad('"places" and "without" must be lists');
  const seen = new Set();
  for (const place of data.places) {
    if (!Array.isArray(place) || place.length !== 4) bad("a place must be [page, panorama, title, added]");
    const [page, pano, title, added] = place;
    if (typeof page !== "string" || !PAGE_ID.test(page)) bad(`page id ${JSON.stringify(page)}`);
    if (seen.has(page)) bad(`page ${page} is listed twice`);
    seen.add(page);
    if (typeof pano !== "string" || !PANO_ID.test(pano)) bad(`panorama id of page ${page}`);
    if (typeof title !== "string" || title.length > TITLE_LENGTH || CONTROL_OR_BRACKET.test(title))
      bad(`title of page ${page}`);
    if (added !== "" && !DAY.test(added)) bad(`"added" of page ${page}`);
  }
  for (const page of data.without) {
    if (typeof page !== "string" || !PAGE_ID.test(page)) bad(`page id ${JSON.stringify(page)} in "without"`);
    if (seen.has(page)) bad(`page ${page} is listed twice`);
    seen.add(page);
  }
  return data;
}
const emptyData = () => ({ updated: "", places: [], without: [] });

/* ---------- one run ---------- */
/* Runs `work` on every item, `atOnce` at a time; returns the results in order. */
async function inTurns(items, atOnce, work) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(atOnce, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await work(items[i], i);
      }
    }),
  );
  return results;
}
/* Brings the data up to date. `fetchText(address)` returns the text at an address or throws; `today` is
   "2026-12-03"; `all` fetches every page again. Returns { data, changed, added, removed, failed } with
   the places added and removed (as in the data file) and the number of pages that could not be fetched.
   Throws when the site cannot be read as expected. */
async function update(before, { fetchText, today, all = false, pause = PAUSE_AFTER_PAGE, log = () => {} }) {
  const files = readIndex(await fetchText(SITEMAP_INDEX));
  if (files.length < 10) throw new Error(`the sitemap index names only ${files.length} files`);
  // Every file must be read: a file that fails would make its pages look removed.
  const pages = new Map();
  await inTurns(files, SITEMAPS_AT_ONCE, async (file, i) => {
    for (const [id, address] of readSitemap(await fetchText(file)))
      if (!pages.has(id)) pages.set(id, address);
    if ((i + 1) % 40 === 0) log(`${i + 1} of ${files.length} sitemap files read`);
  });
  const known = new Map(before.places.map(place => [place[0], place]));
  const without = new Set(before.without);
  const knownCount = known.size + without.size;
  if (pages.size < LEAST_SHARE_FOUND * knownCount)
    throw new Error(
      `only ${pages.size} Street View pages found, ${knownCount} were known: the site may have changed`,
    );

  const toFetch = [...pages.keys()].filter(id => all || (!known.has(id) && !without.has(id)));
  log(`${pages.size} Street View pages in the sitemap, ${toFetch.length} to fetch`);
  let failed = 0,
    failedInARow = 0;
  const fetched = new Map();
  await inTurns(toFetch, PAGES_AT_ONCE, async (id, i) => {
    if (failedInARow >= MOST_FAILURES_IN_A_ROW)
      throw new Error(
        `${failedInARow} pages in a row could not be fetched: the site is refusing, try again later`,
      );
    try {
      fetched.set(id, readPage(await fetchText(pages.get(id))));
      failedInARow = 0;
    } catch {
      failed++; // tried again at the next run, as the page is in neither list
      failedInARow++;
    }
    if (pause) await new Promise(done => setTimeout(done, pause));
    if ((i + 1) % 500 === 0) log(`${i + 1} of ${toFetch.length} pages fetched`);
  });
  if (toFetch.length >= 20 && failed > MOST_SHARE_FAILED * toFetch.length)
    throw new Error(`${failed} of ${toFetch.length} pages could not be fetched`);

  const places = [],
    newWithout = [];
  for (const id of [...pages.keys()].sort()) {
    const old = known.get(id),
      now = fetched.get(id);
    if (now) {
      // A page fetched again keeps the date it was first seen, unless its panorama changed.
      if (now.pano)
        places.push([
          id,
          now.pano,
          now.title,
          old && old[1] === now.pano ? old[3] : before.updated ? today : "",
        ]);
      else newWithout.push(id);
    } else if (old) places.push(old);
    else if (without.has(id)) newWithout.push(id);
  }
  const key = place => place.join("\u0000");
  const beforeKeys = new Set(before.places.map(key));
  const added = places.filter(place => !known.has(place[0]) || known.get(place[0])[1] !== place[1]),
    removed = before.places.filter(place => !pages.has(place[0]));
  const changed =
    places.length !== before.places.length ||
    places.some(place => !beforeKeys.has(key(place))) ||
    newWithout.join() !== [...before.without].sort().join();
  const data = checkData({ updated: changed ? today : before.updated, places, without: newWithout });
  return { data, changed, added, removed, failed };
}
/* What changed, in Markdown, for the update pull request. Titles come from the site: they are written as
   code, so that nothing in them becomes a link, a mention of a person or formatting. */
function summarize({ data, added, removed, failed }) {
  // as code: GitHub then shows it letter for letter, and makes no link, mention or formatting of it
  const plain = text => "`" + text.replace(/`/g, "'") + "`";
  const list = places =>
    places
      .slice(0, 60)
      .map(
        ([page, pano, title]) =>
          `- ${plain(title || "(no title)")} ([page](${PAGE_ADDRESS}${page}), panorama \`${pano}\`)`,
      )
      .concat(places.length > 60 ? [`- … and ${places.length - 60} more`] : [])
      .join("\n");
  return [
    `${data.places.length} places with a panorama of Google's own, ${data.without.length} pages without one.`,
    "",
    `### Added (${added.length})`,
    "",
    added.length ? list(added) : "None.",
    "",
    `### Removed (${removed.length})`,
    "",
    removed.length ? list(removed) : "None.",
    ...(failed ? ["", `${failed} new pages could not be fetched; they are tried again next time.`] : []),
    "",
  ].join("\n");
}

/* ---------- the command ---------- */
/* The text at an address. Tried three times; gives up after two minutes each. */
async function fetchFromSite(address) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(address, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (compatible; map-generation-tool; +https://github.com/ugerhard-git/map-generation-tool)",
        },
        signal: AbortSignal.timeout(120000),
      });
      if (!response.ok) throw new Error(`${response.status} for ${address}`);
      // A redirect may only lead to the site itself: the text of any other address is not read.
      if (!fromAllowedSite(response.url)) throw new Error(`${address} was redirected to another site`);
      return await response.text();
    } catch (error) {
      last = error;
      await new Promise(done => setTimeout(done, 2000 * (attempt + 1)));
    }
  }
  throw last;
}
async function main() {
  const args = process.argv.slice(2);
  const value = name => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
  if (args.includes("--check")) {
    const file = value("--check");
    try {
      const data = checkData(JSON.parse(fs.readFileSync(file, "utf8")), file);
      console.log(`${file}: ${data.places.length} places, well-formed`);
    } catch (error) {
      fail(error.message);
    }
    return;
  }
  const out = value("--out") || DATA_FILE;
  let before = emptyData();
  if (fs.existsSync(out)) {
    try {
      before = checkData(JSON.parse(fs.readFileSync(out, "utf8")), out);
    } catch (error) {
      fail(error.message);
    }
  }
  let result;
  try {
    result = await update(before, {
      fetchText: fetchFromSite,
      today: new Date().toISOString().slice(0, 10),
      all: args.includes("--all"),
      log: text => console.log(text),
    });
  } catch (error) {
    fail(error.message);
  }
  if (value("--summary")) fs.writeFileSync(value("--summary"), summarize(result));
  if (!result.changed) return console.log("Nothing changed; the data file is left alone.");
  // One place per line: a readable file, and a change shows as the lines that changed.
  const { data } = result;
  const lines = list =>
    list.length ? "\n" + list.map(item => "    " + JSON.stringify(item)).join(",\n") + "\n  " : "";
  fs.writeFileSync(
    out,
    `{\n  "source": ${JSON.stringify("https://artsandculture.google.com, made by tools/arts-and-culture.js")},\n` +
      `  "updated": ${JSON.stringify(data.updated)},\n  "places": [${lines(data.places)}],\n  "without": [${lines(data.without)}]\n}\n`,
  );
  console.log(
    `${out}: ${data.places.length} places (${result.added.length} added, ${result.removed.length} removed), ${result.failed} pages failed`,
  );
}

if (require.main === module) main();
module.exports = {
  fromAllowedSite,
  readIndex,
  readSitemap,
  readPage,
  cleanTitle,
  checkData,
  update,
  summarize,
  SITEMAP_INDEX,
};
