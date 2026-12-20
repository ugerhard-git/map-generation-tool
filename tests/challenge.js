// Challenge Helper, the fifth tool (src/challenge-helper/): a map file in, its tags to choose from (without
// country names and "used"), and a random selection of its locations for a GeoGuessr challenge out, as a challenge map and as the map with "used" tags. The page
// has no Google and no server: only the map's pictures are asked for, and answered here with an empty one.
const { chromium } = require("./pw.js");
const { CHALLENGE_HELPER, isSite, serveSite, SPLIT, DIST } = require("./site.js");
const fs = require("fs"),
  path = require("path");

/* ---------- the made-up map ---------- */
const HOSTILE = "<img src=x onerror=window.__hacked=1>";
let pano = 0;
/* One location as map-making.app exports it. */
const spot = (countryCode, lat, lng, tags, more = {}) => ({
  lat,
  lng,
  heading: 123.4,
  pitch: -5,
  zoom: 1,
  panoId: "pano" + pano++,
  countryCode,
  stateCode: null,
  extra: { tags, panoDate: "2023-04" },
  ...more,
});
/* `n` locations of one country, a little apart. */
const spots = (n, countryCode, lat, lng, tags) =>
  Array.from({ length: n }, (x, i) => spot(countryCode, lat + i * 0.01, lng + i * 0.01, tags));
