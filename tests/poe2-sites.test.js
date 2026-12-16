const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../extension/src/common/url.js");
require("../extension/src/common/trade-region.js");
require("../extension/src/background/trade-search.js");
global.chrome = { runtime: { getURL: path => "chrome-extension://test/" + path } };

const sites = {
  kr: "poe2.kakaogames.com/kr", en: "pathofexile2.com", tw: "pathofexile2.tw",
  ...Object.fromEntries(["br", "ru", "th", "de", "fr", "es", "jp", "tr"].map(code => [code, "pathofexile2.com/" + code])),
};

test("the reported Korean Lead Trap bookmark opens on English trade with the exact saved conditions", async () => {
  const href = "https://poe2.kakaogames.com/kr/trade/search/poe2/Conquerors%20of%20Wraeclast/H4sIAAAAAAAACk2MQQrCMBREryKzDhKtLpqriJTafOFDm8bmByqhG_ceRDxaLyGpKJ3NDDO8SQhSSwwwCb0X7h0MAjVxqC8tYVKQuycYzI_XZn6-oRYgwJzSb6qdhcKVW6HhO7CFAY2-5YZlm4FqX5TlsdhpjemsYDnkfwsjQ6Tc_PEEukX2HTmpVuUqeusX79jBHLSesj7ZA5y-yQAAAA";
  const saved = PTB.parseTradeUrl(href);
  const original = await PTB.unpackTradeQuery(saved.searchId);
  assert.equal(original.type, "납 덫");
  const names = async (game, region) => require("../extension/src/assets/trade-names/" + game + "/" + region + ".json");
  const moved = await PTB.manualTradeDestination(PTB.currentTradeUrl(saved), "en", names);
  assert.equal(new URL(moved).host, "pathofexile2.com");
  const target = PTB.parseTradeUrl(moved);
  assert.equal(target.league, "Conquerors of Wraeclast");
  assert.deepEqual(await PTB.unpackTradeQuery(target.searchId), { ...original, type: "Lead Trap" });
  assert.equal(PTB.buildTradeUrl(saved), href);
});

test("Korean PoE2 bookmarks translate current trade names offline without changing the search", async () => {
  const names = async (game, region) => require("../extension/src/assets/trade-names/" + game + "/" + region + ".json");
  for (const [kr, en] of [
    [{ name: "벨문드의 탄띠", type: "추 허리띠" }, { name: "Belmund's Bandolier", type: "Loaded Belt" }],
    [{ name: "피의 요람", type: "빈혈 플라스크" }, { name: "Cradle of Blood", type: "Anemic Flask" }],
    [{ type: { option: "다홍색 펜던트", discriminator: "test" } }, { type: { option: "Scarlet Pendant", discriminator: "test" } }],
    [{ name: "도로의 전사" }, { name: "The Road Warrior" }],
    [{ type: "폭발 화살" }, { type: "Detonating Arrow" }],
    [{ name: "왕의 광분", type: "재껍질 부적" }, { name: "Fury of the King", type: "Ashbark Talisman" }],
  ]) {
    const filters = { status: { option: "online" }, stats: [{ type: "and", filters: [] }] };
    const token = await PTB.packTradeQuery({ ...kr, ...filters });
    const href = "https://poe2.kakaogames.com/kr/trade/search/poe2/Standard/" + token;
    const target = await PTB.manualTradeDestination(href, "en", names);
    assert.equal(PTB.parseTradeUrl(target).realm, "en");
    assert.deepEqual(await PTB.unpackTradeQuery(PTB.parseTradeUrl(target).searchId), { ...en, ...filters });
    const back = await PTB.manualTradeDestination(PTB.tradeRegion.stripOverride(target), "kr", names);
    assert.deepEqual(await PTB.unpackTradeQuery(PTB.parseTradeUrl(back).searchId), { ...kr, ...filters });
  }
});

test("legacy Korean spellings are readable but ambiguous bare bases are never guessed", async () => {
  const names = async (_, region) => require("../extension/src/assets/trade-names/poe2/" + region + ".json");
  const move = async type => PTB.manualTradeDestination("https://poe2.kakaogames.com/kr/trade/search/poe2/Standard/" +
    await PTB.packTradeQuery({ type }), "en", names);
  const moved = await move("쓰러진 대곤봉");
  assert.deepEqual(await PTB.unpackTradeQuery(PTB.parseTradeUrl(moved).searchId), { type: "Felled Greatclub" });
  await assert.rejects(move("재껍질 부적"), { code: "ambiguous-item", field: "type", value: "재껍질 부적" });
  await assert.rejects(move("unknown"), { code: "unknown-item", field: "type", value: "unknown" });
});

