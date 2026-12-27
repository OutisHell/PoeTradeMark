const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
require("../extension/src/common/url.js");
require("../extension/src/common/storage.js");

beforeEach(() => {
  const saved = { bookmarks: [{ id: "old", title: "Map" }, { id: "two", game: "poe2", title: "Map" }] };
  global.chrome = {
    storage: { local: {
      async get(keys) { return Object.fromEntries(keys.map((key) => [key, structuredClone(saved[key])])); },
      async set(patch) { Object.assign(saved, structuredClone(patch)); },
    } },
    runtime: {
      async sendMessage({ action, args }) {
        const result = await PTB.bookmarkChanges[action](...args);
        return { ok: true, result };
      },
    },
  };
});

test("deleting a group removes its confirmed members, order and recent shortcut, unlike ungrouping", async () => {
  const group = await PTB.folders.group("old", null, "Boots");
  const mark = await PTB.storage.add({ game: "poe1", title: "Second" });
  await PTB.storage.move(mark.id, group.id);
  const other = await PTB.storage.add({ game: "poe1", title: "Keep" });
  const remove = ids => PTB.folders.delete("poe1", "default", group.id, ids);
  const before = await PTB.storage.listView("poe1");
  assert.equal(before.recentGroupId, group.id);
  await assert.rejects(remove(["old"])); // A member arrived after the confirmation opened.
  await assert.rejects(remove(["old", "two"]));
  assert.deepEqual(await PTB.storage.listView("poe1"), before);
  await remove(["old", mark.id]);
  const view = await PTB.storage.listView("poe1");
  assert.deepEqual(view.bookmarks.map(b => b.id), [other.id]);
  assert.deepEqual(view.folders, []);
  assert.deepEqual(view.rootOrder, [other.id]);
  const saved = await chrome.storage.local.get(["bookmarkRootOrder", "bookmarkRecentGroups"]);
  assert.deepEqual(saved.bookmarkRootOrder.poe1, [other.id]);
  assert.equal(saved.bookmarkRecentGroups.poe1, undefined);
  assert.equal((await PTB.storage.list("poe2"))[0].id, "two");
  const empty = await PTB.folders.add("poe1", "Empty");
  await PTB.folders.delete("poe1", "default", empty.id, []);
  assert.deepEqual(await PTB.folders.list("poe1"), []);
});

test("batch delete is scoped to the active collection and keeps the group and unselected rows", async () => {
  const group = await PTB.folders.group("old", null, "Boots");
  const keep = await PTB.storage.add({ game: "poe1", title: "Keep" });
  await PTB.storage.move(keep.id, group.id);
  const loose = await PTB.storage.add({ game: "poe1", title: "Loose" });
  const remove = ids => PTB.storage.editSelected("poe1", "default", ids, { kind: "delete" });
  await assert.rejects(remove(["old", "two"]));
  await assert.rejects(remove(["old", "gone"]));
  await PTB.collections.add("poe1", "Other");
  await assert.rejects(remove(["old"]));
  await assert.rejects(PTB.folders.delete("poe1", "default", group.id, ["old", keep.id]));
  await PTB.collections.select("poe1", "default");
  await remove(["old", loose.id]);
  const view = await PTB.storage.listView("poe1");
  assert.deepEqual(view.bookmarks.map(b => b.id), [keep.id]);
  assert.equal(view.bookmarks[0].folderId, group.id);
  assert.deepEqual(view.rootOrder, [group.id]);
  assert.equal(view.recentGroupId, group.id);
  assert.equal((await PTB.storage.list("poe2"))[0].id, "two");
});