const LOCATIONS = [
  // Mostly Europe, so a plain random draw often lands on fewer than three continents
  ...spots(6, "DE", 51, 10, ["10s", "Germany"]),
  ...spots(5, "FR", 47, 2, ["10s"]),
  ...spots(4, "ES", 40, -3, ["10s"]),
  ...spots(3, "IT", 43, 12, ["10s"]),
  ...spots(2, "PL", 52, 19, ["10s"]),
  ...spots(2, "GB", 53, -1.5, ["10s"]),
  spot("SE", 60, 15, ["10s"]),
  spot("NO", 61, 9, ["10s"]),
  ...spots(2, "JP", 36, 138, ["10s", "Gen 4"]),
  spot("TH", 15, 101, ["10s"]),
  spot("IN", 22, 78, ["10s"]),
  spot("ID", -7, 110, ["10s"]),
  spot("ZA", -30, 24, [" 10S "]), // capitals and spaces around a tag do not matter
  spot("GH", 7.5, -1.2, ["10s"]),
  spot("CL", -33, -71, ["10s"]),
  spot("MX", 23, -102, ["10s"]),
  spot("CA", 53, -113, ["10s"]),
  spot("PE", -12, -76, ["10s"]),
  // no country code: found from the position (New Zealand, Oceania)
  spot(undefined, -41.3, 174.8, ["10s"]),
  // used before: never selected
  spot("KE", -1, 37, ["10s", "used"]),
  spot("AU", -25, 134, ["10s", "Used"]),
  // the 40s locations: two continents only; a location coded US in Puerto Rico counts as Puerto Rico
  ...spots(3, "US", 39, -98, ["40s", "USA"]), // "USA": the country tag the other tools give
  spot("US", 18.2, -66.5, ["40s"]),
  spot("BR", -10, -52, ["40s"]),
  // text that must never be run: as a country code, a tag and a panorama id
  spot(HOSTILE, 48.2, 16.4, ["10s", HOSTILE], { panoId: '"><script>window.__hacked=1</script>' }),
  // left as they are: no valid position, no tags, tags that are not a list
  { lat: "north", lng: 3, extra: { tags: ["10s"] } },
  { lat: 50, lng: 4.5, countryCode: "BE" },
  { lat: 52.2, lng: 5.3, countryCode: "NL", extra: { tags: "10s" } },
];
const FREE_10S = 36 + 1; // the 36 above with their country code or position, and the one with the hostile code
const mapFile = (name, content) => ({
  name,
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(content)),
});
/* The tags of a location of a file, lower case. */
const tagsOf = item => (item.extra && Array.isArray(item.extra.tags) ? item.extra.tags : []);
const hasTag = (item, tag) => tagsOf(item).some(t => typeof t === "string" && t.trim().toLowerCase() === tag);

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
    outside = new Set();
  p.on("pageerror", e => errors.push(String(e)));
  p.on("console", m => /Content Security/.test(m.text()) && errors.push(m.text()));
  await p.route("**/*", r => {
    const url = r.request().url();
    if (isSite(url)) return serveSite(r);
    outside.add(new URL(url).host);
    return r.fulfill({ status: 204, body: "" });
  });
  /* Clicks a download button and returns the downloaded file: its name and its content, read as JSON. */
  const downloadOf = async button => {
    const [d] = await Promise.all([p.waitForEvent("download"), p.click(button)]);
    return { name: d.suggestedFilename(), data: JSON.parse(fs.readFileSync(await d.path(), "utf8")) };
  };
  /* What the page has selected: each location's place in the file, country and continent. */
  const selection = () =>
    p.evaluate(() => picked.map(l => ({ index: l.index, code: l.place.code, continent: l.place.continent })));
  /* True when a selection keeps the rules. */
  const keepsRules = (list, continents = 3) => {
    const counts = {};
    for (const l of list) counts[l.code] = (counts[l.code] || 0) + 1;
    return (
      Object.values(counts).every(n => n <= 2) &&
      new Set(list.map(l => l.continent).filter(Boolean)).size >= Math.min(continents, list.length) &&
      list.every(l => hasTag(LOCATIONS[l.index], "10s") && !hasTag(LOCATIONS[l.index], "used")) &&
      new Set(list.map(l => l.index)).size === list.length
    );
  };

  /* The choices of "From the locations tagged": each option's value, text and whether it is greyed out. */
  const choices = () =>
    p.evaluate(() =>
      [...document.getElementById("tag").options].map(o => ({
        value: o.value,
        text: o.textContent,
        disabled: o.disabled,
      })),
    );
  /* Waits until a choice shows this many free locations: a new file has been read. */
  const waitFree = (value, n) =>
    p.waitForFunction(
      ([v, end]) =>
        [...document.getElementById("tag").options].some(o => o.value === v && o.textContent.endsWith(end)),
      [value, `(${n} free)`],
    );

  await p.goto(CHALLENGE_HELPER);

  // The page as a first visitor sees it
  ok(
    (await p.isDisabled("#select")) &&
      (await p.isDisabled("#downloadChallenge")) &&
      (await p.isDisabled("#downloadUsed")) &&
      (await p.isDisabled("#tag")) &&
      (await p.inputValue("#count")) === "10" &&
      (await p.isVisible("#pickedEmpty")),
    "at first: 10 locations are asked for, and nothing can be chosen, selected or downloaded yet",
  );
  ok((await p.locator("#map.leaflet-container").count()) === 1, "the map is shown");

  // Files that cannot be used say why
  await p.setInputFiles("#file", {
    name: "notes.json",
    mimeType: "application/json",
    buffer: Buffer.from("{"),
  });
  await p.waitForSelector("#fileError:not([hidden])");
  ok(/not a JSON file/.test(await p.textContent("#fileError")), "a file that is not JSON is refused");
  // A map without tags of its own: all locations can still be selected from
  await p.setInputFiles(
    "#file",
    mapFile("plain.json", [{ lat: 1, lng: 2 }, spot("DE", 51, 10, ["Germany"]), spot("FR", 47, 2, ["used"])]),
  );
  await waitFree("", 2);
  ok(
    JSON.stringify(await choices()) ===
      JSON.stringify([{ value: "", text: "All locations (2 free)", disabled: false }]) &&
      (await p.isEnabled("#select")) &&
      /No tags to select from; 1 country tag left out\./.test(await p.textContent("#fileInfo")),
    'a map with only country tags and "used" offers "All locations"',
  );

  // Step 1: the map file
  await p.setInputFiles("#file", mapFile("My Map.json", LOCATIONS));
  await p.waitForSelector("#select:not([disabled])");
  const info = await p.textContent("#fileInfo");
  ok(
    info.startsWith(`${LOCATIONS.length - 1} locations, 2 tagged "used". `) &&
      info.includes("4 tags to select from; 2 country tags left out.") &&
      info.includes("1 skipped") &&
      (await p.isHidden("#fileError")),
    "the file's locations and tags are counted: " + info,
  );
  {
    const list = await choices();
    const texts = list.map(o => o.text);
    ok(
      list.length === 5 &&
        texts.includes(`10s (${FREE_10S} free)`) &&
        texts.includes("40s (5 free)") &&
        texts.includes("Gen 4 (2 free)") &&
        texts.includes(HOSTILE + " (1 free)") &&
        texts.indexOf(`10s (${FREE_10S} free)`) < texts.indexOf("40s (5 free)") &&
        texts[4] === `All locations (${LOCATIONS.length - 3} free)` &&
        list.every(o => !o.disabled),
      'the tags of the file can be chosen, with their free locations; "All locations" is last: ' +
        texts.join(" | "),
    );
    ok(
      !texts.some(t => /Germany|USA|used/i.test(t)),
      'country tags ("Germany", "USA") and "used" are not offered',
    );
    ok((await p.inputValue("#tag")) === "10s", "10s is chosen at first");
  }
  ok(
    await p.evaluate(
      () =>
        isCountryTag("Germany") &&
        isCountryTag(" usa ") &&
        isCountryTag("United States") &&
        isCountryTag("Puerto Rico") &&
        !isCountryTag("10s") &&
        !isCountryTag("Gen 4") &&
        !isCountryTag("Dead end") &&
        !isCountryTag("04-2023"),
    ),
    "country tags are told by the countries' names and the other tools' tags, whatever their capitals",
  );
  ok(
    await p.evaluate(() => {
      const of = (lat, lng) => file.read.locations.find(l => l.lat === lat && l.lng === lng).place;
      const nz = of(-41.3, 174.8),
        pr = of(18.2, -66.5),
        hostile = of(48.2, 16.4);
      return (
        nz.code === "NZ" &&
        nz.continent === "oceania" &&
        pr.code === "PR" &&
        pr.continent === "northamerica" &&
        hostile.code === "AT"
      );
    }),
    "a missing or unusable country code is found from the position, and Puerto Rico counts on its own",
  );

  // Selecting: the rules hold for every draw, also from a pool that is mostly Europe
  const draws = await p.evaluate(() => {
    // A random number generator that gives the same numbers every run (mulberry32).
    let seed = 20261220;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pool = poolOf("10s");
    const plainShort = Array.from({ length: 400 }, () => fillUp([], shuffled(pool, random), 5)).filter(
      d => continentsOf(d).size < 3,
    ).length;
    return {
      plainShort,
      tens: Array.from({ length: 400 }, () =>
        drawSelection(pool, 10, random).map(l => ({
          index: l.index,
          code: l.place.code,
          continent: l.place.continent,
        })),
      ),
      fives: Array.from({ length: 400 }, () =>
        drawSelection(pool, 5, random).map(l => ({
          index: l.index,
          code: l.place.code,
          continent: l.place.continent,
        })),
      ),
      two: drawSelection(pool, 2, random).length,
      all: drawSelection(pool, 1000, random).map(l => l.place.code),
    };
  });
  ok(
    draws.tens.every(d => d.length === 10 && keepsRules(d)),
    "400 draws of 10: always 10 locations, no country more than twice, three continents or more, none used",
  );
  ok(
    draws.plainShort > 20 && draws.fives.every(d => d.length === 5 && keepsRules(d)),
    `400 draws of 5 keep the rules too, though a plain random draw would miss three continents in ${draws.plainShort} of 400`,
  );
  ok(
    new Set(draws.tens.map(d => d.map(l => l.index).join())).size > 390 &&
      new Set(draws.tens.flatMap(d => d.map(l => l.index))).size === FREE_10S,
    "the draws differ, and every free location is selected at some point",
  );
  {
    const counts = {};
    for (const c of draws.all) counts[c] = (counts[c] || 0) + 1;
    ok(
      draws.two === 2 && draws.all.length === 27 && Object.values(counts).every(n => n <= 2),
      "asked for more than the rules allow, a draw gives what it can: 27 locations, two per country at most",
    );
  }

  // Step 2: select
  await p.click("#select");
  let first = await selection();
  ok(
    first.length === 10 && keepsRules(first) && (await p.locator("#picked li").count()) === 10,
    "Select locations: 10 locations are listed, within the rules",
  );
  ok(
    (await p.locator("#map .pin").count()) === 10 &&
      (await p.locator("#map .pin").first().textContent()) === "1",
    "each is a numbered pin on the map",
  );
  const summary = await p.textContent("#pickedSummary");
  ok(
    /^10 locations tagged "10s" in \d+ countries on \d continents\.$/.test(summary) &&
      (await p.textContent("#select")) === "Select new locations" &&
      (await p.isHidden("#selectNote")),
    "the summary counts countries and continents: " + summary,
  );

  // Preview: a link to Street View, in a new tab
  const link = await p.evaluate(() => {
    const a = document.querySelector("#picked li a");
    return { href: a.href, target: a.target, rel: a.rel, pano: file.read.list[picked[0].index].panoId };
  });
  const preview = new URL(link.href);
  ok(
    preview.origin + preview.pathname === "https://www.google.com/maps/@" &&
      preview.searchParams.get("map_action") === "pano" &&
      preview.searchParams.get("pano") === link.pano &&
      preview.searchParams.get("heading") === "123" &&
      preview.searchParams.get("pitch") === "-5" &&
      preview.searchParams.get("fov") === "90" &&
      /^-?[\d.]+,-?[\d.]+$/.test(preview.searchParams.get("viewpoint")) &&
      link.target === "_blank" &&
      /noopener/.test(link.rel) &&
      /noreferrer/.test(link.rel),
    "Preview opens the location's panorama in Street View in a new tab, facing as in the map",
  );
  ok(
    await p.evaluate(() => {
      const a = new URL(previewLink({ lat: 1.5, lng: -2.5 }));
      return !a.searchParams.has("pano") && a.searchParams.get("viewpoint") === "1.5,-2.5";
    }),
    "a location without a panorama is previewed at its position",
  );

  // A location in the list shows it on the map, with Preview and Remove in its popup
  await p.click("#picked li:nth-child(3) .where");
  await p.waitForSelector("#map .leaflet-popup .pop");
  ok(
    (await p.textContent("#map .leaflet-popup .pop b")).startsWith("3. ") &&
      (await p.locator("#map .leaflet-popup a.sv").count()) === 1 &&
      (await p.locator("#map .leaflet-popup button.rm").count()) === 1,
    "a click on a location in the list opens its popup on the map, with Preview and Remove",
  );

  // Remove: another location takes its place, in the same row
  const removed = first[2].index;
  await p.click("#map .leaflet-popup button.rm");
  let now = await selection();
  ok(
    now.length === 10 &&
      keepsRules(now) &&
      !now.some(l => l.index === removed) &&
      now.every((l, i) => i === 2 || l.index === first[i].index) &&
      (await p.locator("#picked li").count()) === 10 &&
      (await p.locator("#map .pin").count()) === 10,
    "Remove puts another random location in the removed one's place; the others stay",
  );
  await p.click("#picked li:nth-child(1) button.rm");
  const removedToo = now[0].index;
  now = await selection();
  ok(
    now.length === 10 && keepsRules(now) && !now.some(l => [removed, removedToo].includes(l.index)),
    "Remove works from the list too",
  );
  ok(
    (await choices()).some(o => o.text === `10s (${FREE_10S - 2} free)`),
    "removed locations no longer count as free",
  );
  {
    const again = await p.evaluate(() => {
      const seen = new Set();
      for (let i = 0; i < 60; i++) {
        document.getElementById("select").click();
        for (const l of picked) seen.add(l.index);
      }
      return [...seen];
    });
    ok(
      !again.includes(removed) && !again.includes(removedToo) && again.length === FREE_10S - 2,
      "60 new selections never bring a removed location back",
    );
  }

  // Remove keeps three continents: with a selection on two continents, the next comes from a third
  ok(
    await p.evaluate(() => {
      // (every 10s location that is not used, also the two removed above)
      const pool = file.read.locations.filter(l => hasTag(l, "10s") && !hasTag(l, "used"));
      const of = code => pool.filter(l => l.place.code === code);
      const rest = [...of("DE").slice(0, 2), ...of("FR").slice(0, 2), of("JP")[0]];
      for (let i = 0; i < 100; i++) {
        const next = replacement(pool, rest);
        if (!next || ["europe", "asia"].includes(next.place.continent) || rest.includes(next)) return false;
      }
      // and never a third location of a country
      const full = [...of("DE").slice(0, 2), of("JP")[0], of("ZA")[0]];
      for (let i = 0; i < 100; i++) if (replacement(pool, full).place.code === "DE") return false;
      return replacement([], rest) === null;
    }),
    "a replacement comes from a further continent while there are fewer than three, and never makes a country appear three times",
  );

  // Step 4: the challenge map
  first = await selection();
  const challenge = await downloadOf("#downloadChallenge");
  ok(
    /^my-map-challenge-10s-\d{4}-\d{2}-\d{2}\.json$/.test(challenge.name) &&
      Array.isArray(challenge.data) &&
      challenge.data.length === 10 &&
      challenge.data.every((item, i) => JSON.stringify(item) === JSON.stringify(LOCATIONS[first[i].index])),
    "the challenge map holds the 10 selected locations, each as it is in the file: " + challenge.name,
  );
  ok(
    /Download your map with "used" tags too/.test(await p.textContent("#downloadStatus")),
    "after the challenge map, the page reminds of the other file",
  );

  // Step 4: the map with "used" tags
  const used = await downloadOf("#downloadUsed");
  const firstSet = new Set(first.map(l => l.index));
  ok(
    /^my-map-used-\d{4}-\d{2}-\d{2}\.json$/.test(used.name) &&
      used.data.length === LOCATIONS.length &&
      used.data.every((item, i) =>
        firstSet.has(i)
          ? JSON.stringify(item) ===
            JSON.stringify({
              ...LOCATIONS[i],
              extra: { ...LOCATIONS[i].extra, tags: [...LOCATIONS[i].extra.tags, "used"] },
            })
          : JSON.stringify(item) === JSON.stringify(LOCATIONS[i]),
      ),
    'the other file is the whole map, the 10 selected locations also tagged "used", everything else unchanged',
  );
  ok(
    /10 locations newly tagged "used"/.test(await p.textContent("#downloadStatus")),
    "the page says how many locations were tagged",
  );

  // A second challenge from the same file: the first one's locations are not selected again
  await p.click("#select");
  const second = await selection();
  ok(
    // (what is left may lie on fewer continents, so only the other rules are checked here)
    second.length === 10 && keepsRules(second, 0) && !second.some(l => firstSet.has(l.index)),
    "a new selection after a download leaves out the locations of the challenge map downloaded",
  );
  const usedBoth = await downloadOf("#downloadUsed");
  const both = new Set([...firstSet, ...second.map(l => l.index)]);
  ok(
    both.size === 20 &&
      usedBoth.data.every(
        (item, i) => hasTag(item, "used") === (both.has(i) || hasTag(LOCATIONS[i], "used")),
      ),
    'the map downloaded after that has both challenges\' locations tagged "used"',
  );
  ok(
    /Download the challenge map of this selection too/.test(await p.textContent("#downloadStatus")),
    "and the page reminds of the challenge map not downloaded yet",
  );

  // The map with "used" tags, chosen again: those locations are gone from the pool, and the names do not grow
  await p.setInputFiles("#file", mapFile(usedBoth.name, usedBoth.data));
  await waitFree("10s", FREE_10S - 20);
  await p.click("#select");
  const third = await selection();
  ok(
    third.length > 0 && keepsRules(third, 0) && !third.some(l => both.has(l.index)),
    'chosen again, the downloaded map gives none of its "used" locations',
  );
  const usedAgain = await downloadOf("#downloadUsed");
  ok(
    /^my-map-used-\d{4}-\d{2}-\d{2}\.json$/.test(usedAgain.name),
    "its download keeps the short name: " + usedAgain.name,
  );

  // 40s: fewer locations than asked for, and two continents only
  await p.setInputFiles("#file", mapFile("My Map.json", { name: "My map", customCoordinates: LOCATIONS }));
  await waitFree("10s", FREE_10S);
  await p.selectOption("#tag", "40s");
  await p.click("#select");
  const forty = await selection();
  const note = await p.textContent("#selectNote");
  ok(
    forty.length === 4 &&
      forty.filter(l => l.code === "US").length === 2 &&
      forty.every(l => hasTag(LOCATIONS[l.index], "40s")) &&
      /Only 4 locations could be selected/.test(note) &&
      /3 countries/.test(note) &&
      /only 2 continents/.test(note),
    "40s: the page selects what the rules allow and says why there are fewer: " + note,
  );
  const fortyFile = await downloadOf("#downloadChallenge");
  ok(
    /-challenge-40s-/.test(fortyFile.name) &&
      fortyFile.data.name === "My map" &&
      fortyFile.data.customCoordinates.length === 4,
    "a file in GeoGuessr's shape (a name and customCoordinates) is read and downloads in that shape",
  );
  await p.click("#picked li:nth-child(1) button.rm");
  ok(
    (await selection()).length <= 4 && (await p.locator("#picked li").count()) === (await selection()).length,
    "removing a location when few are left keeps the list and the selection in step",
  );

  // The settings are kept for the next visit
  await p.fill("#count", "5");
  await p.dispatchEvent("#count", "change");
  await p.reload();
  await p.setInputFiles("#file", mapFile("My Map.json", LOCATIONS));
  await waitFree("10s", FREE_10S);
  ok(
    (await p.inputValue("#tag")) === "40s" && (await p.inputValue("#count")) === "5",
    "the tag chosen last and the number of locations are kept for the next visit",
  );
  await p.evaluate(() => {
    localStorage.setItem("challenge.tag", JSON.stringify("<img>"));
    localStorage.setItem("challenge.count", JSON.stringify("many"));
  });
  await p.reload();
  await p.setInputFiles("#file", mapFile("My Map.json", LOCATIONS));
  await waitFree("10s", FREE_10S);
  ok(
    (await p.inputValue("#tag")) === "10s" && (await p.inputValue("#count")) === "10",
    "tampered saved settings fall back to 10s and 10 locations",
  );
  ok(
    await p.evaluate(
      () =>
        cleanCount("0") === 1 &&
        cleanCount("5,000") === 1000 &&
        cleanCount("") === 10 &&
        cleanCount("7") === 7,
    ),
    "the number of locations is kept between 1 and 1,000",
  );

  // Expert: the numbers of the three rules, closed until asked for
  const expert = () =>
    p.evaluate(() => ({
      open: document.getElementById("expert").open,
      summary: document.getElementById("sumExpert").textContent,
      changed: document.getElementById("expert").classList.contains("changed"),
      fields: ["minContinents", "maxPerCountry", "restMaps"].map(id => document.getElementById(id).value),
      hint: document.getElementById("rulesHint").textContent,
    }));
  /* Types a number into a field under "Expert". */
  const setRule = async (id, value) => {
    await p.fill("#" + id, value);
    await p.dispatchEvent("#" + id, "change");
  };
  {
    const e = await expert();
    ok(
      !e.open &&
        e.summary === "3 continents, 2 per country, rest for 2 maps" &&
        !e.changed &&
        e.fields.join() === "3,2,2" &&
        (await p.isHidden("#rulesReset")),
      "Expert is closed at first and shows the rules as they were: " + e.summary,
    );
    ok(
      e.hint ===
        'Chosen at random, from at least 3 continents, with no country more than 2 times. Locations tagged "used" are left out. When you make several challenge maps in a row, the countries of the last 2 challenge maps you downloaded are avoided where possible.',
      "the hint of step 2 names the rules",
    );
  }
  // The draws with other rules
  const ruled = await p.evaluate(() => {
    const pool = poolOf("10s");
    const most = list => Math.max(...Object.values(perCountry(list)));
    const strict = { minContinents: 5, maxPerCountry: 1, restMaps: 2 };
    const loose = { minContinents: 1, maxPerCountry: 1000, restMaps: 2 };
    const three = { minContinents: 3, maxPerCountry: 3, restMaps: 2 };
    const threes = Array.from({ length: 300 }, () => drawSelection(pool, 10, Math.random, new Set(), three));
    const of = code => pool.filter(l => l.place.code === code);
    return {
      strict: Array.from({ length: 300 }, () =>
        drawSelection(pool, 10, Math.random, new Set(), strict),
      ).every(d => d.length === 10 && most(d) === 1 && continentsOf(d).size >= 5),
      loose: drawSelection(pool, 1000, Math.random, new Set(), loose).length === pool.length,
      three: threes.every(d => d.length === 10 && most(d) <= 3) && threes.some(d => most(d) === 3),
      // a replacement keeps to them too: no second location of a country, a fifth continent first
      replaced: Array.from({ length: 200 }, () =>
        replacement(
          pool,
          [of("DE")[0], of("JP")[0], of("ZA")[0], of("MX")[0]],
          Math.random,
          new Set(),
          strict,
        ),
      ).every(
        l =>
          !["DE", "JP", "ZA", "MX"].includes(l.place.code) &&
          ["southamerica", "oceania"].includes(l.place.continent),
      ),
    };
  });
  ok(ruled.strict, "300 draws with five continents and each country once: the rules as set hold");
  ok(ruled.three, "with a country at most 3 times, draws have up to three locations of a country");
  ok(ruled.loose, "with one continent and a country up to 1,000 times, every free location can be selected");
  ok(ruled.replaced, "a replacement keeps to the rules as set");

  // On the page
  await p.click("#expert summary");
  await setRule("minContinents", "4");
  await setRule("maxPerCountry", "1");
  await setRule("restMaps", "1");
  {
    const e = await expert();
    ok(
      e.open &&
        e.summary === "4 continents, 1 per country, rest for 1 map" &&
        e.changed &&
        (await p.isVisible("#rulesReset")) &&
        e.hint ===
          'Chosen at random, from at least 4 continents, with no country more than once. Locations tagged "used" are left out. When you make several challenge maps in a row, the countries of the last challenge map you downloaded are avoided where possible.',
      "changed rules show in the summary, marked as changed, and in the hint: " + e.summary,
    );
  }
  for (let i = 0; i < 5; i++) {
    await p.click("#select");
    const list = await selection();
    if (i === 4 || new Set(list.map(l => l.code)).size !== 10 || new Set(list.map(l => l.continent)).size < 4)
      ok(
        list.length === 10 &&
          new Set(list.map(l => l.code)).size === 10 &&
          new Set(list.map(l => l.continent)).size >= 4,
        "selections on the page follow the rules as set: ten countries, four continents or more",
      );
    if (i === 4) break;
  }
  await p.reload();
  ok(
    (await expert()).fields.join() === "4,1,1" && (await expert()).changed,
    "the rules are kept for the next visit",
  );
  await p.click("#expert summary");
  await setRule("minContinents", "99");
  await setRule("maxPerCountry", "0");
  await setRule("restMaps", "-3");
  ok(
    (await expert()).fields.join() === "7,1,0",
    "a number outside a rule's limits becomes the nearest allowed: 7, 1, 0",
  );
  ok(
    (await expert()).summary === "7 continents, 1 per country, no rest" &&
      !/several challenge maps/.test((await expert()).hint),
    "with 0, the countries do not rest, and the hint no longer says they do",
  );
  await setRule("minContinents", "1");
  ok(
    (await expert()).hint.startsWith("Chosen at random, with no country more than once."),
    "with 1 continent, the hint leaves the continents out",
  );
  await p.click("#rulesReset");
  ok(
    (await expert()).fields.join() === "3,2,2" &&
      !(await expert()).changed &&
      (await p.locator("#expert .more-changed").count()) === 0,
    "Reset to defaults brings back 3, 2 and 2",
  );
  await p.evaluate(() => {
    localStorage.setItem("challenge.minContinents", JSON.stringify("<img>"));
    localStorage.setItem("challenge.maxPerCountry", JSON.stringify({ a: 1 }));
    localStorage.setItem("challenge.restMaps", JSON.stringify(true));
  });
  await p.reload();
  ok((await expert()).fields.join() === "3,2,2", "tampered saved rules fall back to the defaults");
  await p.click("#rulesReset", { force: true }).catch(() => {});
  await p.evaluate(() =>
    ["minContinents", "maxPerCountry", "restMaps"].forEach(n => localStorage.removeItem("challenge." + n)),
  );
  await p.setInputFiles("#file", mapFile("My Map.json", LOCATIONS));
  await waitFree("10s", FREE_10S);

  // A tag with nothing left cannot be chosen
  await p.setInputFiles(
    "#file",
    mapFile("forty.json", [spot("US", 39, -98, ["40s"]), spot("DE", 51, 10, ["10s", "used"])]),
  );
  await waitFree("40s", 1);
  ok(
    (await choices()).find(o => o.value === "10s").disabled && (await p.inputValue("#tag")) === "40s",
    "a tag whose locations are all used is greyed out, and another one is chosen",
  );

  // Any tag of the file works, and all locations too
  await p.setInputFiles("#file", mapFile("My Map.json", LOCATIONS));
  await waitFree("10s", FREE_10S);
  await p.selectOption("#tag", "gen 4");
  await p.click("#select");
  ok(
    (await selection()).every(l => l.code === "JP") &&
      (await selection()).length === 2 &&
      /^Only 2 locations tagged "Gen 4" are free to select\.$/.test(await p.textContent("#selectNote")) &&
      /^2 locations tagged "Gen 4" in 1 country on 1 continent\.$/.test(
        await p.textContent("#pickedSummary"),
      ),
    "a selection from another tag of the file takes its locations only, and names the tag as the file writes it",
  );
  ok(
    /^my-map-challenge-gen-4-\d{4}-\d{2}-\d{2}\.json$/.test((await downloadOf("#downloadChallenge")).name),
    "its challenge map has the tag in its name",
  );
  await p.selectOption("#tag", "");
  await p.click("#select");
  {
    const all = await selection();
    const counts = {};
    for (const l of all) counts[l.code] = (counts[l.code] || 0) + 1;
    ok(
      all.length === 10 &&
        Object.values(counts).every(n => n <= 2) &&
        all.every(l => !hasTag(LOCATIONS[l.index], "used") && !hasTag(LOCATIONS[l.index], "gen 4")) &&
        /^10 locations in \d+ countries on \d continents\.$/.test(await p.textContent("#pickedSummary")),
      '"All locations" selects from every location that is not used, tagged or not',
    );
    ok(
      /^my-map-challenge-\d{4}-\d{2}-\d{2}\.json$/.test((await downloadOf("#downloadChallenge")).name),
      "its challenge map has no tag in its name",
    );
  }
  ok(
    (await p.locator("#tag img, #tag script").count()) === 0 &&
      (await p.evaluate(() => window.__hacked)) === undefined,
    "a tag is shown as text, never as HTML",
  );

  // Several challenge maps in a row: a country rests for the two maps after one it was in.
  // The draws themselves first, with the countries to avoid given.
  const rests = await p.evaluate(() => {
    // (every 10s location that is not used, also those of the challenge maps downloaded above)
    const pool = file.read.locations.filter(l => hasTag(l, "10s") && !hasTag(l, "used"));
    const codes = list => list.map(l => l.place.code);
    const europe = new Set(pool.filter(l => l.place.continent === "europe").map(l => l.place.code));
    const others = new Set(pool.map(l => l.place.code).filter(c => !europe.has(c)));
    const some = new Set(["DE", "FR", "ES", "IT"]);
    const allBut = new Set(pool.map(l => l.place.code).filter(c => c !== "SE" && c !== "NO"));
    const everything = new Set(pool.map(l => l.place.code));
    const of = code => pool.filter(l => l.place.code === code);
    const stay = [...of("DE").slice(0, 2), of("JP")[0], of("ZA")[0]];
    return {
      avoided: Array.from({ length: 200 }, () => drawSelection(pool, 10, Math.random, some)).every(
        d => d.length === 10 && !codes(d).some(c => some.has(c)) && continentsOf(d).size >= 3,
      ),
      // every country outside Europe rests: three continents still, with as few of them as that takes
      continents: Array.from({ length: 200 }, () => drawSelection(pool, 10, Math.random, others)).every(
        d => d.length === 10 && continentsOf(d).size >= 3 && codes(d).filter(c => others.has(c)).length === 2,
      ),
      // too few locations outside the resting countries: those first, then the count is filled up
      filled: Array.from({ length: 200 }, () => drawSelection(pool, 10, Math.random, allBut)).every(
        d => d.length === 10 && codes(d).includes("SE") && codes(d).includes("NO"),
      ),
      replaced: Array.from({ length: 200 }, () => replacement(pool, stay, Math.random, some)).every(
        l => l && !some.has(l.place.code),
      ),
      replacedAnyway: !!replacement(pool, stay, Math.random, everything),
    };
  });
  ok(rests.avoided, "200 draws with four countries resting: none of them is selected, the rules hold");
  ok(
    rests.continents,
    "with every country outside Europe resting, three continents come first: two resting locations, no more",
  );
  ok(rests.filled, "with too few locations elsewhere, resting countries fill up the selection");
  ok(
    rests.replaced && rests.replacedAnyway,
    "a replacement avoids resting countries too, and takes one where nothing else is free",
  );

  // On the page: 15 countries on five continents, three locations each, and challenge maps of three
  await p.reload();
  const fifteen = [
    ["DE", 51, 10],
    ["FR", 47, 2],
    ["ES", 40, -3],
    ["JP", 36, 138],
    ["TH", 15, 101],
    ["IN", 22, 78],
    ["ZA", -30, 24],
    ["GH", 7.5, -1.2],
    ["KE", -1, 37],
    ["US", 39, -98],
    ["CA", 53, -113],
    ["MX", 23, -102],
    ["BR", -10, -52],
    ["CL", -33, -71],
    ["PE", -12, -76],
  ].flatMap(([code, lat, lng]) => spots(3, code, lat, lng, ["10s"]));
  await p.setInputFiles("#file", mapFile("fifteen.json", fifteen));
  await waitFree("10s", 45);
  await p.fill("#count", "3");
  await p.dispatchEvent("#count", "change");
  const maps = [];
  let restNotes = 0;
  for (let i = 0; i < 6; i++) {
    await p.click("#select");
    if (/challenge maps downloaded/.test(await p.textContent("#selectNote"))) restNotes++;
    maps.push(new Set((await selection()).map(l => l.code)));
    await downloadOf("#downloadChallenge");
  }
  const shared = (a, b) => [...a].some(c => b.has(c));
  ok(
    maps.every((m, i) => i < 1 || !shared(m, maps[i - 1])) &&
      maps.every((m, i) => i < 2 || !shared(m, maps[i - 2])) &&
      restNotes === 0,
    "six challenge maps in a row: no country of a map is in the next two maps: " +
      maps.map(m => [...m].join("+")).join(", "),
  );
  // A selection that is not downloaded, or downloaded twice, is not one more map
  await p.click("#select");
  await p.click("#select");
  await downloadOf("#downloadChallenge");
  await downloadOf("#downloadChallenge");
  const seventh = new Set((await selection()).map(l => l.code));
  ok(
    (await p.evaluate(() => downloadedMaps.length)) === 7 &&
      !shared(seventh, maps[5]) &&
      !shared(seventh, maps[4]),
    "only downloaded challenge maps count, each once",
  );
  await p.click("#picked li:nth-child(1) button.rm");
  {
    const now = new Set((await selection()).map(l => l.code));
    ok(
      !shared(now, maps[5]) && !shared(now, maps[4]) && (await selection()).length === 3,
      "a location removed after the download is replaced from a country that does not rest either",
    );
  }

  // The number of maps a country rests for decides which countries rest
  {
    await p.click("#expert summary");
    const restingWith = async n => {
      await setRule("restMaps", n);
      return p.evaluate(() => [...restingCountries()].sort().join());
    };
    const union = list => [...new Set(list.flatMap(m => [...m]))].sort().join();
    const none = await restingWith("0"),
      one = await restingWith("1"),
      three = await restingWith("3"),
      two = await restingWith("2");
    ok(
      none === "" &&
        one === union([maps[5]]) &&
        three === union([maps[3], maps[4], maps[5]]) &&
        two === union([maps[4], maps[5]]),
      "with 0 no country rests, with 1 those of the last map, with 3 those of the last three",
    );
  }

  // Where the file leaves no choice, resting countries are taken, and the page says so
  await p.setInputFiles("#file", mapFile("one.json", spots(4, "AU", -25, 134, ["10s"])));
  await waitFree("10s", 4);
  await p.fill("#count", "2");
  await p.dispatchEvent("#count", "change");
  await p.click("#select");
  ok(
    await p.isHidden("#selectNote"),
    "a country that was in none of the last two maps is selected without a note",
  );
  await downloadOf("#downloadChallenge");
  await p.click("#select");
  const restNote = await p.textContent("#selectNote");
  ok(
    (await selection()).length === 2 &&
      /^2 locations lie in a country of the last 2 challenge maps downloaded: the other free locations were not enough\.$/.test(
        restNote,
      ),
    "with only resting countries left, the selection is still made, with a note: " + restNote,
  );
  await p.fill("#count", "10");
  await p.dispatchEvent("#count", "change");

  // A screenshot of a selection, and the hostile text
  await p.setInputFiles("#file", mapFile("My Map.json", LOCATIONS));
  await waitFree("10s", FREE_10S);
  await p.selectOption("#tag", "10s");
  await p.setViewportSize({ width: 1360, height: 1500 }); // tall enough for the whole panel
  await p.waitForTimeout(300);
  await p.click("#select");
  await p.waitForTimeout(600); // the map has moved to the selection
  await p.screenshot({ path: path.join(__dirname, "../dist/screens/challenge.png") });
  await p.evaluate(() => (document.getElementById("expert").open = true));
  await p.locator("#expert").scrollIntoViewIfNeeded();
  await p.screenshot({ path: path.join(__dirname, "../dist/screens/challenge-expert.png") });
  ok(
    (await p.evaluate(() => window.__hacked)) === undefined &&
      (await p.locator("#picked img, #picked script, #map .leaflet-popup img").count()) === 0,
    "text from the file is never run or shown as HTML",
  );

  // Not linked from the other tools for now (the owner's choice)
  const others = [
    "index.nokey.html",
    "unofficial/index.nokey.html",
    "distribution/index.nokey.html",
    "hidden-coverage/index.nokey.html",
  ];
  ok(
    others.every(f => !/challenge-helper/.test(fs.readFileSync(path.join(DIST, f), "utf8"))),
    "no other tool links to Challenge Helper",
  );

  // The security policy: no host to fetch from, only the map's pictures
  const html = fs.readFileSync(path.join(DIST, "challenge-helper/index.nokey.html"), "utf8");
  const csp = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)[1];
  ok(
    /connect-src 'none'/.test(csp) &&
      /img-src https:\/\/tile\.openstreetmap\.org data:/.test(csp) &&
      !/googleapis|gstatic|google\.com/.test(csp) &&
      (SPLIT ? /script-src 'self';/.test(csp) : !/'self'/.test(csp)) &&
      !/googleApiKey/.test(html),
    "the policy allows only the map's pictures from outside, and the page has no Google key setting",
  );
  ok(
    [...outside].every(h => h === "tile.openstreetmap.org"),
    "nothing but map pictures was requested from outside: " + [...outside].join(", "),
  );
  ok(errors.length === 0, "no page errors " + errors.join(" | "));
  await b.close();
  console.log(fail ? `${fail} FAILED` : "ALL PASS");
  process.exitCode = fail ? 1 : 0;
})();
