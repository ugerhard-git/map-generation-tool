// Hidden coverage (src/hidden-coverage/): scanning an area and checking links. Google's
// undocumented addresses are simulated here from a small made-up world in one map tile: where panoramas
// are, which of them a click finds, which a tile's list has, and where blue lines are drawn.
const { chromium } = require("./pw.js");
const { SPLIT, HIDDEN_COVERAGE, isSite, serveSite, DIST } = require("./site.js");
const fs = require("fs"),
  path = require("path"),
  zlib = require("zlib");

/* ---------- the made-up world ---------- */
const ZOOM = 17,
  SIZE = 256;
// The tile just south-east of latitude 0, longitude 0: about 1.19 m per pixel.
const TILE = { x: 2 ** (ZOOM - 1), y: 2 ** (ZOOM - 1) };
/* The position of a pixel of the tile. */
function at(px, py) {
  const world = SIZE * 2 ** ZOOM;
  const n = Math.PI * (1 - (2 * (TILE.y * SIZE + py)) / world);
  return {
    lat: (Math.atan(Math.sinh(n)) * 180) / Math.PI,
    lng: ((TILE.x * SIZE + px) / world) * 360 - 180,
  };
}
const id = name => (name + "_".repeat(22)).slice(0, 22);
/* Each panorama: where it is (pixel of the tile), whether a click finds it, whether a blue line is drawn
   at it, whether the tile's list has it, and which panoramas it names as next to it. */
const WORLD = {
  ordinary: { px: 50, py: 50, clickable: true, line: true, listed: true, next: ["lineOne"] },
  listedOnly: {
    px: 200,
    py: 50,
    listed: true,
    next: ["besideListed"],
    place: "<img src=x onerror=window.__hacked=1>",
  },
  // on the same stretch as "listedOnly", but left out of the list, as Google's lists do
  besideListed: { px: 230, py: 50 },
  lineOne: { px: 50, py: 150, line: true, next: ["lineTwo"], source: "scout", date: [2014, 11] },
  lineTwo: { px: 50, py: 200, line: true, next: ["lineOne"], gen1: true, date: [2008, 5] },
  noLine: { px: 200, py: 150, clickable: true, listed: true },
  // an older photo of the place of "ordinary": named by its newer photo's date, so not hidden
  olderPhoto: { px: 120, py: 120, listed: true, date: [2012, 5], newer: "ordinary" },
  // a group no list and no ordinary panorama names: only a link leads there
  linkOne: { px: 200, py: 220, next: ["linkTwo"] },
  linkTwo: { px: 240, py: 220, next: ["linkOne"] },
};
for (const [name, p] of Object.entries(WORLD)) Object.assign(p, { name, id: id(name) }, at(p.px, p.py));
const byId = Object.fromEntries(Object.values(WORLD).map(p => [p.id, p]));
/* A panorama as Google describes it: nested lists, the values at the positions the page reads. */
function describe(p) {
  const others = [p, ...(p.next || []).map(n => WORLD[n]), ...(p.newer ? [WORLD[p.newer]] : [])];
  const msg = [];
  msg[1] = [2, p.id];
  // the size of the photo: Google's first camera (Gen 1) has 3328 × 1664, later ones are larger
  msg[2] = [2, 2, p.gen1 ? [1664, 3328] : [8192, 16384]];
  msg[3] = [p.place ? [p.place, "en"] : null];
  msg[5] = [[]];
  msg[5][0][1] = [[null, null, p.lat, p.lng], [10], [90, 90, 0], null, "GH"];
  msg[5][0][3] = [others.map(o => [[2, o.id], null, [[null, null, o.lat, o.lng]]])];
  if (p.newer) msg[5][0][8] = [[others.length - 1, [2023, 4]]];
  msg[6] = [];
  msg[6][5] = [null, null, p.source || "launch"];
  msg[6][7] = p.date || [2023, 4];
  return msg;
}
const metres = (a, b) =>
  111320 * Math.hypot(a.lat - b.lat, (a.lng - b.lng) * Math.cos((a.lat * Math.PI) / 180));

