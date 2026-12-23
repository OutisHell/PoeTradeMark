const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
require("../extension/src/common/url.js");

test("English names use direct DB pages even when a DB search would return the home page", () => {
  assert.equal(PTB.listingDbUrl("poe1", "en", "Kaom's Heart"), "https://poedb.tw/us/Kaoms_Heart");
  assert.equal(PTB.listingDbUrl("poe2", "en", "Heavy Belt"), "https://poe2db.tw/us/Heavy_Belt");
  assert.equal(PTB.listingDbUrl("poe1", "en", "Two-Stone Ring"), "https://poedb.tw/us/Two-Stone_Ring");
});

test("DB links use the listing's game and trade language, with one encoded item name", () => {
  for (const [game, realm, root] of [
    ["poe1", "kr", "https://poedb.tw/kr/"],
    ["poe2", "kr", "https://poe2db.tw/kr/"],
    ["poe1", "en", "https://poedb.tw/us/"],
    ["poe2", "br", "https://poe2db.tw/pt/"],
    ["poe1", "es", "https://poedb.tw/sp/"],
    ["poe2", "tw", "https://poe2db.tw/tw/"],
  ]) {
    const name = "Kaom's Heart & 무거운 허리띠 + #1";
    const href = PTB.listingDbUrl(game, realm, name);
    const url = new URL(href);
    assert.equal(url.href, href, "an existing link must compare equal on the next paint");
    assert.equal(url.origin + url.pathname, root + "search");
    assert.deepEqual([...url.searchParams], [["q", name]]);
    assert.equal(url.hash, "");
  }
});

for (const [site, path] of [
  ["poe.kakaogames.com/trade/search/Standard/abc", "/api/trade/fetch/items?query=abc"],
  ["poe2.kakaogames.com/kr/trade/search/poe2/Standard/abc", "/api/trade2/fetch/items?query=abc"],
]) test(site + " binds unique names and unmodified bases independently of PoB copy data", async () => {
  const cases = [
    [{ frameType: 3, name: "헤드헌터", baseType: "무거운 허리띠" }, "헤드헌터"],
    [{ frameType: 9, name: "고유 유물", baseType: "가죽 허리띠" }, "고유 유물"],
    [{ frameType: 10, name: "포일 장비", baseType: "가죽 허리띠" }, "포일 장비"],
    [{ frameType: 2, name: "종말 고리", baseType: "황금 반지" }, "황금 반지"],
    [{ frameType: 1, typeLine: "힘의 무거운 허리띠", baseType: "무거운 허리띠" }, "무거운 허리띠"],
    [{ frameType: 0, typeLine: "가죽 허리띠" }, "가죽 허리띠"],
    [{ frameType: 3, identified: false, name: "", baseType: "황금 반지" }, "황금 반지"],
    [{ frameType: "RunicUnique", name: "고유 장비", baseType: "반지" }, "고유 장비"],
    [{ rarity: "Rare", name: "임의 이름", typeLine: "[Ring|철제 반지]" }, "철제 반지"],
    [{ frameType: 1, typeLine: "힘의 장비" }, undefined],
  ];
  const result = cases.map(([item], i) => ({ id: String(i), item }));
  const rows = result.map(({ id }) => ({ dataset: { id } }));
  const document = new EventTarget();
  document.querySelectorAll = () => rows;
  const window = { fetch: async () => ({ ok: true, clone: () => ({ json: async () => ({ result }) }) }) };
  vm.runInNewContext(fs.readFileSync(require.resolve("../extension/src/content/listing-sample.js"), "utf8"), {
    location: new URL("https://" + site), URL, Event, window, XMLHttpRequest: class {}, document,
  });
  const ready = new Promise(resolve => document.addEventListener("ptb-listings-ready", resolve, { once: true }));
  await window.fetch(path);
  await ready;
  const bind = () => document.dispatchEvent(new Event("ptb-bind-listing-rows"));
  bind();
  assert.deepEqual(rows.map(row => row.dataset.ptbDbName), cases.map(([, name]) => name));
  rows[0].dataset.id = "unloaded";
  bind();
  assert.equal(rows[0].dataset.ptbDbName, undefined);
});