test("old PoE2 links open on the new site without changing the saved identity", () => {
  const old = "https://jp.pathofexile.com/trade2/search/poe2/Standard/xyz";
  const mark = PTB.parseTradeUrl(old);
  assert.equal(PTB.currentTradeUrl(mark), "https://pathofexile2.com/jp/trade/search/poe2/Standard/xyz");
  assert.equal(PTB.buildTradeUrl(mark), old);
  for (const href of ["https://www.pathofexile2.com/fr/trade/search/poe2/Standard/xyz",
    "https://www.pathofexile2.tw/trade/search/poe2/Standard/xyz", "https://jp.pathofexile.com/trade/search/Standard/xyz"]) {
    assert.equal(PTB.currentTradeUrl(PTB.parseTradeUrl(href)), href);
  }
});

test("Turkish is a PoE2 destination only, and Taiwan stays isolated", async () => {
  const global = "https://pathofexile2.com/trade/search/poe2/Standard/xyz";
  const poe1 = "https://www.pathofexile.com/trade/search/Standard/xyz";
  assert.equal(PTB.tradeRegion.tradeUrl(global, "tr"), global.replace("/trade/", "/tr/trade/"));
  assert.equal(PTB.tradeRegion.tradeUrl(poe1, "tr"), null);
  assert.equal(PTB.tradeRegion.tradeUrl(global.replace(".com", ".tw"), "en"), null);
  const redirects = PTB.tradeRegion.rules("tr").filter(r => r.action.type === "redirect");
  assert.ok(redirects.some(r => new RegExp(r.condition.regexFilter).test(global)));
  assert.ok(!redirects.some(r => new RegExp(r.condition.regexFilter).test(poe1)));
});

test("PoE2 regional searches and exchanges keep the league, language and state", () => {
  for (const [realm, site] of Object.entries(sites)) {
    for (const type of ["search", "exchange"]) {
      const href = "https://" + site + "/trade/" + type + "/poe2/Hardcore%20Standard/abc";
      const info = PTB.parseTradeUrl(href);
      assert.equal(info?.game, "poe2", href);
      assert.equal(info.realm, realm);
      assert.equal(PTB.buildTradeUrl(info), href);
      assert.equal(PTB.gameFromUrl("https://" + site + "/trade"), "poe2");
    }
  }
  for (const bad of ["pathofexile2.com/account", "pathofexile2.com/de/trade2027", "pathofexile2.com.evil.test/trade",
    "poe2.kakaogames.com/kr/community", "pathofexile2.com/api/trade/search/poe2/Standard"]) {
    assert.equal(PTB.gameFromUrl("https://" + bad), null);
  }
});

test("PoE2 profiles and manual region changes use path language even on one domain", async () => {
  const token = await PTB.packTradeQuery({ type: "Goldring", status: { option: "online" } });
  const href = "https://pathofexile2.com/de/trade/search/poe2/Standard/" + token;
  const names = async (_, code) => ({ type: [{ de: "Goldring", fr: "Bague en or" }[code]] });
  const moved = await PTB.manualTradeDestination(href, "fr", names);
  assert.equal(PTB.parseTradeUrl(moved).realm, "fr");
  assert.equal((await PTB.unpackTradeQuery(PTB.parseTradeUrl(moved).searchId)).type, "Bague en or");
  const profile = await PTB.profileTradeUrl(href, "fr", { league: "New", status: "any" }, names);
  assert.deepEqual(await PTB.tradeSnapshot(profile), { code: "fr", profile: { game: "poe2", league: "New", status: "any" } });
  const rules = PTB.tradeRegion.rules("kr");
  const action = url => rules.filter(r => new RegExp(r.condition.regexFilter).test(url)).sort((a,b) => b.priority - a.priority)[0]?.action.type;
  assert.equal(action(href), "redirect");
  assert.equal(action(moved), "allow");
  assert.equal(action("https://poe2.kakaogames.com/kr/trade/search"), undefined);
  assert.equal(action("https://pathofexile2.com/de/community"), undefined);
});
