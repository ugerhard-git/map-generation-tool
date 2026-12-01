// tools/arts-and-culture.js, which collects Google Arts & Culture's Street View panoramas. No browser and
// no network: the tool is given a made-up site (a sitemap index, sitemap files and pages) to read.
const {
  fromAllowedSite,
  readSitemap,
  readPage,
  cleanTitle,
  checkData,
  update,
  summarize,
  SITEMAP_INDEX,
} = require("../tools/arts-and-culture.js");
const fs = require("fs"),
  path = require("path");

let fail = 0;
const ok = (c, m) => {
  console.log((c ? "PASS " : "FAIL ") + m);
  if (!c) fail++;
};
const throws = async f => {
  try {
    await f();
    return "";
  } catch (e) {
    return e.message;
  }
};

/* ---------- the made-up site ---------- */
const FILE = n =>
  `https://www.gstatic.com/culturalinstitute/sitemaps/artsandculture_google_com/sitemap-${String(n).padStart(3, "0")}.xml`;
const PAGE = (name, id) => `https://artsandculture.google.com/streetview/${name}/${id}`;
const pano = name => (name + "_".repeat(22)).slice(0, 22);
/* A page as the site writes it: the panorama in the address of a preview picture, "=" as "=". */
const pageHtml = (title, panoId) =>
  `<html><head><title>${title} — Google Arts &amp; Culture</title></head><script>window.INIT_data['x'] = ["stella.svp",["stella.svi",1.5,2.5,null,90,0,null,null,"//maps.googleapis.com/maps/api/streetview?size\\u003d1200x1000${panoId ? "\\u0026pano\\u003d" + panoId : "\\u0026location\\u003d1.5%2C2.5"}\\u0026heading\\u003d90"]];</script></html>`;
/* The site: `pages` is id -> { name, title, pano } (pano "" for a page with only a position, null for a
   page that cannot be fetched). Twelve sitemap files, the pages spread over them, each also listed in
   a second language and among other kinds of pages. */
function site(pages, { brokenFile = -1 } = {}) {
  const asked = [];
  const ids = Object.keys(pages);
  const fetchText = async address => {
    asked.push(address);
    if (address === SITEMAP_INDEX)
      return `<sitemapindex>${Array.from({ length: 12 }, (x, n) => `<sitemap><loc>${FILE(n)}</loc></sitemap>`).join("")}<sitemap><loc>https://evil.example/sitemap-1.xml</loc></sitemap></sitemapindex>`;
    const file = address.match(/sitemap-(\d+)\.xml$/);
    if (file) {
      if (+file[1] === brokenFile) throw new Error("500");
      const mine = ids.filter((id, i) => i % 12 === +file[1]);
      return `<urlset><url><loc>https://artsandculture.google.com/asset/a-painting/abcdefgh</loc></url>${mine
        .map(
          id =>
            `<url><loc>${PAGE(pages[id].name, id)}</loc><lastmod>2026-10-05</lastmod></url><url><loc>${PAGE("anderer-name", id)}?hl=de</loc></url>`,
        )
        .join(
          "",
        )}<url><loc>https://artsandculture.google.com/streetview/bad/id with spaces</loc></url></urlset>`;
    }
    const id = address.slice(address.lastIndexOf("/") + 1);
    if (!pages[id] || pages[id].pano === null) throw new Error("404");
    return pageHtml(pages[id].title, pages[id].pano);
  };
  return { fetchText, asked };
}
const empty = { updated: "", places: [], without: [] };
const quick = { pause: 0 };

