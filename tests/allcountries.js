// "Show all countries" (Map Generation Tool, src/app.js): off by default, only countries with official
// coverage along roads can be chosen; ticked, every country, for searches of "scout" panoramas in countries
// without car coverage. Unticked again, those countries leave the choice. Kept for the next visit, in
// settings read back and in the history. Unofficial offers every country anyway and has no switch.
const { chromium } = require("./pw.js");
const { openPage, search, searchEnded, chooseCountry } = require("./helpers.js");
const { UNOFFICIAL } = require("./site.js");
(async () => {
  const b = await chromium.launch();
  let fail = 0;
  const ok = (c, m) => {
    console.log((c ? "PASS " : "FAIL ") + m);
    if (!c) fail++;
  };
  const { page: p, errors } = await openPage(b);
  const suggests = async text => {
    await p.fill("#country", text);
    const names = await p.evaluate(() =>
      [...document.querySelectorAll("#countryList li")].map(li => li.textContent),
    );
    await p.fill("#country", "");
    return names;
  };

  // Off by default: Tanzania (trekker coverage, no cars) is not offered
  ok(
    (await p.isVisible("#allCountriesBox")) && !(await p.isChecked("#allCountries")),
    "the switch is there, off",
  );
  ok(!(await suggests("Tanzania")).some(n => /Tanzania/.test(n)), "off: Tanzania is not offered");
  ok(
    (await suggests("Malta")).some(n => /Malta/.test(n)),
    "off: Malta is",
  );
  ok(
    (await suggests("Tanzania")).join() === "No country with official Street View matches",
    "and the list says no country with official Street View matches",
  );
  await chooseCountry(p, "Tanzania");
  ok((await p.evaluate(() => chosenCountries.join())) === "", "off: Tanzania cannot be added");
  await p.check("input[name=scope][value=continent]");
  ok(await p.isHidden("#allCountriesBox"), "hidden for a continent");
  await p.check("input[name=scope][value=world]");
  ok(await p.isHidden("#allCountriesBox"), "and for the whole world");
  await p.check("input[name=scope][value=countries]");

  // On: Tanzania can be chosen and searched
  await p.check("#allCountries");
  ok(
    (await suggests("Tanzania")).some(n => /Tanzania/.test(n)),
    "on: Tanzania is offered",
  );
  ok((await suggests("Qqq")).join() === "No country or territory matches", "on: the list says any country");
  ok((await p.evaluate(() => localStorage.getItem("mapgen.allCountries"))) === "true", "the switch is saved");
  await p.evaluate(() => {
    let n = 0;
    window.__sv = req => ({
      id: "ALLC" + n++,
      lat: req.location.lat,
      lng: req.location.lng,
      links: [{ heading: 0, description: "" }],
    });
  });
  await search(p, { country: "Tanzania", target: 3 });
  await searchEnded(p);
  const found = await p.evaluate(() => results.map(l => l.cc).join());
  ok(found === "TZ,TZ,TZ", "a search in Tanzania finds locations there: " + found);

  // With several countries and one of Vali's maps, the table says Tanzania gets none
  await p.evaluate(() => {
    chosenCountries = ["DE", "TZ"];
    whereChanged();
  });
  ok(
    /so they get none: Tanzania/.test(await p.textContent("#sharesNote")),
    "with Vali's map: " + (await p.textContent("#sharesNote")),
  );

  // Kept for the next visit
  await p.reload();
  ok(
    (await p.isChecked("#allCountries")) && (await p.evaluate(() => chosenCountries.join())) === "DE,TZ",
    "after a reload: still on, Tanzania still chosen",
  );

  // Off again: Tanzania leaves the choice, Germany stays
  await p.uncheck("#allCountries");
  ok((await p.evaluate(() => chosenCountries.join())) === "DE", "unticked: Tanzania is removed");
  ok((await p.evaluate(() => localStorage.getItem("mapgen.allCountries"))) === "false", "and that is saved");

  // Settings read back, the history
  const s = await p.evaluate(() => ({
    off: cleanSettings({ countries: ["TZ", "DE"] }).countries.join(),
    on: cleanSettings({ countries: ["TZ", "DE"], allCountries: true }).countries.join(),
    flag: [cleanSettings({}).allCountries, cleanSettings({ allCountries: "yes" }).allCountries].join(),
  }));
  ok(s.off === "DE", "settings without the switch: Tanzania left out: " + s.off);
  ok(s.on === "TZ,DE", "with it: kept: " + s.on);
  ok(s.flag === "false,false", "settings from before: off");
  await p.evaluate(() => applySettings(cleanSettings({ countries: ["TZ"], allCountries: true })));
  ok(
    (await p.isChecked("#allCountries")) && (await p.evaluate(() => chosenCountries.join())) === "TZ",
    "settings from the history tick the switch and choose Tanzania",
  );
  ok(
    (await p.evaluate(() => currentSettings().allCountries)) === true,
    "and the settings of a search keep the switch",
  );

  // Unofficial: every country anyway, no switch
  const { page: u, errors: uErrors } = await openPage(b, "ok", null, UNOFFICIAL);
  await u.fill("#country", "Tanzania");
  ok(
    (await u.$("#allCountries")) === null &&
      (await u.evaluate(() =>
        [...document.querySelectorAll("#countryList li")].some(li => /Tanzania/.test(li.textContent)),
      )),
    "Unofficial: no switch, Tanzania offered",
  );

  ok(errors.length === 0 && uErrors.length === 0, "no page errors " + [...errors, ...uErrors].join(" | "));
  await b.close();
  console.log(fail ? `${fail} FAILED` : "ALL PASS");
})();
