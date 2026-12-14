// The source filter and the tags "Source" and "Indoor" (src/app.js: panorama details): Google's word for
// where a photo comes from ("launch", "scout") and the floor of a building are read with one more
// request per panorama, which only goes out when "Only scout" or one of the two tags is on. A request
// that fails is never read as "not scout".
const { chromium } = require("./pw.js");
const { openPage, search, searchEnded } = require("./helpers.js");
(async () => {
  const b = await chromium.launch();
  let fail = 0;
  const ok = (c, m) => {
    console.log((c ? "PASS " : "FAIL ") + m);
    if (!c) fail++;
  };
  const { page: p, errors } = await openPage(b);

  // Google's answers about a panorama's details, by the first part of its id:
  //   LAUNCH car coverage; SCOUT a trail; FLOOR a museum (scout, on a named floor of a building with
  //   three floors); YARD scout with a floor but no name (not indoor); ODD a word that is not one;
  //   FAIL no answer; WRONG an answer about another panorama.
  const asked = [];
  const detailsOf = id => {
    const kind = id.split("_")[0];
    const msg = [null, [2, kind === "WRONG" ? "SOMEONE_ELSE" : id], null, null, null, [[null]], []];
    const floor = { FLOOR: ["1234", 1, ["1", "en"], ["1", "en"]], YARD: ["5678", 0] }[kind];
    msg[5] = [[null, [null, null, null, floor || null], null, null, null, null, null, [[0], [3], [4]]]];
    const word = { LAUNCH: "launch", ODD: "<b>scout</b>" }[kind] || "scout";
    msg[6] = [3, 2, 1, [1], null, [null, null, word, [6]], null, [2015, 7]];
    return [null, [msg]];
  };
  await p.route("**/$rpc/**", r => {
    const request = r.request();
    const id = JSON.parse(request.postData())[2][0][0][1];
    asked.push({
      id,
      method: request.method(),
      referer: request.headers().referer || "",
      url: request.url(),
    });
    if (id.startsWith("FAIL")) return r.fulfill({ status: 500, body: "" });
    return r.fulfill({ contentType: "application/json", body: JSON.stringify(detailsOf(id)) });
  });
  // Google's script answers with these kinds in turn (GEN1 is a Gen 1 photo, left out before any request).
  const answerWith = kinds =>
    p.evaluate(kinds => {
      let n = 0;
      window.__sv = req => {
        const kind = kinds[n % kinds.length];
        return {
          id: `${kind}_${n++}`,
          lat: req.location.lat,
          lng: req.location.lng,
          links: [],
          height: kind === "GEN1" ? 1664 : 8192,
        };
      };
    }, kinds);
  const kindsFound = () =>
    p.evaluate(() => [...new Set(results.map(l => l.panoId.split("_")[0]))].sort().join());
  const tags = () =>
    p.evaluate(() =>
      [
        ...new Set(
          JSON.parse(exportJson()).customCoordinates.map(
            c => c.panoId.split("_")[0] + ": " + c.extra.tags.join(),
          ),
        ),
      ]
        .sort()
        .join(" | "),
    );

  // Reading the answer
  const read = await p.evaluate(detailsText => {
    const of = id => readDetails(new Function("id", "return (" + detailsText + ")(id)")(id), id);
    return {
      launch: of("LAUNCH_1"),
      scout: of("SCOUT_1"),
      floor: of("FLOOR_1"),
      yard: of("YARD_1"),
      odd: of("ODD_1"),
      wrong: of("WRONG_1"),
      nothing: [readDetails(null, "X"), readDetails("text", "X"), readDetails([null, []], "X")],
    };
  }, detailsOf.toString());
  ok(
    read.launch.source === "launch" && !read.launch.indoor && read.scout.source === "scout",
    "the source word is read: " + JSON.stringify([read.launch, read.scout]),
  );
  ok(
    read.floor.indoor === true && read.yard.indoor === false && read.scout.indoor === false,
    "indoor is a named floor in a building with more floors",
  );
  ok(read.odd.source === "", "a word that is not one of Google's plain words is dropped: " + read.odd.source);
  ok(
    read.wrong === null && read.nothing.every(x => x === null),
    "an answer about another panorama, or none, is no answer",
  );

  // Nothing ticked: no request for details, and outdoor coverage only
  await answerWith(["LAUNCH", "SCOUT", "FLOOR"]);
  ok(!(await p.isChecked("#sourceScout")) && (await p.isChecked("#sourceAny")), '"Any" source at first');
  ok(
    !(await p.isChecked("#tagSource")) && !(await p.isChecked("#tagFloor")),
    "the two tags are unticked at first",
  );
  await search(p, { country: "Malta", target: 6 });
  await searchEnded(p);
  ok(asked.length === 0, "an ordinary search asks nothing about details: " + asked.length);
  ok(
    (await p.evaluate(() => window.__requests.at(-1).sources.join())) === "google,outdoor",
    "and looks for outdoor coverage, as before",
  );
  ok(
    (await p.evaluate(() => results.every(l => l.source === undefined && l.indoor === undefined))) &&
      (await tags()) === "FLOOR: Malta | LAUNCH: Malta | SCOUT: Malta",
    "its locations have no source: " + (await tags()),
  );

  // Only "scout"
  await answerWith(["LAUNCH", "SCOUT", "FLOOR", "GEN1", "FAIL", "ODD", "WRONG"]);
  await p.check("#sourceScout");
  ok(
    (await p.textContent("#morePhotos .more-sum")) === "Any time, scout only" &&
      (await p.evaluate(() => document.getElementById("mapName").placeholder)) === "Malta: Scout only" &&
      (await p.evaluate(() => store.get("source"))) === "scout",
    "the summary and the map name say it, and it is saved: " + (await p.textContent("#morePhotos .more-sum")),
  );
  ok(
    /scout only/i.test(await p.textContent("#whatSummary")),
    "so does the line under step 2: " + (await p.textContent("#whatSummary")),
  );
  await search(p, { country: "Malta", target: 6 });
  await searchEnded(p);
  ok((await kindsFound()) === "FLOOR,SCOUT", 'only "scout" panoramas are kept: ' + (await kindsFound()));
  ok(
    (await p.evaluate(() => window.__requests.at(-1).sources.join())) === "google",
    "indoor coverage is looked for too",
  );
  const tally = await p.textContent("#tally");
  ok(
    /\d+ not scout/.test(tally) && /\d+ source not known/.test(tally) && /\d+ Gen 1/.test(tally),
    "the others are counted, those without an answer apart: " + tally,
  );
  ok(
    asked.length > 0 && asked.every(a => !a.id.startsWith("GEN1")),
    "a panorama that is left out anyway is not asked about",
  );
  ok(
    asked.every(
      a =>
        a.method === "POST" &&
        a.referer === "" &&
        a.url.startsWith("https://maps.googleapis.com/$rpc/") &&
        !a.url.includes("TESTKEY"),
    ),
    "the request goes to Google's map service without the key and without a referrer",
  );
  ok(
    asked.filter(a => a.id.startsWith("FAIL")).length ===
      2 * new Set(asked.filter(a => a.id.startsWith("FAIL")).map(a => a.id)).size,
    "a request that fails is made twice, then given up",
  );
  ok(
    (await p.evaluate(() => results.map(l => l.source + "/" + l.indoor))).every(x =>
      ["scout/false", "scout/true"].includes(x),
    ) &&
      (await p.evaluate(() =>
        locationFacts(results.find(l => l.indoor))
          .slice(-2)
          .join(),
      )) === "Source: scout,Indoor",
    "a location keeps its source and whether it is indoors, and its popup says so",
  );
  ok((await tags()) === "FLOOR: Malta | SCOUT: Malta", "without the tags ticked, no tags: " + (await tags()));
  await p.check("#tagSource");
  await p.check("#tagFloor");
  ok(
    (await tags()) === "FLOOR: Malta,Source: scout,Indoor | SCOUT: Malta,Source: scout",
    "the tags: " + (await tags()),
  );

  // The tags alone: every panorama is kept, with its word; without an answer, without the tags
  await p.check("#sourceAny");
  const before = asked.length;
  await answerWith(["LAUNCH", "SCOUT", "FLOOR", "ODD"]);
  await search(p, { country: "Malta", target: 40 });
  await searchEnded(p);
  ok(
    (await tags()) ===
      "FLOOR: Malta,Source: scout,Indoor | LAUNCH: Malta,Source: launch | ODD: Malta | SCOUT: Malta,Source: scout",
    "with the tags ticked and any source: " + (await tags()),
  );
  ok(
    asked.length > before &&
      (await p.evaluate(() => window.__requests.at(-1).sources.join())) === "google,outdoor",
    "the details are asked for the tags, and only outdoor coverage is looked for",
  );
  ok(
    (await p.evaluate(() => stats.sourceUnknown + stats.otherSource)) === 0,
    "nothing is left out for its source",
  );
  // A panorama whose details never come is kept too, without the tags. In a search of its own: it is kept
  // only after its request has failed twice, so in a search with the other kinds those filled every place
  // first now and then, and the test failed by chance (on GitHub, for d9abf0b's merge).
  await answerWith(["FAIL"]);
  await search(p, { country: "Malta", target: 3 });
  await searchEnded(p);
  ok(
    (await tags()) === "FAIL: Malta" && (await p.evaluate(() => results.length)) === 3,
    "without an answer about its source, a panorama is kept without the tags: " + (await tags()),
  );

  // Google stops answering: "Only scout" stops the search and says so
  await p.check("#sourceScout");
  await answerWith(["FAIL"]);
  await search(p, { country: "Malta", target: 3 });
  await searchEnded(p);
  const stopped = await p.evaluate(() => ({
    found: results.length,
    unknown: stats.sourceUnknown,
    text: document.getElementById("now").textContent + " " + document.getElementById("error").textContent,
  }));
  ok(
    stopped.found === 0 &&
      stopped.unknown >= 19 &&
      /stopped saying where its photos come from/.test(stopped.text),
    "after 20 requests in a row without an answer the search stops (the last is not counted): " +
      JSON.stringify(stopped),
  );

  // The setting: checked when read back, kept by the history and the settings, reset with the section
  const cleaned = await p.evaluate(() =>
    [{}, { source: "scout" }, { source: "launch" }, { source: 5 }].map(s => cleanSettings(s).source).join(),
  );
  ok(cleaned === "any,scout,any,any", "settings read back are checked: " + cleaned);
  ok(
    (await p.evaluate(() => loadHistory()[0].settings.source)) === "scout" &&
      (await p.evaluate(() => currentSettings().tagSource && currentSettings().tagFloor)),
    "the history keeps the source, the settings the tags",
  );
  ok(
    (await p.evaluate(() =>
      JSON.stringify(
        cleanLocationFields({ source: "scout", indoor: true }) &&
          [
            cleanLocationFields({ source: "scout", indoor: true }),
            cleanLocationFields({ source: "<img>", indoor: "yes" }),
          ].map(l => [l.source, l.indoor]),
      ),
    )) === '[["scout",true],[null,null]]',
    "a location read back from an unfinished search is checked",
  );
  await p.click('[data-reset="morePhotos"]');
  ok(
    (await p.isChecked("#sourceAny")) && (await p.evaluate(() => store.get("source"))) === "any",
    '"Reset to defaults" sets the source back to any',
  );
  await p.reload();
  await p.waitForFunction(() => map !== null);
  ok(
    (await p.isChecked("#sourceAny")) &&
      (await p.isChecked("#tagSource")) &&
      (await p.isChecked("#tagFloor")),
    "the choices are kept for the next visit",
  );

  // The help
  await p.click('[data-help="source"]');
  ok(/scout/.test(await p.textContent("#helpBody")), "the source has a help text");
  ok(errors.length === 0, "no page errors or blocked requests " + errors.join("; "));
  await b.close();
  console.log(fail ? `${fail} FAILED` : "ALL PASS");
  process.exit(fail ? 1 : 0);
})();