test("opening a bookmark updates only that item, and a confirmed empty search clears its price", async () => {
  const search = PTB.parseTradeUrl("https://poe.kakaogames.com/trade/search/Covens/same");
  const href = PTB.buildTradeUrl(search);
  const price = (amount, at) => ({ amount, currency: "divine", at });
  const original = await PTB.storage.add({ ...search, title: "First", lowPrice: price(65, 1) });
  await PTB.collections.add("poe1", "Build");
  const copy = await PTB.storage.add({ ...search, title: "Copy" });
  assert.equal(copy.lowPrice, undefined);
  const prices = async () => (await chrome.storage.local.get(["bookmarks"])).bookmarks
    .filter(mark => mark.searchId === "same").map(mark => mark.lowPrice);
  await PTB.storage.recordBookmarkPrice(copy.id, href, price(72, 2));
  assert.deepEqual(await prices(), [price(72, 2), price(65, 1)]);
  await PTB.storage.recordBookmarkPrice(copy.id, href, null, 4);
  await PTB.storage.recordBookmarkPrice(copy.id, href, price(30, 3));
  await PTB.storage.recordBookmarkPrice(original.id, href + "different", null, 5);
  assert.deepEqual(await prices(), [null, price(65, 1)]);
  await PTB.storage.recordBookmarkPrice(copy.id, href, price(76, 6));
  assert.deepEqual(await prices(), [price(76, 6), price(65, 1)]);
});

test("a manual price survives new listings, empty results and renames until explicitly unlocked", async () => {
  const search = PTB.parseTradeUrl("https://poe.kakaogames.com/trade/search/Covens/same");
  const href = PTB.buildTradeUrl(search);
  const lowPrice = { amount: 12, currency: "chaos", at: 1 };
  const manualPrice = { amount: 1.5, currency: "divine" };
  const other = await PTB.storage.add({ ...search, title: "Other" });
  const { id } = await PTB.storage.add({ ...search, title: "First", lowPrice });
  const read = async id => (await PTB.storage.list("poe1")).find(b => b.id === id);
  await PTB.storage.update(id, { manualPrice });
  await PTB.storage.update(id, { title: "Renamed" });
  const fresh = { amount: 5, currency: "chaos", at: 2 };
  await PTB.storage.recordBookmarkPrice(id, href, fresh);
  await PTB.storage.recordBookmarkPrice(id, href, null, 3);
  await PTB.storage.recordBookmarkPrice(other.id, href, fresh);
  assert.deepEqual(PTB.bookmarkPrice(await read(id)), manualPrice);
  assert.deepEqual((await read(id)).lowPrice, lowPrice);
  assert.deepEqual(PTB.bookmarkPrice(await read(other.id)), fresh);
  await PTB.storage.update(id, { manualPrice: null });
  assert.deepEqual(PTB.bookmarkPrice(await read(id)), lowPrice);
  await PTB.storage.recordBookmarkPrice(id, href, fresh);
  assert.deepEqual(PTB.bookmarkPrice(await read(id)), fresh);
});

test("an invalid manual price cannot overwrite the saved bookmark", async () => {
  for (const manualPrice of [{ amount: -1, currency: "chaos" }, { amount: Infinity, currency: "divine" },
    { amount: 0, currency: "chaos" }, { amount: 1, currency: "" }]) {
    await assert.rejects(PTB.storage.update("old", { title: "Changed", manualPrice }));
  }
  assert.equal((await PTB.storage.list("poe1"))[0].title, "Map");
});

test("deleting a bookmark prunes stale stored order IDs without changing the other game", async () => {
  const mark = await PTB.storage.add({ game: "poe1", title: "Disposable" });
  await chrome.storage.local.set({ bookmarkRootOrder: { poe1: ["gone", mark.id, "old"], poe2: ["two"] } });
  await PTB.storage.remove(mark.id);
  assert.deepEqual((await chrome.storage.local.get(["bookmarkRootOrder"])).bookmarkRootOrder,
    { poe1: ["old"], poe2: ["two"] });
});

test("selects new collections and displays each game's active collection away from trade", async () => {
  const list = await PTB.collections.add("poe1", "  Maps  ");
  assert.equal(list.name, "Maps");
  const empty = await PTB.storage.listView("poe1");
  assert.equal(empty.collectionId, list.id);
  assert.deepEqual(empty.bookmarks, []);
  const map = await PTB.storage.add({ title: "Map", game: "poe1", host: "www.pathofexile.com" });
  assert.equal(map.title, "Map");
  assert.equal(map.collectionId, list.id);
  assert.deepEqual((await PTB.storage.list(null)).map((item) => item.id), [map.id, "two"]);
  await PTB.collections.rename("poe1", list.id, "League");
  assert.equal((await PTB.storage.listView("poe1")).collections[0].name, "League");
  await assert.rejects(PTB.collections.select("poe2", list.id));
  await PTB.collections.rename("poe1", "default", "Original maps");
  await PTB.collections.select("poe1", "default");
  assert.equal((await PTB.storage.listView("poe1")).defaultCollection.name, "Original maps");
  assert.deepEqual((await PTB.storage.listView("poe1")).rootOrder, ["old"]);
  assert.deepEqual((await PTB.storage.list(null)).map((item) => item.id), ["old", "two"]);
});