(async () => {
  // ---------- reading ----------
  const sitemap = readSitemap(
    `<loc>${PAGE("himeji-jo", "abc123XYZ")}</loc><loc>${PAGE("hrad", "abc123XYZ")}?hl=cs</loc><loc>https://artsandculture.google.com/story/x/abc</loc><loc>${PAGE("x", "<script>")}</loc>`,
  );
  ok(
    sitemap.size === 1 && sitemap.get("abc123XYZ") === PAGE("himeji-jo", "abc123XYZ"),
    "a sitemap file gives each Street View page once, whatever its language, and nothing else",
  );
  const read = readPage(pageHtml("Caf&eacute; &amp; Mus&#233;e &lt;b&gt;, Paris", pano("museum")));
  ok(
    read.pano === pano("museum") && read.title === "Caf&eacute; & Musée b , Paris",
    "a page gives its panorama and its title as plain text: " + JSON.stringify(read),
  );
  ok(
    readPage(pageHtml("Trulli", "")).pano === "" &&
      readPage(pageHtml("Photosphere", "CAoSLEFGMVFpcE9BQWdOUVpQS0oyTVFyaFZnUFh5bG1TV3JWTFh4cFlxM3lYNDVi"))
        .pano === "" &&
      readPage("<html>nothing</html>").title === "",
    "a page with only a position, or with a visitor's photosphere, gives no panorama",
  );
  ok(
    cleanTitle("a".repeat(500)).length === 120 && cleanTitle("x\u0000\ny") === "x y",
    "titles are cut and cleaned",
  );

  ok(
    fromAllowedSite("https://artsandculture.google.com/streetview/x/abc123") &&
      fromAllowedSite("https://www.gstatic.com/culturalinstitute/sitemaps/x.xml") &&
      ![
        "https://www.google.com/sorry/index",
        "http://artsandculture.google.com/streetview/x",
        "https://artsandculture.google.com.evil.example/",
        "https://evil.example/?https://artsandculture.google.com/",
        "http://169.254.169.254/latest/meta-data/",
        "not an address",
      ].some(fromAllowedSite),
    "after a redirect, only the site's own addresses are read",
  );
  ok(
    summarize({
      data: { places: [], without: [] },
      added: [["page0001", pano("x"), "@someone see http://evil.example `x` [a](b)", ""]],
      removed: [],
      failed: 0,
    }).includes("- `@someone see http://evil.example 'x' [a](b)` ("),
    "in the summary a title is written as code: no mention, link or formatting can come of it",
  );

  // ---------- the first import ----------
  const pages = {};
  for (let i = 0; i < 30; i++)
    pages["page" + String(i).padStart(4, "0")] = {
      name: "place-" + i,
      title: "Place " + i,
      pano: pano("p" + i),
    };
  pages.page0003.pano = ""; // only a position
  pages.page0004.pano = null; // cannot be fetched
  let s = site(pages);
  const first = await update(empty, { ...s, today: "2026-11-30", ...quick });
  ok(
    first.changed &&
      first.data.places.length === 28 &&
      first.data.without.join() === "page0003" &&
      first.failed === 1 &&
      first.data.places[0].join("|") === `page0000|${pano("p0")}|Place 0|` &&
      first.data.updated === "2026-11-30",
    "the first import keeps every page with a panorama, without a date added; one page failed",
  );
  ok(
    s.asked.every(
      a =>
        a === SITEMAP_INDEX ||
        /gstatic\.com\/culturalinstitute\/sitemaps/.test(a) ||
        a.startsWith("https://artsandculture.google.com/streetview/"),
    ),
    "only the index, its own sitemap files and Street View pages are asked (not the stray address in the index)",
  );
  ok(
    s.asked.filter(a => a.includes("/streetview/")).length === 30,
    "each page is fetched once, not once per language",
  );

  // ---------- the next month ----------
  pages.page0004.pano = pano("late"); // can be fetched now
  pages.page0100 = { name: "new-place", title: "A *new* [place]", pano: pano("new") };
  delete pages.page0007;
  s = site(pages);
  const second = await update(first.data, { ...s, today: "2026-12-03", ...quick });
  const added = Object.fromEntries(second.data.places.map(p => [p[0], p[3]]));
  ok(
    second.changed &&
      s.asked.filter(a => a.includes("/streetview/")).length === 2 &&
      added.page0100 === "2026-12-03" &&
      added.page0004 === "2026-12-03" &&
      added.page0000 === "" &&
      !("page0007" in added) &&
      second.added.length === 2 &&
      second.removed.map(p => p[0]).join() === "page0007",
    "a later run fetches only new pages, dates them, and drops pages that are gone",
  );
  const summary = summarize(second);
  ok(
    /### Added \(2\)/.test(summary) &&
      summary.includes("`A *new* [place]`") &&
      /### Removed \(1\)/.test(summary) &&
      summary.includes("Place 7"),
    "the summary lists what was added and removed, titles as plain text",
  );
  s = site(pages);
  const third = await update(second.data, { ...s, today: "2027-01-03", ...quick });
  ok(
    !third.changed &&
      third.data.updated === "2026-12-03" &&
      s.asked.filter(a => a.includes("/streetview/")).length === 0,
    "with nothing new, nothing is fetched and the data stays as it is",
  );
  // --all fetches everything again and keeps the dates, unless a page's panorama changed
  pages.page0001.pano = pano("moved");
  s = site(pages);
  const again = await update(second.data, { ...s, today: "2027-02-03", all: true, ...quick });
  const againAdded = Object.fromEntries(again.data.places.map(p => [p[0], p[3]]));
  ok(
    againAdded.page0100 === "2026-12-03" &&
      againAdded.page0001 === "2027-02-03" &&
      againAdded.page0000 === "",
    "--all keeps each date, and dates a page anew when its panorama changed",
  );

  // ---------- when the site cannot be read ----------
  ok(
    /500/.test(
      await throws(() =>
        update(second.data, { ...site(pages, { brokenFile: 5 }), today: "2027-01-03", ...quick }),
      ),
    ),
    "a sitemap file that cannot be read stops the run (its pages would look removed)",
  );
  const few = Object.fromEntries(Object.entries(pages).slice(0, 10));
  ok(
    /the site may have changed/.test(
      await throws(() => update(second.data, { ...site(few), today: "2027-01-03", ...quick })),
    ),
    "far fewer pages than before stop the run",
  );
  const refused = {};
  for (let i = 0; i < 40; i++)
    refused["gone" + String(i).padStart(4, "0")] = { name: "x", title: "x", pano: null };
  ok(
    /in a row could not be fetched/.test(
      await throws(() => update(empty, { ...site(refused), today: "2027-01-03", ...quick })),
    ),
    "pages that fail one after another stop the run",
  );

  // ---------- the data file ----------
  const good = {
    updated: "2026-11-30",
    places: [["page0000", pano("a"), "Title", ""]],
    without: ["page0001"],
  };
  const bad = [
    { ...good, updated: "today" },
    { ...good, places: [["page0000", "short", "Title", ""]] },
    { ...good, places: [["page0000", pano("a"), "<img src=x>", ""]] },
    { ...good, places: [["page0000", pano("a"), "Title", "soon"]] },
    { ...good, places: [...good.places, ...good.places] },
    { ...good, without: ["page0000"] },
    { ...good, places: [["../../x", pano("a"), "Title", ""]] },
    null,
  ];
  ok(
    checkData(good) === good &&
      bad.every(d => {
        try {
          checkData(d);
          return false;
        } catch {
          return true;
        }
      }),
    "a data file is checked: ids, dates, titles without markup, each page once",
  );
  const real = checkData(
    JSON.parse(fs.readFileSync(path.join(__dirname, "../src/data/arts-and-culture.json"), "utf8")),
  );
  ok(
    real.places.length > 3000,
    `src/data/arts-and-culture.json: ${real.places.length} places, from ${real.updated}`,
  );

  console.log(fail ? `${fail} FAILED` : "ALL PASS");
  process.exitCode = fail ? 1 : 0;
})();