/* A PNG picture of SIZE × SIZE pixels, transparent except where drawn(x, y) is true (opaque blue). */
function png(drawn) {
  const crcTable = Array.from({ length: 256 }, (x, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let c = 0xffffffff;
    for (const b of body) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE((c ^ 0xffffffff) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(SIZE, 0);
  head.writeUInt32BE(SIZE, 4);
  head.set([8, 6, 0, 0, 0], 8); // 8 bits per value, red green blue alpha
  const rows = Buffer.alloc(SIZE * (SIZE * 4 + 1));
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++)
      if (drawn(x, y)) rows.set([18, 158, 175, 255], y * (SIZE * 4 + 1) + 1 + x * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", zlib.deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
// Blue lines: a few pixels around each panorama that has one, and a short piece with no panorama on it.
const lineTile = png(
  (x, y) =>
    Object.values(WORLD).some(p => p.line && Math.abs(x - p.px) <= 2 && Math.abs(y - p.py) <= 2) ||
    (y >= 29 && y <= 31 && x >= 126 && x <= 140),
);
const emptyTile = png(() => false);

(async () => {
  const b = await chromium.launch();
  let fail = 0;
  const ok = (c, m) => {
    console.log((c ? "PASS " : "FAIL ") + m);
    if (!c) fail++;
  };
  const ctx = await b.newContext({ viewport: { width: 1360, height: 860 }, acceptDownloads: true });
  const p = await ctx.newPage();
  const errors = [],
    hosts = new Set(),
    // what the requests to Google carried besides their address
    told = { referer: 0, cookie: 0, google: 0 };
  let unanswered = "";
  p.on("pageerror", e => errors.push(String(e)));
  p.on("console", m => /Content Security/.test(m.text()) && errors.push(m.text()));
  // Waits of a second or more (the pause before a request is tried again) are cut short.
  await p.addInitScript(() => {
    const st = window.setTimeout;
    window.setTimeout = (f, ms, ...a) => st(f, ms >= 1000 && ms < 10000 ? 20 : ms, ...a);
  });
  const json = (r, data, lead = "") =>
    r.fulfill({
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: lead + JSON.stringify(data),
    });
  await p.route("**/*", r => {
    const u = r.request().url();
    if (isSite(u)) return serveSite(r);
    const url = new URL(u);
    hosts.add(url.host);
    if (/google/.test(url.host)) {
      const headers = r.request().headers();
      told.google++;
      if (headers.referer) told.referer++;
      if (headers.cookie) told.cookie++;
    }
    if (r.request().method() === "OPTIONS")
      return r.fulfill({
        status: 204,
        headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" },
      });
    // the blue lines of a tile
    if (url.host === "maps.googleapis.com" && url.pathname === "/maps/vt") {
      const m = u.match(/!1i(\d+)!2i(\d+)!3i(\d+)/);
      const ours = m && +m[1] === ZOOM && +m[2] === TILE.x && +m[3] === TILE.y;
      return r.fulfill({
        contentType: "image/png",
        headers: { "access-control-allow-origin": "*" },
        body: ours ? lineTile : emptyTile,
      });
    }
    // the list of a tile
    if (url.host === "www.google.com" && url.pathname === "/maps/photometa/ac/v1") {
      const m = u.match(/!1i(\d+)!2i(\d+)!3i17/);
      const ours = m && +m[1] === TILE.x && +m[2] === TILE.y;
      const items = Object.values(WORLD)
        .filter(q => ours && q.listed)
        .map(q => [[[2, q.id], null, [[null, null, q.lat, q.lng]]]]);
      // one entry that is not a panorama, as an answer may hold anything
      return json(r, [null, [null, [...items, "nonsense", [[[2, "short"]]]]]], ")]}'\n");
    }
    if (url.host === "maps.googleapis.com" && url.pathname.endsWith("/GetMetadata")) {
      const asked = JSON.parse(r.request().postData())[2][0][0][1];
      if (asked === unanswered) return r.fulfill({ status: 500, body: "" });
      // an id Google does not have: an answer without a position
      return json(r, [[0], [byId[asked] ? describe(byId[asked]) : [[2], [2, asked]]]]);
    }
    if (url.host === "maps.googleapis.com" && url.pathname.endsWith("/SingleImageSearch")) {
      const [[, , lat, lng], radius] = JSON.parse(r.request().postData())[1];
      const near = Object.values(WORLD)
        .filter(q => q.clickable && metres(q, { lat, lng }) <= radius)
        .sort((x, y) => metres(x, { lat, lng }) - metres(y, { lat, lng }))[0];
      return json(r, near ? [[0], describe(near)] : [[5, "generic", "Search returned no images."]]);
    }
    return r.fulfill({ status: 204, body: "" }); // map tiles
  });
  await p.goto(HIDDEN_COVERAGE);
  await p.waitForFunction(() => map !== null);

  // ---------- the first visit ----------
  ok(
    (await p.isVisible("#help")) &&
      (await p.textContent("#helpTitle")) === "How Hidden coverage works" &&
      (await p.evaluate(() => localStorage.getItem("hidden.welcomed"))) === "true",
    'on the first visit, "How it works" opens by itself',
  );
  await p.click("#helpOk");
  await p.reload();
  await p.waitForFunction(() => map !== null);
  ok(await p.isHidden("#help"), "on the next visit it does not open again");
  ok(
    (await p.$$eval(".other-tool a", as =>
      as.map(a => a.getAttribute("href") + " " + a.textContent).join("; "),
    )) === "../ Map Generation Tool; ../unofficial/ Unofficial; ../distribution/ Distribution" &&
      !/prototype/i.test(await p.textContent(".panel")) &&
      !/prototype/i.test(await p.evaluate(() => document.getElementById("help-how").content.textContent)),
    "the page links to the three other tools, and no longer calls itself a prototype",
  );

  // ---------- the page as a first visitor sees it ----------
  ok(
    (await p.isDisabled("#scan")) &&
      /^No scan area yet\./.test(await p.textContent("#areaHint")) &&
      (await p.textContent("#place")) === "Put the scan area here" &&
      (await p.isHidden("#raise")) &&
      (await p.$$(".area-handle, .area-move")).length === 0,
    "without a scan area, nothing can be scanned, and the page says what to do",
  );
  ok(
    (await p.isDisabled("#download")) && (await p.isHidden("#stop")) && (await p.isHidden("#error")),
    "nothing found yet: no download, no Stop, no error",
  );
  const kindsAtFirst = await p.evaluate(() => ({
    listed: [...document.querySelectorAll("#kinds li")]
      .filter(li => !li.hidden)
      .map(li => li.id.slice(5))
      .join(),
    ticked: [...document.querySelectorAll("#kinds li input")]
      .filter(box => box.checked)
      .map(box => box.closest("li").id.slice(5))
      .join(),
    onMap: Object.keys(KINDS)
      .filter(kind => map.hasLayer(layers[kind]))
      .join(),
    goneShown: getComputedStyle(document.getElementById("kind-gone")).display,
  }));
  ok(
    kindsAtFirst.listed === "listed,link,line,noline,ghost" && kindsAtFirst.goneShown === "none",
    'five kinds are listed; "No longer exists" only once there is one: ' + kindsAtFirst.listed,
  );
  ok(
    kindsAtFirst.ticked === "listed,link,gone" && kindsAtFirst.onMap === "listed,link,gone",
    "at first only the kinds that neither a click nor a blue line leads to are ticked and on the map",
  );
  // The checks below look at every kind on the map: tick the rest, as a visitor would.
  for (const kind of ["line", "noline", "ghost"]) await p.check(`#kind-${kind} input`);
  ok(
    (await p.evaluate(() => localStorage.getItem("hidden.kinds"))) ===
      JSON.stringify({ listed: true, link: true, line: true, noline: true, ghost: true, gone: true }) &&
      (await p.evaluate(() => map.hasLayer(layers.line))),
    "ticking a kind puts it on the map, and the ticks are saved",
  );
  // The steps are about scanning an area; checking known panoramas is in "Expert", closed at first.
  ok(
    (await p.$$eval(".panel .step h2", h =>
      h.map(x => x.textContent.replace(/\s+/g, " ").trim().replace(/ \?$/, "")).join("|"),
    )) === "1Scan an area|2What was found|3Settings" &&
      (await p.evaluate(() => !document.getElementById("expert").open)) &&
      (await p.isHidden("#links")) &&
      (await p.isHidden("#check")) &&
      (await p.evaluate(() => {
        const panel = document.querySelector(".panel");
        return (
          panel.lastElementChild.id === "expert" &&
          document.getElementById("expert").contains(document.getElementById("islandLimit"))
        );
      })),
    '"Expert" is the last section of the panel, closed, with the links, the lists and their limit inside',
  );
  // The setting fields are the other tools' fields: text fields with their unit inside, the same look.
  const fields = await p.evaluate(() => {
    const look = el => {
      const s = getComputedStyle(el);
      return [
        s.borderTopWidth,
        s.borderTopColor,
        s.borderRadius,
        s.paddingTop,
        s.paddingLeft,
        s.fontSize,
        s.backgroundColor,
        el.type,
      ].join();
    };
    return {
      same: Object.keys(SETTINGS).every(
        name => look(document.getElementById(name)) === look(document.getElementById("goTo")),
      ),
      units: Object.keys(SETTINGS)
        .map(name => document.querySelector(`.unit > #${name} + span`)?.textContent)
        .join(),
      wide:
        document.getElementById("spacing").offsetWidth ===
        document.getElementById("goTo").parentElement.offsetWidth,
      numberFields: document.querySelectorAll('input[type="number"]').length,
    };
  });
  await p.click("#expert summary");
  ok(
    (await p.isVisible("#links")) && (await p.isVisible("#check")) && (await p.isVisible("#islandLimit")),
    "a click on its title opens it",
  );
  ok(
    fields.same &&
      fields.units === "m,map tiles,requests,panoramas" &&
      fields.wide &&
      fields.numberFields === 0,
    "the setting fields look like the other tools' fields, each with its unit: " + JSON.stringify(fields),
  );
  const html = fs.readFileSync(path.join(DIST, "hidden-coverage/index.nokey.html"), "utf8");
  const policy = html.match(/Content-Security-Policy" content="([^"]*)"/)[1];
  ok(
    /connect-src https:\/\/maps\.googleapis\.com https:\/\/www\.google\.com;/.test(policy) &&
      /img-src https:\/\/tile\.openstreetmap\.org https:\/\/maps\.googleapis\.com data:;/.test(policy) &&
      /default-src 'none'/.test(policy) &&
      !/unsafe-eval|\*\.googleapis/.test(policy),
    "the policy allows only Google's two hosts and the map tiles",
  );
  ok(!/googleApiKey|maps\/api\/js/.test(html), "the page has no Google key and loads no Google script");

  // ---------- help ----------
  const help = await p.evaluate(() => {
    const topics = [...document.querySelectorAll("template[id^=help-]")].map(t => t.id.slice(5));
    const asked = [
      ...[...document.querySelectorAll("button.help")].map(b => b.dataset.help),
      ...topics.flatMap(t =>
        [...document.getElementById("help-" + t).content.querySelectorAll("[data-help-link]")].map(
          b => b.dataset.helpLink,
        ),
      ),
      "how",
      "limits",
    ];
    return {
      missing: asked.filter(a => !topics.includes(a)),
      unused: topics.filter(t => !asked.includes(t)),
      unlabelled: [...document.querySelectorAll("button.help")].filter(b => !b.getAttribute("aria-label"))
        .length,
      // every number field under Settings has a "?" of its own
      settings: Object.keys(SETTINGS).every(name =>
        document.querySelector(`button.help[data-help="${name}"]`),
      ),
      // the limits the help texts name are the real ones
      numbers: Object.entries(SETTINGS).every(([name, s]) => {
        const text = document.getElementById("help-" + name).content.textContent.replace(/,/g, "");
        return (
          text.includes(String(s.default)) && text.includes(String(s.min)) && text.includes(String(s.max))
        );
      }),
      buttons: document.querySelectorAll("button.help").length,
      limit: document.getElementById("help-links").content.textContent.includes(MAX_IDS.toLocaleString("en")),
    };
  });
  ok(
    help.missing.length === 0 &&
      help.unused.length === 0 &&
      help.unlabelled === 0 &&
      help.buttons === 12 &&
      help.limit,
    "every help button and link has its text, every text is reached, every button is named: " +
      JSON.stringify(help),
  );
  ok(help.settings && help.numbers, "each setting has a help text that names its default and its limits");
  await p.click("#howBtn");
  ok(
    (await p.isVisible("#help")) && (await p.textContent("#helpTitle")) === "How Hidden coverage works",
    '"How it works" opens the overview',
  );
  await p.click('#helpBody [data-help-link="kinds"]');
  ok(
    (await p.textContent("#helpTitle")) === "The kinds of findings" &&
      (await p.$$eval("#helpBody dt", d => d.map(x => x.textContent).join("|"))) ===
        (await p.evaluate(() =>
          Object.values(KINDS)
            .map(k => k.name)
            .join("|"),
        )),
    "a link in the help opens another text; the kinds explained are the kinds listed",
  );
  await p.keyboard.press("Escape");
  ok(await p.isHidden("#help"), "Escape closes the help");
  await p.click('button.help[data-help="spacing"]');
  const helpTitle = await p.textContent("#helpTitle");
  await p.click("#helpOk");
  ok(
    /Check one panorama every/.test(helpTitle) &&
      (await p.isHidden("#help")) &&
      (await p.evaluate(() => document.activeElement.dataset.help)) === "spacing",
    'a "?" opens its text, and OK gives the focus back to it',
  );
  await p.click("#limitsBtn");
  await p.screenshot({ path: path.join(__dirname, "../dist/screens/hidden-coverage-help.png") });
  await p.click("#helpX");

  // ---------- the parts that only compute ----------
  const pure = await p.evaluate(sample => {
    const read = readPano(sample);
    return {
      ids: idsFromText(
        [
          "https://www.google.com/maps/@45.45,-109.63,3a,90y/data=!3m7!1e1!3m5!1skxPk7_vpQXHvj3_usR6sxg!2e0!6shttps:%2F%2Fx%3Fpanoid%3DkxPk7_vpQXHvj3_usR6sxg",
          "https://www.google.com/maps/@?api=1&map_action=pano&pano=19yREjIk6klxS2FjeQ0_FQ&heading=3",
          "https://artsandculture.google.com/streetview/x/abc?sv_lng=1&sv_lat=2&sv_pid=fF7fHmaJOXFkD-uJhwELbQ",
          "  uoTK16wYziY9PlZvLLPNoQ  ",
          "kxPk7_vpQXHvj3_usR6sxg",
          "https://maps.app.goo.gl/taHH5HtJ24bXCwHx8",
          "<script>",
        ].join("\n"),
      ),
      positions: [
        positionFromText("34.0663, -118.6003"),
        positionFromText("https://www.google.com/maps/@12.5323803,99.9614733,7a,75y/data=x"),
        positionFromText("https://www.google.com/maps/place/x/@1,2,3z/data=!3d45.5!4d-109.25"),
        positionFromText("95, 10"),
        positionFromText("somewhere"),
      ],
      kinds: [
        kindOf({ clickable: true, line: true, listed: true }),
        kindOf({ clickable: true, line: false, listed: false }),
        kindOf({ clickable: false, line: true, listed: true }),
        kindOf({ clickable: false, line: false, listed: true }),
        kindOf({ clickable: false, line: false, listed: false }),
      ].join(),
      read,
      hostile: [null, "x", [], [[], [2, {}]], [0, [2, "id"], 0, 0, 0, [[0, [[0, 0, 999, 5]]]]]].map(readPano),
      list: readTileList({ 1: "no list" }).length + readTileList(null).length,
      tile: tileAt(-0.0001, 0.0001),
      tiles: tilesIn({ south: -0.004, west: 0.0001, north: -0.0001, east: 0.004 }).length,
      settings: [cleanSetting("spacing", "5"), cleanSetting("spacing", "abc"), cleanSetting("parallel", 99)],
      distance: Math.round(distance({ lat: 0, lng: 0 }, { lat: 0, lng: 0.001 })),
      durations: [3, 38, 70, 200, 5000, 3600 * 3.2].map(durationText).join("; "),
      rounded: [7, 64, 1234, 98765].map(roundedRequests).join(),
      // 100 tiles, 10 of them read, with 50 cells that hold a listed panorama
      requests: estimateRequests({ tiles: 100, sampled: 10, cells: 50, toRead: 190 }),
      nothingRead: estimateRequests({ tiles: 100, sampled: 0, cells: 0, toRead: 200 }),
      // a cell counts for the tile its centre lies in: two panoramas a few metres apart on either side
      // of a tile's edge share a cell, which one of the two tiles counts
      cells: (() => {
        const edge = positionOfPixel(
          TILE_PIXELS * 2 ** (TILE_ZOOM - 1) + TILE_PIXELS,
          TILE_PIXELS * 2 ** (TILE_ZOOM - 1) + 100,
        );
        const list = [
          { id: "a", lat: edge.lat, lng: edge.lng - 0.00002 },
          { id: "b", lat: edge.lat, lng: edge.lng + 0.00002 },
        ];
        const world = { south: -1, west: -1, north: 1, east: 1 };
        const left = tileAt(edge.lat, edge.lng - 0.0001),
          right = tileAt(edge.lat, edge.lng + 0.0001);
        return [
          cellsOfTile(left, list, world, 200),
          cellsOfTile(right, list, world, 200),
          cellsOfTile(left, list, { ...world, west: 0.5 }, 200) +
            cellsOfTile(right, list, { ...world, west: 0.5 }, 200),
        ].join();
      })(),
      sample: [
        sampleOf([1, 2, 3], 12).join(),
        sampleOf(
          Array.from({ length: 100 }, (x, i) => i),
          4,
        ).join(),
      ],
      pace: (() => {
        const before = localStorage.getItem("hidden.pace");
        localStorage.setItem("hidden.pace", JSON.stringify("<b>"));
        const hostile = savedPace();
        localStorage.setItem("hidden.pace", "120");
        const good = savedPace();
        if (before === null) localStorage.removeItem("hidden.pace");
        else localStorage.setItem("hidden.pace", before);
        return [hostile, good].join();
      })(),
    };
  }, describe(WORLD.olderPhoto));
  ok(
    pure.ids.ids.join() ===
      "kxPk7_vpQXHvj3_usR6sxg,19yREjIk6klxS2FjeQ0_FQ,fF7fHmaJOXFkD-uJhwELbQ,uoTK16wYziY9PlZvLLPNoQ" &&
      pure.ids.unread === 2,
    "ids are read from Google Maps links, Arts & Culture links and bare ids, once each: " +
      JSON.stringify(pure.ids),
  );
  ok(
    pure.positions[0].lat === 34.0663 &&
      pure.positions[1].lng === 99.9614733 &&
      pure.positions[2].lat === 45.5 &&
      pure.positions[3] === null &&
      pure.positions[4] === null,
    "a position is read from coordinates and from links, and refused out of range",
  );
  ok(pure.kinds === "ordinary,noline,line,listed,link", "the three records give the kind: " + pure.kinds);
  ok(
    pure.read.id === WORLD.olderPhoto.id &&
      pure.read.date === "2012-05" &&
      pure.read.newerExists === true &&
      pure.read.otherDates.join() === WORLD.ordinary.id &&
      pure.read.neighbours.length === 0 &&
      pure.read.country === "GH" &&
      pure.read.source === "launch",
    "a description is read: date, country, source, and another photo of the place is not a neighbour",
  );
  ok(
    pure.hostile.every(x => x === null) && pure.list === 0,
    "answers that are not what is expected give nothing",
  );
  ok(
    pure.tile.x === TILE.x && pure.tile.y === TILE.y && pure.tiles === 4,
    "tiles of a position and of an area",
  );
  ok(pure.settings.join() === "10,30,12", "settings are kept within their limits: " + pure.settings);
  ok(pure.distance === 111, "distances in metres");
  ok(
    pure.durations ===
      "a few seconds; about 40 seconds; about a minute; about 3 minutes; about 83 minutes; about 3 hours",
    "times are said in words: " + pure.durations,
  );
  ok(
    pure.rounded === "7,64,1200,99000" &&
      pure.requests === 190 + Math.round(2.1 * 50 * 10) &&
      pure.nothingRead === 200,
    "the estimate scales what the read tiles had to the whole area: " + pure.requests,
  );
  ok(
    ["1,0,0", "0,1,0"].includes(pure.cells),
    "a cell on a tile's edge counts for one of the two tiles, and not at all outside the area: " + pure.cells,
  );
  ok(
    pure.sample[0] === "1,2,3" && pure.sample[1] === "12,37,62,87",
    "few tiles are all read, many are sampled evenly",
  );
  ok(pure.pace === "200,120", "a tampered saved pace falls back to the first guess");

  // ---------- Google Arts & Culture: the list the build put in ----------
  const arts = await p.evaluate(() => ({
    places: ARTS_PLACES.length,
    all: artsIds("").length,
    options: [...document.getElementById("artsSince").options].map(o => o.textContent),
    info: document.getElementById("artsInfo").textContent,
    // made-up lists: months, newest first, and the places from a month on
    months: (() => {
      const keep = ARTS_PLACES.splice(0, ARTS_PLACES.length);
      const id = n => (n + "_".repeat(22)).slice(0, 22);
      ARTS_PLACES.push(
        ["page0001", id("a"), "A", ""],
        ["page0002", id("b"), "B", "2026-12-03"],
        ["page0003", id("c"), "C", "2027-02-05"],
      );
      const months = artsMonths().join();
      ARTS_PLACES.length = 0;
      ARTS_PLACES.push(...keep);
      return months;
    })(),
    since: artsIds("9999-01").length,
    month: monthName("2026-12"),
  }));
  ok(
    arts.places > 3000 &&
      arts.all <= arts.places &&
      arts.options[0] === `All (${arts.all.toLocaleString("en")})`,
    "the Arts & Culture list is in the page: " + arts.options[0] + "; " + arts.info,
  );
  ok(
    arts.months === "2027-02,2026-12" &&
      arts.since === 0 &&
      arts.month === "December 2026" &&
      /^The list is from \d{4}-\d{2}-\d{2}\.$/.test(arts.info),
    "places can be chosen by the month they were first seen",
  );
  await p.fill("#links", "");
  await p.click("#artsAdd");
  ok(
    (await p.inputValue("#links")).split("\n").length === arts.all &&
      /panoramas added to the field/.test(await p.textContent("#artsInfo")),
    '"Add these panoramas" puts the list into the field',
  );
  await p.click("#artsAdd");
  ok((await p.inputValue("#links")).split("\n").length === arts.all, "adding twice adds nothing twice");
  await p.fill("#links", "");
  // one panorama of the made-up world gets a page, as if it were in the list
  await p.evaluate(
    id => artsByPano.set(id, ["artspage01", id, "Museum <b>of</b> Lines", ""]),
    WORLD.lineOne.id,
  );

  // ---------- step 1: scanning an area ----------
  const middle = at(128, 128);
  await p.fill("#goTo", `${middle.lat}, ${middle.lng}`);
  await p.click("#goToButton");
  // "Put the scan area here" places the largest area the settings allow around the middle of the map.
  await p.fill("#maxTiles", "9");
  await p.dispatchEvent("#maxTiles", "change");
  await p.click("#place");
  await p.waitForFunction(() => !document.getElementById("scan").disabled);
  const placed = await p.evaluate(() => ({
    tiles: tilesIn(scanArea).map(t => t.x + "," + t.y),
    shows: map.getBounds().contains(areaCorners(scanArea)),
    handles:
      document.querySelectorAll(".area-handle").length + "," + document.querySelectorAll(".area-move").length,
    saved:
      JSON.stringify(cleanArea(JSON.parse(localStorage.getItem("hidden.area")))) === JSON.stringify(scanArea),
  }));
  ok(
    placed.tiles.length === 9 &&
      placed.tiles[4] === TILE.x + "," + TILE.y &&
      placed.shows &&
      placed.handles === "4,1" &&
      placed.saved &&
      (await p.textContent("#areaHint")) === "The scan area is 9 map tiles." &&
      (await p.textContent("#place")) === "Move the scan area here",
    "the scan area is placed: as many tiles as allowed, around the middle, all of it on the map, with handles: " +
      JSON.stringify(placed.handles),
  );
  // The estimate: made a moment after the map rests, from the tiles of the area.
  await p.waitForFunction(() =>
    /^A scan will make about/.test(document.getElementById("estimate").textContent),
  );
  const estimated = await p.evaluate(() => ({
    ...estimate,
    text: document.getElementById("estimate").textContent,
    made: counts.requests,
  }));
  ok(
    estimated.exact &&
      /^A scan will make about \d+ requests to Google and take a few seconds\.$/.test(estimated.text),
    "before a scan, its requests and time are estimated: " + estimated.text,
  );
  await p.evaluate(() => map.panBy([1, 0], { animate: false }));
  await p.waitForTimeout(1100);
  ok(
    (await p.evaluate(() => counts.requests)) === estimated.made,
    "the same area is not estimated again when the map moves within its tiles",
  );
  await p.click("#scan");
  ok((await p.textContent("#estimate")) === estimated.text, "the estimate stays while the scan runs");
  await p.waitForFunction(
    () => run === null && /found so far/.test(document.getElementById("now").textContent),
  );
  const scanRequests = (await p.evaluate(() => counts.requests)) - estimated.made;
  ok(
    Math.abs(scanRequests - estimated.requests) <= 0.3 * scanRequests,
    `the scan made about as many requests as estimated: ${scanRequests}, estimated ${estimated.requests}`,
  );
  ok(
    (await p.evaluate(() => {
      // a search under way: 400 requests made in 20 s, 30 jobs waiting, 1,000 requests estimated
      run = {
        stopped: false,
        started: Date.now() - 20000,
        requestsAtStart: counts.requests - 400,
        estimate: 1000,
        lastPass: false,
      };
      jobs.push(...Array.from({ length: 30 }, () => async () => {}));
      const scanning = timeLeftText();
      run.estimate = null;
      const links = timeLeftText();
      run.started = Date.now() - 1000;
      const early = timeLeftText();
      // the status line says what the search is doing, and the time left after it
      run.started = Date.now() - 20000;
      run.estimate = 1000;
      const nowBefore = document.getElementById("now").textContent;
      doing("Checking panoramas…");
      paint();
      window.__status =
        document.getElementById("now").textContent +
        "|" +
        document.getElementById("tally").textContent.includes("left");
      document.getElementById("now").textContent = nowBefore;
      jobs.length = 0;
      run = null;
      return [scanning, links, early].join("|");
    })) === "about 30 seconds left|a few seconds left|",
    "while a search runs, the time left is worked out from its pace so far",
  );
  ok(
    (await p.evaluate(() => window.__status)) === "Checking panoramas… About 30 seconds left.|false",
    "the time left is shown in the status line, not among the counters: " +
      (await p.evaluate(() => window.__status)),
  );
  await p.waitForFunction(() =>
    /^A scan will make about/.test(document.getElementById("estimate").textContent),
  );
  ok(
    (await p.evaluate(() => estimate.requests)) < estimated.requests,
    "after the scan, the estimate for the same area is lower: its tiles are kept",
  );
  const numbers = () =>
    p.evaluate(() => Object.fromEntries(Object.keys(KINDS).map(k => [k, found[k].length])));
  const afterScan = await numbers();
  ok(
    JSON.stringify(afterScan) ===
      JSON.stringify({ listed: 2, link: 0, line: 2, noline: 1, ghost: 1, gone: 0 }),
    "the scan files each panorama under its kind: " + JSON.stringify(afterScan),
  );
  ok(
    (await p.evaluate(() =>
      found.line
        .map(f => f.id)
        .sort()
        .join(),
    )) === [WORLD.lineOne.id, WORLD.lineTwo.id].sort().join(),
    "panoramas no list has are found through the panoramas next to them",
  );
  ok(
    (await p.evaluate(() => counts.checked + "," + counts.ordinary + "," + counts.failed)) === "7,2,0",
    "an older photo of a place with a newer one counts as ordinary",
  );
  ok(
    /4 hidden panoramas found so far\./.test(await p.textContent("#now")) &&
      (await p.textContent("#count")) === "5" &&
      (await p.textContent("#count-line")) === "2",
    "the numbers are shown: " + (await p.textContent("#now")),
  );
  // The counters at the bottom: pieces that do not break, each number in a box that never gets narrower
  // during a search, so the line does not jitter or wrap back and forth.
  const steady = await p.evaluate(() => {
    const pieces = () => [...document.querySelectorAll("#tally span")];
    const widthOf = label =>
      pieces()
        .find(x => x.textContent.endsWith(label))
        .querySelector("b").style.minWidth;
    const real = counts.requests;
    const before = widthOf("requests");
    counts.requests = 1234567;
    paint();
    const grown = widthOf("requests");
    counts.requests = 5;
    paint();
    const kept = widthOf("requests");
    counts.requests = real;
    paint();
    return {
      labels: pieces()
        .map(x => x.textContent.replace(/^[\d, of]+ /, ""))
        .join("|"),
      nowrap: pieces().every(x => getComputedStyle(x).whiteSpace === "nowrap"),
      text: document.getElementById("tally").textContent,
      before,
      grown,
      kept,
    };
  });
  ok(
    steady.labels === "map tiles|panoramas checked|requests" &&
      steady.nowrap &&
      !steady.text.includes("·") &&
      steady.grown === "9ch" &&
      steady.kept === "9ch" &&
      parseInt(steady.before) < 9,
    "the counters are steady pieces; a number keeps the room it has needed: " + JSON.stringify(steady),
  );
  // The line under "What was found" is steady in the same way.
  const checkedLine = await p.evaluate(() => {
    const el = document.getElementById("ordinary");
    const widths = () => [...el.querySelectorAll("b")].map(b => b.style.minWidth).join();
    const real = counts.checked;
    const text = el.textContent;
    counts.checked = 1234567;
    paint();
    const grown = widths();
    counts.checked = real;
    paint();
    return {
      text,
      grown,
      kept: widths(),
      after: el.textContent,
      nowrap: [...el.querySelectorAll("span")].every(x => getComputedStyle(x).whiteSpace === "nowrap"),
      even: getComputedStyle(el.querySelector("b")).fontVariantNumeric,
    };
  });
  ok(
    checkedLine.text === "7 panoramas checked, 2 of them ordinary." &&
      checkedLine.after === checkedLine.text &&
      checkedLine.grown === "7.6ch,1ch" &&
      checkedLine.kept === "7.6ch,1ch" &&
      checkedLine.nowrap &&
      checkedLine.even === "tabular-nums",
    "the line under the kinds is steady too: " + JSON.stringify(checkedLine),
  );
  // Text from Google goes onto the page as text.
  ok(
    (await p.evaluate(() => found.listed.map(f => f.id).join())).includes(WORLD.besideListed.id),
    "a hidden panorama beside a listed one is filed as listed too, though the list leaves it out",
  );
  await p.evaluate(() =>
    layers.listed
      .getLayers()
      .find(l => l.getPopup().getContent().textContent.includes("<img"))
      .openPopup(),
  );
  ok(
    (await p.textContent(".leaflet-popup .pop")).includes("<img src=x") &&
      (await p.$(".leaflet-popup img")) === null &&
      (await p.evaluate(() => window.__hacked)) === undefined,
    "a place name from Google is shown as text, never run",
  );
  ok(
    (await p.getAttribute(".leaflet-popup a.sv", "href")) ===
      `https://www.google.com/maps/@?api=1&map_action=pano&pano=${WORLD.listedOnly.id}&heading=90`,
    "the popup links to the panorama by its id",
  );
  await p.evaluate(() => map.closePopup());
  await p.waitForFunction(() => document.querySelectorAll(".leaflet-popup").length === 0);
  await p.evaluate(
    id =>
      layers.line
        .getLayers()
        .find(l => l.getPopup().getContent().textContent.includes(id))
        .openPopup(),
    WORLD.lineOne.id,
  );
  ok(
    (await p.textContent(".leaflet-popup .pop")).includes("Arts & Culture: Museum <b>of</b> Lines") &&
      (await p.$(".leaflet-popup .pop b b")) === null &&
      (await p.getAttribute(".leaflet-popup a.arts", "href")) ===
        "https://artsandculture.google.com/streetview/artspage01",
    "a finding from the Arts & Culture list shows its page's title as text, and a link to the page",
  );
  await p.screenshot({ path: path.join(__dirname, "../dist/screens/hidden-coverage.png") });

  // ---------- the map file ----------
  const [d] = await Promise.all([p.waitForEvent("download"), p.click("#download")]);
  const file = JSON.parse(fs.readFileSync(await d.path(), "utf8"));
  const line = file.customCoordinates.find(c => c.panoId === WORLD.lineOne.id);
  ok(
    d.suggestedFilename() === "hidden-coverage.json" &&
      file.customCoordinates.length === 5 &&
      line.countryCode === "GH" &&
      line.extra.tags.join("|") === "Blue line, not clickable|2014|Source: scout|Arts & Culture",
    "the map file holds the panoramas with their kind, year and source as tags: " + JSON.stringify(line),
  );
  await p.uncheck("#kinds li:nth-child(3) input");
  ok(
    (await p.textContent("#count")) === "3" &&
      (await p.evaluate(() => JSON.parse(exportJson()).customCoordinates.length)) === 3 &&
      (await p.evaluate(() => map.hasLayer(layers.line))) === false,
    "an unticked kind is left off the map and out of the map file",
  );
  await p.check("#kinds li:nth-child(3) input");

  // ---------- the scan area: moving and resizing ----------
  /* Drags the element at a selector by a number of pixels, as a visitor would with the mouse. */
  const drag = async (selector, dx, dy) => {
    const box = await p.locator(selector).boundingBox();
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2;
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
    await p.mouse.move(x + dx, y + dy, { steps: 4 });
    // The map library moves a dragged handle once per screen frame, and drops the last move if the mouse
    // is let go before that frame: wait for it, as a hand would.
    await p.waitForTimeout(80);
    await p.mouse.up();
  };
  // A popup left open by the checks above could lie over the spots dragged here (its size depends on
  // the machine's fonts), so it is closed first.
  await p.evaluate(() => map.closePopup());
  await p.waitForFunction(() => document.querySelectorAll(".leaflet-popup").length === 0);
  const areaNow = () => p.evaluate(() => ({ ...scanArea, tiles: tileCount(scanArea) }));
  const before = await areaNow();
  await drag(".area-move", 40, 0);
  const moved = await areaNow();
  ok(
    moved.west > before.west &&
      Math.abs(moved.east - moved.west - (before.east - before.west)) < 1e-9 &&
      Math.abs(moved.north - before.north) < 1e-5 &&
      (await p.evaluate(() => JSON.parse(localStorage.getItem("hidden.area")).west)) === moved.west,
    "the handle in the middle moves the scan area, keeping its size; the new place is saved",
  );
  // with a mouse, the area itself can be dragged too (a spot inside it, away from the handles)
  const inside = await p.evaluate(() => {
    const point = map.latLngToContainerPoint([
      scanArea.north - (scanArea.north - scanArea.south) / 4,
      (scanArea.west + scanArea.east) / 2,
    ]);
    const box = map.getContainer().getBoundingClientRect();
    return { x: box.x + point.x, y: box.y + point.y };
  });
  await p.mouse.move(inside.x, inside.y);
  await p.mouse.down();
  await p.mouse.move(inside.x - 20, inside.y, { steps: 4 });
  await p.mouse.move(inside.x - 40, inside.y, { steps: 4 });
  await p.mouse.up();
  const back = await areaNow();
  // 40 pixels to the left, from where the handle had left it
  const degreesPerPixel = await p.evaluate(() => 360 / (256 * 2 ** map.getZoom()));
  ok(
    Math.abs(moved.west - back.west - 40 * degreesPerPixel) < 2 * degreesPerPixel &&
      Math.abs(back.east - back.west - (before.east - before.west)) < 1e-9 &&
      (await p.evaluate(() => map.dragging.enabled())),
    "dragging the area itself moves it too, and the map can be dragged again afterwards: " +
      JSON.stringify({ before: before.west, moved: moved.west, back: back.west, degreesPerPixel }),
  );
  // letting go of the mouse outside the map ends the drag as well (the page hears it, not only the map)
  const inside2 = { x: inside.x - 40, y: inside.y };
  await p.mouse.move(inside2.x, inside2.y);
  await p.mouse.down();
  await p.mouse.move(inside2.x + 6, inside2.y, { steps: 2 });
  await p.evaluate(
    at =>
      document
        .querySelector(".panel")
        .dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: at.x, clientY: at.y })),
    inside2,
  );
  const letGo = await areaNow();
  await p.mouse.move(inside2.x + 60, inside2.y, { steps: 3 });
  await p.mouse.up();
  ok(
    (await areaNow()).west === letGo.west && (await p.evaluate(() => map.dragging.enabled())),
    "letting go outside the map ends the drag: the area no longer follows the mouse",
  );
  // a corner resizes it; the opposite corner stays
  await drag(".area-handle >> nth=2", -60, -60);
  const smaller = await areaNow();
  ok(
    smaller.east < back.east &&
      smaller.south > back.south &&
      smaller.west === back.west &&
      smaller.north === back.north,
    "a corner handle resizes the scan area, the opposite corner stays",
  );
  // larger than the settings allow: the numbers for that size, and the offer to allow it and scan
  await drag(".area-handle >> nth=2", 260, 200);
  await p.waitForFunction(() =>
    /^A scan would make about/.test(document.getElementById("estimate").textContent),
  );
  const large = await areaNow();
  const offer = await p.textContent("#raise");
  ok(
    large.tiles > 9 &&
      (await p.textContent("#areaHint")) ===
        `The scan area is ${large.tiles} map tiles, more than the 9 the settings allow.` &&
      offer === `Allow ${large.tiles} map tiles and scan` &&
      (await p.isVisible("#raise")) &&
      (await p.isHidden("#scan")) &&
      (await p.evaluate(() => areaDrawing.rectangle.options.color)) === "#b36b00",
    "an area larger than allowed shows its size and its estimate, and offers to allow it: " + offer,
  );
  await p.click("#raise");
  await p.waitForFunction(
    () => run === null && /found so far/.test(document.getElementById("now").textContent),
  );
  ok(
    (await p.inputValue("#maxTiles")) === String(large.tiles) &&
      (await p.evaluate(() => localStorage.getItem("hidden.maxTiles"))) === String(large.tiles) &&
      (await p.isVisible("#scan")) &&
      (await p.isHidden("#raise")) &&
      (await p.evaluate(() => counts.tiles)) >= 9 + large.tiles &&
      (await p.evaluate(() => areaDrawing.rectangle.options.color)) === "#14213d",
    "accepting raises the limit to that size and scans the area",
  );
  const pureArea = await p.evaluate(() => ({
    largest: [150, 1, 9, 5000].map(most => tileCount(largestArea({ lat: 48.2, lng: 16.37 }, most))).join(),
    edge: tileCount(largestArea({ lat: 84.9, lng: 179.99 }, 150)),
    hostile: [
      null,
      {},
      { south: "1", west: 2, north: 3, east: 4 },
      { south: 1, west: 2, north: 1, east: 4 },
      { south: 0, west: 0, north: 1, east: 999 },
    ]
      .map(cleanArea)
      .filter(Boolean).length,
    swapped: JSON.stringify(cleanArea({ south: 3, west: 4, north: 1, east: 2 })),
    kept: JSON.stringify(movedArea({ south: 80, west: 170, north: 84, east: 179 }, 10, 10)),
  }));
  ok(
    pureArea.largest === "144,1,9,4900" && pureArea.edge === 144,
    "the largest area is a square of whole tiles within the limit, also at the edge of the map: " +
      pureArea.largest,
  );
  ok(
    pureArea.hostile === 0 &&
      pureArea.swapped === JSON.stringify({ south: 1, north: 3, west: 2, east: 4 }) &&
      pureArea.kept === JSON.stringify({ south: 81, north: 85, west: 171, east: 180 }),
    "an area that is no area is refused, corners are put in order, and a moved area stays on the map",
  );

  // ---------- expert: checking links ----------
  await p.click("#clear");
  ok((await p.textContent("#count")) === "0" && (await p.isDisabled("#clear")), "Clear empties the results");
  unanswered = id("noAnswer");
  await p.fill(
    "#links",
    [
      `https://www.google.com/maps/@1,2,3a,75y/data=!3m7!1e1!3m5!1s${WORLD.linkOne.id}!2e0!7i13312!8i6656`,
      id("deleted"),
      unanswered,
      "https://maps.app.goo.gl/7pwgAVRLKrpSJCba7",
    ].join("\n"),
  );
  await p.click("#check");
  await p.waitForFunction(
    () => run === null && /found so far/.test(document.getElementById("now").textContent),
  );
  const afterLinks = await numbers();
  ok(
    afterLinks.link === 2 &&
      afterLinks.gone === 1 &&
      afterLinks.listed + afterLinks.line + afterLinks.noline === 0,
    "a link uncovers its group, and a deleted panorama is reported: " + JSON.stringify(afterLinks),
  );
  ok(
    (await p.isVisible("#kind-gone")) && (await p.textContent("#count-gone")) === "1",
    '"No longer exists" is listed now that there is one',
  );
  ok(
    (await p.evaluate(() => counts.failed)) === 1 &&
      /1 could not be checked/.test(await p.textContent("#tally")),
    "a request without an answer is counted, not read as a deleted panorama",
  );
  ok(
    /1 line has no panorama id/.test(await p.textContent("#error")),
    "a line without an id is named: " + (await p.textContent("#error")),
  );
  unanswered = "";

  // A map file is checked straight from the file, location by location.
  await p.click("#clear");
  await p.fill("#links", "");
  ok(await p.isHidden("#checkMap"), '"Check this map" shows only once a file is chosen');
  await p.setInputFiles("#mapFile", {
    name: "my map.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        name: "x",
        customCoordinates: [
          // a hidden panorama, with the location's own position, view and tags
          {
            lat: 1.5,
            lng: 2.5,
            heading: 123,
            pitch: -5,
            zoom: 1.2,
            panoId: WORLD.linkOne.id,
            extra: { tags: ["Mine", "<b>Museum</b>", 7] },
          },
          { lat: 1, lng: 2, panoId: WORLD.linkOne.id }, // the same panorama again
          { lat: 1, lng: 2, panoId: WORLD.ordinary.id },
          { lat: 1, lng: 2, panoId: "CAoSLEFGMVFpcE9BQWdOUVpQS0oyTVFyaFZnUFh5bG1TV3JW" }, // a photosphere
          { lat: 1, lng: 2, panoId: id("deleted") },
          // without an id: looked up by position, here at a panorama a click opens but no line shows
          { lat: WORLD.noLine.lat, lng: WORLD.noLine.lng, heading: 45, extra: { tags: ["By position"] } },
          { lat: 10, lng: 20 }, // without an id, and nothing near
          { lat: "north", lng: 2, panoId: WORLD.lineOne.id }, // no position: not a location
          "nonsense",
        ],
      }),
    ),
  });
  await p.waitForFunction(() => document.getElementById("mapFileInfo").textContent !== "");
  ok(
    (await p.textContent("#mapFileInfo")) ===
      "my map.json: 7 locations, 2 of them without a panorama id (looked up by position)." &&
      (await p.inputValue("#links")) === "" &&
      (await p.isVisible("#checkMap")),
    "choosing a map file reads its locations and leaves the field for links alone: " +
      (await p.textContent("#mapFileInfo")),
  );
  await p.uncheck("#around");
  await p.click("#checkMap");
  await p.waitForFunction(
    () => run === null && /found so far/.test(document.getElementById("now").textContent),
  );
  const fromFile = await p.evaluate(() => ({
    kinds: Object.fromEntries(Object.keys(KINDS).map(k => [k, found[k].length])),
    counts: [counts.checked, counts.ordinary, counts.unofficial, counts.failed].join(),
    file: JSON.parse(exportJson([...found.link, ...found.noline])).customCoordinates,
    info: document.getElementById("mapFileInfo").textContent,
  }));
  ok(
    JSON.stringify(fromFile.kinds) ===
      JSON.stringify({ listed: 0, link: 1, line: 0, noline: 1, ghost: 0, gone: 1 }) &&
      fromFile.counts === "3,1,1,0" &&
      (await p.evaluate(() => localStorage.getItem("hidden.around"))) === "false",
    "each location is checked once by its panorama; a photosphere is only counted, a deleted one reported: " +
      JSON.stringify(fromFile.kinds) +
      " " +
      fromFile.counts,
  );
  ok(
    / 1 location has no panorama within 50 m\.$/.test(fromFile.info) &&
      fromFile.file[1].panoId === WORLD.noLine.id &&
      fromFile.file[1].heading === 45 &&
      fromFile.file[1].extra.tags.join("|") === "By position|Clickable, no blue line|2023|Source: launch",
    "a location without an id is looked up by its position: " + fromFile.info,
  );
  ok(
    JSON.stringify(fromFile.file[0]) ===
      JSON.stringify({
        lat: 1.5,
        lng: 2.5,
        heading: 123,
        pitch: -5,
        zoom: 1.2,
        panoId: WORLD.linkOne.id,
        countryCode: "GH",
        extra: { tags: ["Mine", "<b>Museum</b>", "Direct link only", "2023", "Source: launch"] },
      }),
    "in the map file a hidden location keeps its own position, view and tags, with the finding's tags added: " +
      JSON.stringify(fromFile.file[0]),
  );
  await p.check("#around");
  await p.setInputFiles("#mapFile", {
    name: "x.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  });
  await p.waitForFunction(() => !document.getElementById("error").hidden);
  ok(/could not be read/.test(await p.textContent("#error")), "a file that is no map file is refused");

  // ---------- Gen 1 ----------
  // "lineTwo" is a photo of Google's first camera, on a blue line and not clickable. Unticked (as at
  // first), it is reported, marked as Gen 1.
  ok(
    !(await p.isChecked("#ignoreGen1")) &&
      (await p.evaluate(() => document.querySelector("#stepSettings #ignoreGen1") !== null)),
    '"Ignore Gen 1 coverage" is under Settings, unticked at first',
  );
  const checkOne = async panoId => {
    if (await p.isEnabled("#clear")) await p.click("#clear");
    await p.fill("#links", panoId);
    await p.uncheck("#around");
    await p.click("#check");
    await p.waitForFunction(
      () => run === null && /found so far/.test(document.getElementById("now").textContent),
    );
    return p.evaluate(() => ({
      line: found.line.length,
      tags: found.line.length
        ? JSON.parse(exportJson(found.line)).customCoordinates[0].extra.tags.join("|")
        : "",
      popup: found.line.length ? layers.line.getLayers()[0].getPopup().getContent().textContent : "",
      counts: [counts.checked, counts.gen1].join(),
      tally: document.getElementById("tally").textContent,
      requests: counts.requests,
    }));
  };
  const reported = await checkOne(WORLD.lineTwo.id);
  ok(
    reported.line === 1 &&
      reported.tags === "Blue line, not clickable|2008|Source: launch|Gen 1" &&
      reported.popup.includes("Photo from 2008-05 (Gen 1 camera)") &&
      reported.counts === "1,0",
    "a Gen 1 panorama is reported and marked: " + reported.tags,
  );
  await p.check("#ignoreGen1");
  const ignored = await checkOne(WORLD.lineTwo.id);
  ok(
    ignored.line === 0 &&
      ignored.counts === "0,1" &&
      /1 Gen 1 left out/.test(ignored.tally) &&
      ignored.requests === 1 &&
      (await p.isEnabled("#clear")) &&
      (await p.evaluate(() => localStorage.getItem("hidden.ignoreGen1"))) === "true",
    "with the option ticked it is left out and counted, and nothing more is asked about it: " + ignored.tally,
  );
  const later = await checkOne(WORLD.lineOne.id);
  ok(later.line === 1 && later.counts === "1,0", "panoramas of later cameras are reported as before");
  ok(
    (await p.evaluate(() =>
      [1664, 3328, 3329, 6656, 8192, 0, "1664", undefined]
        .map(height => {
          const msg = [0, [2, "a".repeat(22)], [2, 2, [height, 1]], 0, 0, [[0, [[0, 0, 1, 2]]]]];
          return readPano(msg).gen1 ? 1 : 0;
        })
        .join(""),
    )) === "11000000",
    "Gen 1 is told by the height of the photo: up to 3328",
  );
  await p.uncheck("#ignoreGen1");

  await p.fill("#links", "nothing here");
  await p.click("#check");
  ok(/No panorama id found/.test(await p.textContent("#error")), "text without any id starts nothing");

  // ---------- saved settings ----------
  await p.fill("#maxTiles", "2500");
  await p.dispatchEvent("#maxTiles", "change");
  const shown = await p.inputValue("#maxTiles");
  await p.fill("#maxTiles", "1 200");
  await p.dispatchEvent("#maxTiles", "change");
  ok(
    shown === "2,500" &&
      (await p.inputValue("#maxTiles")) === "1,200" &&
      (await p.evaluate(() => localStorage.getItem("hidden.maxTiles") + "," + setting("maxTiles"))) ===
        "1200,1200",
    "numbers are shown with thousands separators, and read with or without them",
  );
  await p.fill("#maxTiles", "150");
  await p.dispatchEvent("#maxTiles", "change");
  await p.fill("#spacing", "5");
  await p.dispatchEvent("#spacing", "change");
  ok(
    (await p.inputValue("#spacing")) === "10" &&
      (await p.evaluate(() => localStorage.getItem("hidden.spacing"))) === "10",
    "a setting out of range is corrected and saved",
  );
  await p.evaluate(() => {
    // the map may still be moving to what the links led to, and would save its view over the test's
    map.off("moveend");
    localStorage.setItem("hidden.view", JSON.stringify({ lat: "<b>", lng: 1e9, zoom: {} }));
    localStorage.setItem("hidden.parallel", JSON.stringify("<script>"));
  });
  const savedArea = await p.evaluate(() => JSON.stringify(scanArea));
  await p.reload();
  await p.waitForFunction(() => map !== null);
  ok(
    (await p.inputValue("#parallel")) === "4" &&
      (await p.inputValue("#spacing")) === "10" &&
      (await p.evaluate(() => map.getZoom())) === 2,
    "tampered saved values fall back to the defaults; good ones are kept",
  );
  ok(
    (await p.evaluate(() => JSON.stringify(scanArea))) === savedArea &&
      (await p.$$(".area-handle")).length === 4 &&
      /^The scan area is \d+ map tiles\.$/.test(await p.textContent("#areaHint")),
    "the scan area is there again on the next visit",
  );
  // the ticks of the kinds are kept too: all were ticked above; untick one
  ok(
    (await p.isHidden("#kind-gone")) &&
      (await p.isChecked("#kind-line input")) &&
      (await p.isChecked("#kind-ghost input")),
    'the ticks are there again on the next visit; "No longer exists" is off the list again',
  );
  await p.uncheck("#kind-ghost input");
  await p.reload();
  await p.waitForFunction(() => map !== null);
  ok(
    !(await p.isChecked("#kind-ghost input")) &&
      (await p.isChecked("#kind-line input")) &&
      !(await p.evaluate(() => map.hasLayer(layers.ghost))),
    "an unticked kind stays unticked and off the map",
  );
  await p.evaluate(() => {
    localStorage.setItem("hidden.area", JSON.stringify({ south: "<img>", north: 1 }));
    localStorage.setItem(
      "hidden.kinds",
      JSON.stringify({ line: "<b>", listed: 0, ghost: "true", nonsense: true }),
    );
  });
  await p.reload();
  await p.waitForFunction(() => map !== null);
  ok(
    (await p.$$eval("#kinds li input", boxes =>
      boxes
        .filter(b => b.checked)
        .map(b => b.closest("li").id.slice(5))
        .join(),
    )) === "listed,link,gone",
    "tampered saved ticks fall back to the first ones",
  );
  ok(
    (await p.evaluate(() => scanArea)) === null && /^No scan area yet/.test(await p.textContent("#areaHint")),
    "a tampered saved area is left out",
  );

  // ---------- security ----------
  ok(
    told.google > 100 && told.referer === 0 && told.cookie === 0,
    `the ${told.google} requests to Google carried no cookies and did not name the page they came from`,
  );
  const scriptSrc = /script-src ([^;]*)/.exec(policy)[1].trim();
  ok(
    // (in the split build the scripts are files of the site itself)
    (SPLIT ? scriptSrc === "'self'" : /^('sha256-[A-Za-z0-9+/=]+'\s?){3}$/.test(scriptSrc)) &&
      /base-uri 'none'/.test(policy) &&
      /form-action 'none'/.test(policy) &&
      /object-src 'none'/.test(policy) &&
      !/connect-src[^;]*'self'/.test(policy),
    "the policy runs only the page's own scripts, and locks base address, forms and plugins",
  );
  ok(
    (await p.evaluate(
      () =>
        [...document.querySelectorAll("*")].filter(
          el =>
            [...el.attributes].some(a => /^on/i.test(a.name)) ||
            /^\s*javascript:/i.test(el.getAttribute("href") || ""),
        ).length,
    )) === 0,
    "no element has an inline event handler or a javascript: address",
  );
  ok(
    await p.evaluate(() => {
      drawFinding({ kind: "link", id: "x".repeat(22), lat: 1, lng: 1, artsPage: "page0001", artsTitle: "t" });
      const made = layers.link.getLayers().pop();
      const links = [...made.getPopup().getContent().querySelectorAll("a")];
      made.remove();
      return (
        links.length === 2 &&
        links.every(
          a =>
            a.rel === "noopener noreferrer" &&
            /^https:\/\/(www\.google\.com|artsandculture\.google\.com)\//.test(a.href),
        )
      );
    }),
    "links that open another site give it no handle on this page and do not name it",
  );
  // A very long list of ids is cut at the limit, quickly, instead of freezing the page.
  const many = await p.evaluate(() => {
    const id = n => ("p" + n).padEnd(22, "_");
    const start = performance.now();
    const text = idsFromText(Array.from({ length: 300000 }, (x, n) => id(n % 150000)).join("\n"));
    const file = locationsFromMapFile(
      JSON.stringify({
        customCoordinates: Array.from({ length: 60000 }, (x, n) => ({ lat: 1, lng: 2, panoId: id(n) })),
      }),
    );
    return {
      text: text.ids.length,
      file: file.locations.length,
      over: file.over,
      ms: performance.now() - start,
      around: MOST_AROUND,
      most: MAX_IDS,
    };
  });
  ok(
    many.text === many.most &&
      many.file === many.most &&
      many.over === 40000 &&
      many.ms < 4000 &&
      many.around === 200000,
    `a huge list of ids is cut at ${many.most}, in ${Math.round(many.ms)} ms`,
  );
  ok(
    (await p.evaluate(() =>
      [
        [0, [2, "a".repeat(22)], 0, 0, 0, [[0, [[0, 0, 1, 2]]]]],
        [0, [2, "<img src=x onerror=alert(1)>"], 0, 0, 0, [[0, [[0, 0, 1, 2]]]]],
        [0, [2, "a".repeat(500)], 0, 0, 0, [[0, [[0, 0, 1, 2]]]]],
      ]
        .map(msg => readPano(msg) !== null)
        .join(),
    )) === "true,false,false",
    "a panorama whose id is not an id is not read at all",
  );
  // Inside another site's page, only the notice shows.
  const outer = await ctx.newPage();
  await outer.route("**/*", r => {
    const u = r.request().url();
    if (isSite(u)) return serveSite(r);
    if (u.startsWith("https://other.example/"))
      return r.fulfill({
        contentType: "text/html",
        body: `<iframe src="${HIDDEN_COVERAGE}" width="900" height="700"></iframe>`,
      });
    return r.fulfill({ status: 204, body: "" });
  });
  await outer.goto("https://other.example/");
  const framed = outer.frames().find(f => f.url() === HIDDEN_COVERAGE);
  await framed.waitForSelector("#framed:not([hidden])");
  ok(
    (await framed.isHidden(".app")) && (await framed.evaluate(() => map === null && FRAMED === true)),
    "in a frame of another site, the app stays hidden and only the notice shows",
  );
  await outer.close();

  const allowed = ["tile.openstreetmap.org", "maps.googleapis.com", "www.google.com"];
  ok(
    [...hosts].every(h => allowed.includes(h)),
    "the page talked only to the map tiles and Google's two hosts: " + [...hosts].join(", "),
  );
  ok(errors.length === 0, "no page errors or blocked requests " + errors.join(" | "));

  await b.close();
  console.log(fail ? `${fail} FAILED` : "ALL PASS");
  process.exitCode = fail ? 1 : 0;
})();