test("deleting the starting collection removes only its game data and keeps subsequent saves reachable", async () => {
  const group = await PTB.folders.group("old", null, "Old group");
  const other = await PTB.collections.add("poe1", "Build");
  const item = await PTB.storage.add({ game: "poe1", title: "Boots" });
  await PTB.collections.select("poe1", "default");
  await PTB.collections.remove("poe1", "default");
  const view = await PTB.storage.listView("poe1");
  assert.equal(view.defaultCollection, null);
  assert.equal(view.collectionId, other.id);
  assert.deepEqual(view.rootOrder, [item.id]);
  assert.deepEqual((await PTB.storage.list("poe2")).map((b) => b.id), ["two"]);
  await assert.rejects(PTB.collections.select("poe1", "default"));
  await assert.rejects(PTB.collections.move("poe1", item.id, "default"));
  await assert.rejects(PTB.collections.rename("poe1", "default", "Restored"));
  const saved = await chrome.storage.local.get(["bookmarks", "bookmarkFolders", "bookmarkRecentGroups"]);
  assert.ok(!saved.bookmarks.some((b) => b.id === "old"));
  assert.ok(!saved.bookmarkFolders.some((f) => f.id === group.id));
  assert.equal(saved.bookmarkRecentGroups.poe1, undefined);
  await PTB.collections.remove("poe1", other.id);
  const fresh = await PTB.storage.listView("poe1");
  assert.equal(await PTB.storage.hasCollection("poe1"), false);
  assert.equal(await PTB.storage.hasCollection("poe2"), true);
  assert.equal(fresh.defaultCollection, null);
  assert.equal(fresh.collectionId, null);
  assert.deepEqual(fresh.bookmarks, []);
  await assert.rejects(PTB.storage.add({ game: "poe1", title: "No collection" }));
  await assert.rejects(PTB.folders.add("poe1", "No collection"));
  assert.equal((await PTB.storage.listView("poe2")).collectionId, "default");
  const created = await PTB.collections.add("poe1", "New build");
  assert.equal(await PTB.storage.hasCollection("poe1"), true);
  const next = await PTB.storage.add({ game: "poe1", title: "First" });
  assert.equal(next.collectionId, created.id);
  assert.equal((await PTB.storage.listView("poe1")).defaultCollection, null);
  assert.deepEqual((await PTB.storage.listView("poe1")).rootOrder, [next.id]);
});

test("groups, recent destinations and root order stay inside each collection", async () => {
  const legacyGroup = await PTB.folders.add("poe1", "Group");
  const list = await PTB.collections.add("poe1", "Build");
  const item = await PTB.storage.add({ title: "New", game: "poe1", host: "www.pathofexile.com" });
  await assert.rejects(PTB.folders.group(item.id, "old", "Cross"));
  await assert.rejects(PTB.storage.move(item.id, legacyGroup.id));
  const group = await PTB.folders.group(item.id, null, "Group");
  assert.equal(group.name, "Group");
  assert.equal(group.collectionId, list.id);
  assert.equal((await PTB.storage.listView("poe1")).recentGroupId, group.id);
  await PTB.storage.placeRoot("poe1", item.id, legacyGroup.id, true);
  assert.equal((await PTB.storage.list("poe1"))[0].folderId, group.id);
  await PTB.storage.placeRoot("poe1", item.id, group.id, true);
  await PTB.collections.select("poe1", "default");
  const initial = await PTB.storage.listView("poe1");
  assert.equal(initial.recentGroupId, legacyGroup.id);
  assert.deepEqual(initial.rootOrder, ["old", legacyGroup.id]);
  await PTB.storage.placeRoot("poe1", "old", legacyGroup.id, true);
  await PTB.collections.select("poe1", list.id);
  assert.deepEqual((await PTB.storage.listView("poe1")).rootOrder, [group.id, item.id]);
});
