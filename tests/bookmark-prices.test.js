const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../extension/src/common/storage.js");
require("../extension/src/common/rates.js");
require("../extension/src/common/bookmark-prices.js");

test("group totals count one effective price per bookmark and exclude unpriced items", () => {
  const lowPrice = { amount: 4, currency: "chaos" };
  const { totals, prices } = PTB.bookmarkTotals([
    { lowPrice }, { lowPrice }, { lowPrice, manualPrice: { amount: 1.25, currency: "divine" } },
    { manualPrice: { amount: 0.5, currency: "divine" } }, { lowPrice: null }, {},
  ]);
  assert.deepEqual([...totals], [["chaos", 8], ["divine", 1.75]]);
  assert.equal(prices.length, 4);
  assert.equal(PTB.bookmarkTotals([{}]).totals.size, 0);
});

test("each league contributes at its own rate, with no intermediate rounding", async t => {
  const get = t.mock.method(PTB.rates, "get", async (league, game) => {
    assert.equal(game, "poe2");
    return { values: { divine: 1, chaos: league === "Standard" ? 0.01 : 0.025 } };
  });
  const prices = [
    { amount: 10, currency: "chaos", league: "Standard" },
    { amount: 1.5, currency: "divine", league: "Standard" },
    { amount: 2, currency: "chaos", league: "League" },
    { amount: 6, currency: "chaos", league: "League" },
  ];
  const divine = await PTB.convertBookmarkTotal(prices, "divine", "poe2");
  assert.equal(PTB.rates.formatAmount(divine, true), "1.8");
  assert.equal(get.mock.callCount(), 2);
  assert.equal(await PTB.convertBookmarkTotal(prices, "chaos", "poe2"), 168);
  assert.equal(get.mock.callCount(), 3);
  assert.equal(PTB.rates.formatAmount(0.1 + 0.2), "0.3");
  assert.equal(PTB.rates.formatAmount(0.00001234, true), "0.0000123");
});

test("same-currency totals need no rates and missing rates never produce a partial conversion", async t => {
  const get = t.mock.method(PTB.rates, "get", async () => null);
  const same = [{ amount: 3, currency: "chaos", league: "Standard" }];
  assert.equal(await PTB.convertBookmarkTotal(same, "chaos", "poe1"), 3);
  assert.equal(get.mock.callCount(), 0);
  const mixed = [...same, { amount: 2, currency: "divine", league: "Standard" }];
  assert.equal(await PTB.convertBookmarkTotal(mixed, "chaos", "poe1"), null);
});

test("groups share concurrent league fetches without mixing games or leagues", async () => {
  const requests = [];
  global.chrome = {
    storage: { local: { async get() { return {}; }, async set() {} } },
    runtime: { sendMessage({ url }, reply) {
      requests.push(url);
      reply({ ok: true, json: { lines: [] } });
    } },
  };
  const bundles = await Promise.all(["Standard", "Test", "Standard"].map(league => PTB.rates.get(league, "poe1")));
  assert.equal(requests.length, 2);
  assert.equal(bundles[0], bundles[2]);
  assert.equal(bundles[1].league, "Test");
  assert.equal(await PTB.rates.get("Standard", "poe1"), bundles[0]);
  assert.equal((await PTB.rates.get("Standard", "poe2")).game, "poe2");
  assert.equal(requests.length, 3);
});
