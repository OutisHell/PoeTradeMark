const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.resolve(__dirname, "../extension");
const asset = name => JSON.parse(fs.readFileSync(path.join(root, "src/assets", name), "utf8"));

function offlineWorker() {
  const external = [];
  const context = vm.createContext({ URL, PTB: {}, atob, TextDecoder, Uint8Array, AbortSignal, Response, DecompressionStream,
    chrome: { runtime: { getURL: name => "chrome-extension://test/" + name } },
    fetch: async url => {
      const resource = new URL(url);
      if (resource.protocol !== "chrome-extension:") { external.push(resource.href); return new Response(null, { status: 403 }); }
      return new Response(fs.readFileSync(path.join(root, resource.pathname.slice(1))));
    },
  });
  const imports = fs.readFileSync(path.join(root, "src/background/sw.js"), "utf8").split("\n")[0];
  for (const [, file] of imports.matchAll(/"([^"]+)"/g)) {
    if (!/pob-|trade-search|trade-categories|common\/url|common\/trade-region/.test(file)) continue;
    vm.runInContext(fs.readFileSync(path.join(root, "src/background", file), "utf8"), context);
  }
  return { PTB: context.PTB, external };
}

// Optional full audit using the same offline snapshots as harvest-pob-trade,
// plus {poe1,poe2}-{ko,en}-items.json. No network access from the tests.
if (process.env.PTB_POB_SNAPSHOT) {
  for (const game of ["poe1", "poe2"]) {
    test(game + " matches every Korean unique title and reads the current trade templates", async () => {
      const { PTB, external } = offlineWorker();
      const entries = (lang, kind) => JSON.parse(fs.readFileSync(path.join(process.env.PTB_POB_SNAPSHOT,
        game + "-" + lang + "-" + kind + ".json"), "utf8")).result.flatMap(group => group.entries);
      const uniques = lang => entries(lang, "items").filter(t => t.name && t.flags?.unique);
      const ko = uniques("ko"), en = uniques("en");
      assert.ok(ko.length && ko.length === en.length);
      for (const [i, item] of ko.entries()) {
        const text = await PTB.pobItemText({ name: item.name, baseType: item.type, rarity: "Unique",
          ilvl: 79, simple: true, mods: [{ description: "화염 저항 +34%", kind: "explicit", hash: "stat.explicit.stat_3372524247" }] },
          "poe.kakaogames.com", game);
        assert.equal(text, ["Rarity: Unique", en[i].name, en[i].type, "--------", "Item Level: 79",
          "--------", "+34% to Fire Resistance"].join("\n"), item.text);
      }
      const translate = await PTB.pobStats(game, "kr"), field = await PTB.pobFields("kr", game);
      const english = new Map(entries("en", "stats").map(row => [row.id, row.text]));
      const rows = entries("ko", "stats").filter(row => /^(explicit|implicit|enchant|rune|skill)\./.test(row.id));
      assert.ok(rows.length);
      for (const { id, text } of rows) {
        // Repeated placeholders can represent the same underlying roll.
        // The tests below separately check distinct rolls and their order.
        const description = text.replace(/ *\(특정\)$/, "").replaceAll("#", "17");
        if (id.startsWith("skill.")) assert.equal(field(description), english.get(id).replaceAll("#", "17"), id);
        else assert.doesNotMatch(await translate({ hash: "stat." + id, description }), /[가-힣#]|\{\d+\}/, id);
      }
      assert.deepEqual(external, []);
    });
  }
}

test("a German trade result copies in English even if every remote request returns 403", async () => {
  const { PTB, external } = offlineWorker();
  const raw = ["Gegenstandsklasse: Ringe", "Seltenheit: Normal", "Goldring", "--------",
    "Gegenstandsstufe: 84", "--------", "Fügt 3 bis 7 physischen Schaden hinzu", "--------", "+15% zu Feuer- und Kältewiderstand"].join("\n");
  const item = { name: "", baseType: "Goldring", typeLine: "Goldring", rarity: "Normal", ilvl: 84,
    nativeText: Buffer.from(raw).toString("base64"), mods: [
      { hash: "stat.explicit.stat_1940865751", description: "Fügt 3 bis 7 physischen Schaden hinzu" },
      { hash: "stat.implicit.stat_2915988346", description: "+15% zu Feuer- und Kältewiderstand" }] };
  const text = await PTB.pobItemText(item, "de.pathofexile.com", "poe1");
  assert.match(text, /Rarity: Normal\nGold Ring/);
  assert.match(text, /Item Level: 84/);
  assert.match(text, /Adds 3 to 7 Physical Damage/);
  assert.match(text, /\+15% to Fire and Cold Resistances \(implicit\)/);
  await assert.rejects(() => PTB.pobItemText(null, "de.pathofexile.com", "poe1"));
  assert.deepEqual(external, []);
});


async function captureListing(item, game = "poe1") {
  const poe2 = game === "poe2";
  const document = new EventTarget();
  class Template extends EventTarget { dataset = {}; }
  const response = { result: [{ id: "ring", item }] };
  const window = { fetch: async () => ({ ok: true, clone: () => ({ json: async () => response }) }) };
  vm.runInNewContext(fs.readFileSync(require.resolve("../extension/src/content/listing-sample.js"), "utf8"), {
    location: new URL(poe2 ? "https://poe2.kakaogames.com/kr/trade/search/poe2/Covens/test" :
      "https://poe.kakaogames.com/trade/search/Covens/test"), URL, Event,
    window, XMLHttpRequest: class {}, HTMLTemplateElement: Template, document,
  });
  const collected = new Promise(resolve => document.addEventListener("ptb-listings-ready", resolve, { once: true }));
  await window.fetch(poe2 ? "/api/trade2/fetch/ring?query=test" : "/api/trade/fetch/ring?query=test");
  await collected;
  function read(request) {
    const template = new Template();
    template.dataset.request = JSON.stringify({ game: "trade", league: "Covens", ...request });
    const event = new Event("ptb-read-pob-item");
    Object.defineProperty(event, "target", { value: template });
    document.dispatchEvent(event);
    return JSON.parse(template.dataset.result);
  }
  return read({ game: poe2 ? "trade2" : "trade", id: "ring" });
}

test("captures the Korean ring from the already loaded result, including its exact mana roll", async () => {
  const snapshot = await captureListing({
    name: "리그월드의 문양", baseType: "쌍보석 반지", ilvl: 80, frameType: 3,
    requirements: [{ name: "레벨", type: 62, values: [["20", 0]] }],
    implicitMods: [{ description: "화염 및 냉기 저항 +15%", hash: "stat.implicit.stat_2915988346" }],
    explicitMods: [
      { description: "처치 시 10레벨 영체 늑대 소환 발동", hash: "stat.explicit.stat_1468606528" },
      { description: "마나 재생 속도 25% 증가", hash: "stat.explicit.stat_789117908", mods: [{ magnitudes: [{ min: "20", max: "30" }] }] },
    ],
    extended: { hashes: { implicit: [["implicit.stat_2915988346", [0]]],
      explicit: [["explicit.stat_1468606528", [1]], ["explicit.stat_789117908", [0]]] } },
  });
  const { PTB, external } = offlineWorker();
  const text = await PTB.pobItemText(snapshot, "poe.kakaogames.com", "poe1");
  assert.match(text, /Rigwald's Crest\nTwo-Stone Ring/);
  assert.match(text, /Level: 20/);
  assert.match(text, /Item Level: 80/);
  assert.match(text, /\+15% to Fire and Cold Resistances/);
  assert.match(text, /Trigger Level 10 Summon Spectral Wolf on Kill/);
  assert.match(text, /25% increased Mana Regeneration Rate/);
  assert.deepEqual(external, []);
});

test("structured Korean uniques recognize each equipment heading without losing rolls", async () => {
  const { PTB, external } = offlineWorker();
  for (const [category, name, baseType, unique, base] of [
    ["반지", "앤드바리우스", "황금 반지", "Andvarius", "Gold Ring"],
    ["목걸이", "별의 보석", "별의 목걸이", "Astramentis", "Stellar Amulet"],
    ["허리띠", "벨문드의 탄띠", "추 허리띠", "Belmund's Bandolier", "Loaded Belt"],
    ["투구", "깊은 심연", "골리앗 대헬름", "Abyssus", "Goliath Greathelm"],
    ["갑옷", "검은끈", "모피 판금 갑옷", "Blackbraid", "Fur Plate"],
    ["장화", "앗지리의 걸음", "단단히 묶은 장화", "Atziri's Step", "Cinched Boots"],
    ["장갑", "겨울의 손아귀", "굳건한 팔보호구", "Grip of Winter", "Firm Bracers"],
    ["활", "죽음의 하프", "이중시위 활", "Death's Harp", "Dualstring Bow"],
    ["마법봉", "아도니아의 자아", "착취 마법봉", "Adonia's Ego", "Siphoning Wand"],
    ["방패", "체르노보그의 기둥", "검은강철 거대 방패", "Chernobog's Pillar", "Blacksteel Tower Shield"],
    ["화살통", "질식의 진노", "넓은 촉 화살통", "Asphyxia's Wrath", "Broadhead Quiver"],
    ["석궁", "선대의 쇠뇌", "관통 석궁", "Ancestral Arbalest", "Piercing Crossbow"],
    ["한손 철퇴", "브루투스의 리드 스프링클러", "모닝스타", "Brutus' Lead Sprinkler", "Morning Star"],
  ]) {
    const listing = { name, baseType, frameTypeId: "Unique", itemLevel: 80,
      properties: [{ name: category, values: [], displayMode: 0 }], explicitMods: ["화염 저항 +34%"] };
    const item = await captureListing(listing, "poe2");
    assert.equal(await PTB.pobItemText(item, "poe2.kakaogames.com", "poe2"),
      ["Rarity: Unique", unique, base, "--------", "Item Level: 80", "--------", "+34% to Fire Resistance"].join("\n"), category);
  }
  assert.deepEqual(external, []);
});

for (const game of ["poe1", "poe2"]) {
  test(game + " keeps weapon ranges, requirements and socket order without native copy text", async () => {
    const { PTB } = offlineWorker();
    const poe1 = game === "poe1";
    const listing = { name: "죽음의 하프", baseType: poe1 ? "죽음의 활" : "이중시위 활", frameType: 3, ilvl: 82,
      properties: [{ name: "[Bow|활]", values: [] }, { name: "물리 피해", values: [["19-72", 1]] },
        { name: "원소 피해", values: [["3-7", 4], ["8-17", 5]] },
        { name: poe1 ? "치명타 확률" : "치명타 명중 확률", values: [["6.50%", 1]] },
        { name: "초당 공격 횟수", values: [["1.42", 0]] }],
      requirements: [{ type: 62, values: [["32", 0]] }, { type: 64, values: [["107", 0]] }],
      sockets: poe1 ? [{ group: 0, sColour: "G" }, { group: 0, sColour: "R" }, { group: 1, sColour: "B" }]
        : [{ type: "rune" }, { type: "rune" }],
      explicitMods: ["화염 저항 +34%"] };
    const copy = async data => PTB.pobItemText(await captureListing(data, game), "poe.kakaogames.com", game);
    const text = await copy(listing);
    assert.match(text, /Physical Damage: 19-72\nElemental Damage: 3-7, 8-17\nCritical (?:Hit|Strike) Chance: 6.50%\nAttacks per Second: 1.42/);
    assert.ok(text.includes("Requirements:\nLevel: 32\nDex: 107\n--------\nSockets: " + (poe1 ? "G-R B" : "S S")));
    assert.match(text, /\+34% to Fire Resistance$/);
    await assert.rejects(copy({ ...listing, sockets: [{ sColour: "G" }, { sColour: "R" }] }));
    await assert.rejects(copy({ ...listing, properties: [...listing.properties, { name: "알 수 없는 속성" }] }));
    await assert.rejects(copy({ ...listing, properties: [{ name: "물리 피해", values: [] }] }));
  });
}

test("unique flask properties, base effects and foil names survive the structured path", async () => {
  const { PTB } = offlineWorker();
  const flask = { name: "앗지리의 약속", baseType: "자수정 플라스크", frameType: 3, ilvl: 82,
    properties: [{ name: "플라스크", values: [] }, { name: "{0}초 지속", values: [["4.8", 0]], displayMode: 3 },
      { name: "사용 시 충전 {1} 중 {0} 소모", values: [["27", 0], ["60", 0]], displayMode: 3 }],
    utilityMods: ["카오스 저항 +35%"], explicitMods: ["지속시간 18% 증가"] };
  const copy = async data => PTB.pobItemText(await captureListing(data), "poe.kakaogames.com", "poe1");
  for (const frameType of [3, 9]) {
    const text = await copy({ ...flask, frameType });
    assert.ok(text.includes("Atziri's Promise\nAmethyst Flask\n--------\nLasts 4.8 Seconds\nConsumes 27 of 60 Charges on use\n+35% to Chaos Resistance"));
    assert.match(text, /18% increased Duration$/);
  }
  await assert.rejects(copy({ ...flask, utilityMods: ["미확인 효과"] }));
  await assert.rejects(copy({ ...flask, frameType: 9, name: "" }));
});

test("native copy ignores only the exact usage instructions supplied with this listing", async () => {
  const { PTB } = offlineWorker();
  const descrText = "우클릭하면 사용합니다. 플라스크는 마을에서 다시 채워집니다.";
  const raw = ["아이템 종류: 플라스크", "아이템 희귀도: 고유", "앗지리의 약속", "자수정 플라스크",
    "--------", "아이템 레벨: 80", "--------", "지속시간 18% 증가", "--------", descrText].join("\n");
  const copy = async text => PTB.pobItemText(await captureListing({ name: "앗지리의 약속", baseType: "자수정 플라스크",
    frameType: 3, ilvl: 80, descrText, explicitMods: ["지속시간 18% 증가"],
    extended: { text: Buffer.from(text).toString("base64") } }), "poe.kakaogames.com", "poe1");
  assert.match(await copy(raw), /18% increased Duration$/);
  await assert.rejects(copy(raw + "\n알 수 없는 옵션 +5"));
});

test("PoE1 resolves legacy uniques and identically translated quiver bases by their names", async () => {
  const { PTB } = offlineWorker();
  for (const [name, baseType, title] of [
    ["데쉬렛의 조임쇠", "강철 건틀릿", "Deshret's Vise\nSteel Gauntlets"],
    ["제국의 유물", "염소 가죽 버클러", "Remnant of Empires\nGoathide Buckler"],
    ["파괴의 살", "무거운 화살통", "Broadstroke\nHeavy Quiver"],
    ["전갈의 부름", "무거운 화살통", "Scorpion's Call\nHeavy Arrow Quiver"],
    ["들불 체관 ", "재껍질 팅크", "Wildfire Phloem\nAshbark Tincture"],
  ]) {
    const item = await captureListing({ name, baseType, frameType: 3, ilvl: 77, explicitMods: ["화염 저항 +34%"] });
    assert.ok((await PTB.pobItemText(item, "poe.kakaogames.com", "poe1")).includes(title));
  }
});

test("new trade descriptions and older listings keep their own English phrasing and actual roll", async () => {
  const { PTB } = offlineWorker();
  const translate = await PTB.pobStats("poe2", "kr");
  for (const [id, description, expected] of [
    ["2321178454", "대상을 관통할 초과 확률 23%", "23% Surpassing chance to Pierce a target"],
    ["2321178454", "23%의 확률로 적 관통", "23% chance to Pierce an Enemy"],
    ["1366840608", "충전 최대치 19% 증가", "19% increased maximum Charges"],
    ["1366840608", "충전 19% 증가", "19% increased Charges"],
  ]) {
    assert.equal(await translate({ description, hash: "stat.explicit.stat_" + id }), expected);
    assert.equal(await translate({ description }), expected);
  }
  const poe1 = await PTB.pobStats("poe1", "kr");
  const hash = "stat.explicit.stat_1145451936";
  assert.equal(await poe1({ hash, description: "지역에 신성한 숲 등장" }), "Area contains The Sacred Grove");
  assert.equal(await poe1({ hash, description: "지도에 신성한 숲이 등장할 확률 +13%" }),
    "Your Maps have +13% chance to contain The Sacred Grove");
  assert.equal(await poe1({ description: "덫 투척 시 3초 동안 이동 속도 16% 증가" }),
    "16% increased Movement Speed for 3 seconds on Throwing a Trap");
});

test("hashless trade descriptions use the displayed modifier kind and reject unresolved collisions", async () => {
  const { PTB } = offlineWorker();
  const poe2 = await PTB.pobStats("poe2", "kr");
  assert.equal(await poe2({ description: "막기 불가", kind: "explicit" }), "Cannot Block");
  assert.equal(await poe2({ description: "막기 불가", kind: "implicit" }), "Unblockable");
  await assert.rejects(poe2({ description: "막기 불가" }));
  assert.equal(await poe2({ description: "치명타 피해 보너스 250%", kind: "explicit" }), "Your Critical Damage Bonus is 250%");
  await assert.rejects(poe2({ description: "할당 복수", kind: "enchant" }));
  const poe1 = await PTB.pobStats("poe1", "kr");
  assert.equal(await poe1({ description: "원소 피해 22% 증가", kind: "explicit" }), "22% increased Elemental Damage");
});

test("grouped multi-line rolls translate as a unit in both structured and native listings", async () => {
  const { PTB } = offlineWorker();
  const lines = ["5초마다 번갈아 적용:", "방어도 23% 증가", "회피 35% 증가"];
  const listing = { name: "깊은 심연", baseType: "골리앗 대헬름", frameType: 3, ilvl: 82,
    explicitMods: [lines, "화염 저항 +34%"] };
  const raw = ["아이템 종류: 투구", "아이템 희귀도: 고유", listing.name, listing.baseType,
    "--------", "아이템 레벨: 82", "--------", ...lines, "화염 저항 +34%"].join("\n");
  const copy = async data => PTB.pobItemText(await captureListing(data, "poe2"), "poe2.kakaogames.com", "poe2");
  const text = await copy(listing);
  assert.ok(text.endsWith("Alternating every 5 seconds:\n23% increased Armour\n35% increased Evasion Rating\n+34% to Fire Resistance"));
  assert.equal(await copy({ ...listing, extended: { text: Buffer.from(raw).toString("base64") } }), text);
  await assert.rejects(copy({ ...listing, explicitMods: [[...lines, "미확인 속성 7%"]] }));
});

test("multiple Korean rolls preserve their roles, including swapped durations and repeated values", async () => {
  const { PTB } = offlineWorker();
  const poe2 = await PTB.pobStats("poe2", "kr");
  assert.equal(await poe2({ description: "효과가 종료되면 현재 룬 수호의 13%를 상실하고\n4초 동안 상실량의 29%를 가호로 획득" }),
    "Lose 13% of current Runic Ward when Effect ends to gain\n29% of that amount as Guard for 4 seconds");
  assert.equal(await poe2({ description: "5초마다 번갈아 적용:\n방어도 23% 증가\n회피 35% 증가" }),
    "Alternating every 5 seconds:\n23% increased Armour\n35% increased Evasion Rating");
  assert.equal(await poe2({ description: "균열이 27%의 초과 확률로 1회 추가 파생" }),
    "27% Surpassing Chance for Fissures to Branch an additional time");
  const poe1 = await PTB.pobStats("poe1", "kr");
  assert.equal(await poe1({ description: "처치 시 1레벨 농포 확산 발동" }), "Trigger Level 1 Stalking Pustule on Kill");
  assert.equal(await poe1({ description: "로아 깃털 루어" }), "Rhoa Feather Lure");
  assert.equal(await poe1({ description: "카루이 돌 낚싯바늘" }), "Karui Stone Hook");
  assert.equal(await poe1({ description: "20레벨 쉐이퍼의 기억 소환 사용 가능\n쉐이퍼의 기억이 사용하는 20레벨 쉐이퍼의 유린 사용 가능" }),
    "Grants Level 20 Summon Shaper Memory\nGrants Level 20 Shaper's Devastation, which will be used by Shaper Memory");
  assert.equal(await poe1({ description: "화염 저항 34%" }), "Fire Resistance is 34%");
  assert.equal(await poe1({ description: "화염 저항 +34%" }), "+34% to Fire Resistance");
  assert.equal(await poe1({ description: "최대 생명력 12% 증가, 화염 저항 12% 감소" }),
    "12% increased maximum Life and reduced Fire Resistance");
  await assert.rejects(poe1({ description: "최대 생명력 12% 증가, 화염 저항 13% 감소" }));
});

const diamond = {
  name: "창백한 군주의 요구", baseType: "다이아몬드", frameTypeId: "Unique", itemLevel: 82,
  properties: [
    { name: "[Jewel|주얼]", values: [], displayMode: 0 },
    { name: "중복 사용 제한", values: [["1", 0]], displayMode: 0 },
  ],
  explicitMods: [
    { description: "[Affinity|Lesser Leadership Affinity] 부여" },
    { description: "Moderate Aegis Affinity 부여" },
    { description: "Greater Aegis Affinity 부여" },
  ],
};

test("Korean PoE2 Diamond preserves its jewel limit, level and three rolled Affinities without native text", async () => {
  const { PTB, external } = offlineWorker();
  const copy = async listing => PTB.pobItemText(await captureListing(listing, "poe2"), "poe2.kakaogames.com", "poe2");
  const expected = ["Rarity: Unique", "Pale Sovereign's Demand", "Diamond", "--------", "Limited to: 1",
    "--------", "Item Level: 82", "--------", "Grants Lesser Leadership Affinity",
    "Grants Moderate Aegis Affinity", "Grants Greater Aegis Affinity"].join("\n");
  assert.equal(await copy(diamond), expected);
  const korean = ["[Affinity|하위 통솔력 친화력] 부여", "중위 비호 친화력 부여", "상위 비호 친화력 부여"];
  assert.equal(await copy({ ...diamond, explicitMods: korean }), expected);
  const native = ["아이템 종류: 주얼", "아이템 희귀도: 고유", diamond.name, diamond.baseType, "--------",
    "중복 사용 제한: 1", "--------", "아이템 레벨: 82", "--------", "하위 통솔력 친화력 부여", ...korean.slice(1)].join("\n");
  assert.equal(await copy({ ...diamond, explicitMods: korean, extended: { text: Buffer.from(native).toString("base64") } }), expected);
  assert.equal(await copy({ ...diamond, explicitMods: [diamond.explicitMods] }), expected);
  assert.equal(await copy({ ...diamond, properties: [
    { name: "", values: [["[Jewel|주얼]", 0]] },
    { name: "중복 사용 제한: {0}", values: [["1", 0]], displayMode: 3 },
  ] }), expected);
  const other = await copy({ ...diamond, itemLevel: 79, explicitMods: ["Lesser Molten Affinity 부여", "Moderate Order Affinity 부여"] });
  assert.match(other, /Item Level: 79\n--------\nGrants Lesser Molten Affinity\nGrants Moderate Order Affinity$/);
  await assert.rejects(() => copy({ ...diamond, properties: [...diamond.properties, { name: "알 수 없는 속성" }] }));
  await assert.rejects(() => copy({ ...diamond, explicitMods: [...diamond.explicitMods, "알 수 없는 속성 부여"] }));
  assert.deepEqual(external, []);
});

test("Korean PoE2 Affinities use the exact English variant even without trade IDs", async () => {
  const { PTB } = offlineWorker();
  const translate = await PTB.pobStats("poe2", "kr");
  const ko = asset("trade-filters/poe2/ko.json").stats;
  const en = asset("trade-filters/poe2/en.json").stats;
  const variants = Object.entries(ko).filter(([, text]) => text.endsWith("친화력 부여"));
  assert.ok(variants.length >= 97);
  for (const [id, description] of variants) {
    assert.match(en[id], /^Grants (Lesser|Moderate|Greater) .+ Affinity$/);
    assert.equal(await translate({ description }), en[id]);
    assert.equal(await translate({ description, hash: "stat." + id.split("|")[0] }), en[id]);
  }
  await assert.rejects(translate({ description: "하위 가짜 친화력 부여" }));
});

test("Thunderstep copies its two base variants, granted skill and landing trigger", async () => {
  const { PTB, external } = offlineWorker();
  const explicitMods = ["회피 92% 증가", "이동 속도 21% 증가", "번개 저항 +42%", "민첩 +11",
    "공중으로 도약하는 스킬이 착지 시 천둥 같은 충격 발동"];
  for (const [baseType, english] of [["징 박힌 장화", "Studded Boots"], ["룬숙련 징 박힌 장화", "Runemastered Studded Boots"]]) {
    const native = ["아이템 종류: 장화", "아이템 희귀도: 고유", "우레걸음", baseType, "--------",
      "회피: 255", "--------", "아이템 레벨: 82", "--------", "스킬 부여: 16레벨 천둥 같은 충격", "--------",
      ...explicitMods].join("\n");
    const item = await captureListing({ name: "우레걸음", baseType, frameTypeId: "Unique", itemLevel: 82,
      explicitMods, extended: { text: Buffer.from(native).toString("base64") } }, "poe2");
    const text = await PTB.pobItemText(item, "poe2.kakaogames.com", "poe2");
    assert.ok(text.startsWith("Rarity: Unique\nThunderstep\n" + english + "\n"));
    assert.match(text, /Grants Skill: Level 16 Thunderous Impact/);
    assert.match(text, /92% increased Evasion Rating\n21% increased Movement Speed\n\+42% to Lightning Resistance\n\+11 to Dexterity/);
    assert.match(text, /Skills which leap into the air Trigger Thunderous Impact when you land$/);
  }
  assert.deepEqual(external, []);
});

test("current and previous Korean granted skill names retain the granted level", async () => {
  const { PTB } = offlineWorker();
  const field = await PTB.pobFields("kr", "poe2");
  for (const [ko, en] of [["생명력 잔류물", "Life Remnants"], ["생명 잔류물", "Life Remnants"],
    ["원소 착취", "Siphon Elements"], ["투사된 신기루", "Projected Mirage"], ["고조되는 음모", "Spiralling Conspiracy"]]) {
    assert.equal(field("스킬 부여: 16레벨 " + ko), "Grants Skill: Level 16 " + en);
  }
});

test("a structured PoE2 boot listing keeps defences, requirements, rune sockets and granted skill", async () => {
  const { PTB } = offlineWorker();
  const boot = {
    frameTypeId: "RunicUnique", name: "우레걸음", baseType: "룬숙련 징 박힌 장화", itemLevel: 82,
    properties: [{ name: "[Boots|장화]", values: [] }, { name: "[Quality|퀄리티]", values: [["+20%", 1]] },
      { name: "[Evasion|회피]", values: [["255", 1]] }, { name: "룬 수호", values: [["33", 0]] }],
    requirements: [{ name: "레벨", type: 62, values: [["48", 0]] }, { name: "민첩", type: 64, values: [["65", 0]] }],
    sockets: [{ type: "rune" }],
    runeMods: ["번개 저항 +12%"],
    grantedSkills: [{ name: "스킬 부여", values: [["16레벨 [ThunderousImpact|천둥 같은 충격]", 25]] }],
    explicitMods: ["회피 92% 증가", "이동 속도 21% 증가", "번개 저항 +42%", "민첩 +11",
      "공중으로 도약하는 스킬이 착지 시 천둥 같은 충격 발동"],
  };
  const copy = async listing => PTB.pobItemText(await captureListing(listing, "poe2"), "poe2.kakaogames.com", "poe2");
  const text = await copy(boot);
  assert.match(text, /Runemastered Studded Boots\n--------\nQuality: \+20%\nEvasion Rating: 255\nRunic Ward: 33/);
  assert.match(text, /Requirements:\nLevel: 48\nDex: 65\n--------\nSockets: S\n--------\nItem Level: 82/);
  assert.match(text, /Grants Skill: Level 16 Thunderous Impact/);
  assert.match(text, /\+12% to Lightning Resistance \(rune\)/);
  assert.match(text, /Skills which leap into the air Trigger Thunderous Impact when you land$/);
  await assert.rejects(copy({ ...boot, grantedSkills: [{ name: "알 수 없는 스킬" }] }));
  await assert.rejects(copy({ ...boot, sockets: [{ type: "unknown" }] }));
  await assert.rejects(copy({ ...boot, requirements: [{ type: 64, values: [] }] }));
});

test("Korean PoE2 Affinity lines translate when the listing includes native clipboard text", async () => {
  const { PTB } = offlineWorker();
  const native = ["아이템 종류: 주얼", "아이템 희귀도: 고유", diamond.name, diamond.baseType,
    "--------", "중복 사용 제한: 1", "--------", "아이템 레벨: 82", "--------",
    "Lesser Leadership Affinity 부여", "Moderate Aegis Affinity 부여", "Greater Aegis Affinity 부여"].join("\n");
  const item = await captureListing({ ...diamond, extended: { text: Buffer.from(native).toString("base64") } }, "poe2");
  const text = await PTB.pobItemText(item, "poe2.kakaogames.com", "poe2");
  assert.match(text, /Grants Lesser Leadership Affinity\nGrants Moderate Aegis Affinity\nGrants Greater Aegis Affinity$/);
});

const legacyBelt = {
  name: "겁쟁이의 유물", baseType: "사슬 허리띠", frameTypeId: "Unique", itemLevel: 81,
  properties: [{ name: "[Belt|허리띠]", values: [] }],
  requirements: [{ name: "레벨", type: 62, values: [["40", 0]] }],
  implicitMods: ["호신부 슬롯 3개 보유", "플라스크 충전 소모량 12% 감소"],
  explicitMods: ["이동 속도 5% 증가", "힘 -17", "민첩 +24", "플라스크로 얻는 생명력과 마나 회복 37% 증가",
    "절망 저주에 걸림", "낮은 생명력 상태로 간주"],
};

test("Coward's Legacy retains charm slots, both implicits, signed rolls and a corruption enchant", async () => {
  const { PTB, external } = offlineWorker();
  const belt = { ...legacyBelt, enchantMods: ["생명력 최대치 +31"], corrupted: true };
  const item = await captureListing(belt, "poe2");
  assert.ok(item, "the trade snapshot should not reject a known enchant");
  const text = await PTB.pobItemText(item, "poe2.kakaogames.com", "poe2");
  assert.match(text, /Coward's Legacy\nMail Belt\n--------\nRequirements:\nLevel: 40/);
  assert.match(text, /\+31 to maximum Life \(enchant\)/);
  assert.match(text, /Has 3 Charm Slots \(implicit\)\n12% reduced Flask Charges used \(implicit\)/);
  assert.match(text, /5% increased Movement Speed\n-17 to Strength\n\+24 to Dexterity/);
  assert.match(text, /37% increased Life and Mana Recovery from Flasks\nYou are Cursed with Despair\nYou count as on Low Life\n--------\nCorrupted$/);
  const basic = await captureListing({ ...legacyBelt, implicitMods: ["호신부 슬롯 1개 보유", legacyBelt.implicitMods[1]] }, "poe2");
  assert.match(await PTB.pobItemText(basic, "poe2.kakaogames.com", "poe2"), /Has 1 Charm Slot \(implicit\)/);
  assert.deepEqual(external, []);
});

const heroic = {
  name: "영웅적인 비극", baseType: "무궁한 주얼", frameTypeId: "Unique", itemLevel: 82,
  properties: [{ name: "칼구르 주얼", values: [] },
    { name: "중복 사용 제한", values: [["1 [Historic|역사적인 순간]", 0]] },
    { name: "반경", values: [["매우 넓은 반경 (1500)", 0]] }],
};
const conquered = "반경 내 패시브 스킬이 칼구르의 지배를 받음";
const heroicLines = (leader, seed) => [leader + "의 핏줄이 행한 노래로 남을 공적 " + seed + "개 추모", conquered, "역사적인 순간"];

test("Heroic Tragedy copies its actual leader, seed, Historic limit and radius, including grouped trade lines", async () => {
  const { PTB, external } = offlineWorker();
  const copy = async listing => PTB.pobItemText(await captureListing(listing, "poe2"), "poe2.kakaogames.com", "poe2");
  for (const [ko, en, seed] of [["보라나", "Vorana", 3661], ["메드베드", "Medved", 100], ["올로스", "Olroth", 8000]]) {
    const lines = heroicLines(ko, seed);
    const expected = ["Rarity: Unique", "Heroic Tragedy", "Timeless Jewel", "--------", "Limited to: 1 Historic",
      "Radius: Very Large (1500)", "--------", "Item Level: 82", "--------",
      "Remembrancing " + seed + " songworthy deeds by the line of " + en,
      "Passives in radius are Conquered by the Kalguur", "Historic"].join("\n");
    const listing = { ...heroic, explicitMods: [{ description: lines.slice(0, 2).join("\n"), hash: "stat.explicit.stat_3418580811" }, lines[2]] };
    assert.equal(await copy(listing), expected);
    assert.equal(await copy({ ...heroic, explicitMods: [lines] }), expected);
    assert.equal(await copy({ ...heroic, properties: [
      { name: "중복 사용 제한: {0} {1}", values: [["1", 0], ["[Historic|역사적인 순간]", 0]], displayMode: 3 },
      { name: "반경: %0 (%1)", values: [["매우 넓은 반경", 0], ["1500", 0]], displayMode: 3 },
    ], explicitMods: [lines.join("\n")] }), expected);
    const native = ["아이템 종류: 주얼", "아이템 희귀도: 고유", heroic.name, heroic.baseType, "--------",
      "중복 사용 제한: 1 역사적인 순간", "반경: 매우 넓은 반경 (1500)", "--------", "아이템 레벨: 82",
      "--------", ...lines, "--------", "패시브 스킬 트리에서 포인트를 할당한 주얼 슬롯에 장착하십시오. 우클릭하면 슬롯에서 제거됩니다."].join("\n");
    assert.equal(await copy({ ...listing, extended: { text: Buffer.from(native).toString("base64") } }), expected);
  }
  await assert.rejects(copy({ ...heroic, explicitMods: [heroicLines("미상", 321)] }));
  await assert.rejects(copy({ ...heroic, explicitMods: [heroicLines("보라나", 123)], properties: [
    { name: "반경: {0}", values: [["매우 넓은 반경", 0], ["생략 불가", 0]], displayMode: 3 },
  ] }));
  assert.deepEqual(external, []);
});

const rareRing = {
  name: "파멸 고리", baseType: "황금 반지", ilvl: 84, frameType: 2,
  requirements: [{ name: "레벨", type: 62, values: [["65", 0]] }],
  implicitMods: [{ description: "화염 및 냉기 저항 +15%", hash: "stat.implicit.stat_2915988346" }],
  explicitMods: [{ description: "생명력 최대치 +93", hash: "stat.explicit.stat_3299347043" }],
};
const nativeRing = ["아이템 종류: 반지", "아이템 희귀도: 희귀", "파멸 고리", "황금 반지", "--------",
  "아이템 레벨: 84", "--------", "화염 및 냉기 저항 +15% (implicit)", "--------", "생명력 최대치 +93"].join("\r\n");

test("Korean listings can already contain English copy text, but a mixed-language header alone is insufficient", async () => {
  const { PTB } = offlineWorker();
  const english = ["Item Class: Rings", "Rarity: Rare", "Doom Circle", "Gold Ring", "--------",
    "Item Level: 84", "--------", "+15% to Fire and Cold Resistances (implicit)", "--------", "+93 to maximum Life"].join("\n");
  const copy = async raw => PTB.pobItemText(await captureListing({ ...rareRing,
    extended: { text: Buffer.from(raw).toString("base64") } }, "poe2"), "poe2.kakaogames.com", "poe2");
  assert.equal(await copy(english), english);
  await assert.rejects(() => copy(english.replace("+93 to maximum Life", "미지의 속성 +93")));
});

for (const game of ["poe1", "poe2"]) {
  test(game + " matches annotated native modifiers exactly once without dropping unknown lines", async () => {
    const { PTB, external } = offlineWorker();
    const copy = async raw => PTB.pobItemText(await captureListing({ ...rareRing,
      extended: { text: Buffer.from(raw).toString("base64") } }, game), "poe.kakaogames.com", game);
    const text = await copy(nativeRing);
    assert.match(text, /\+15% to Fire and Cold Resistances \(implicit\)\n--------\n\+93 to maximum Life$/);
    await assert.rejects(() => copy(nativeRing.replace("(implicit)", "(crafted)")));
    await assert.rejects(() => copy(nativeRing + "\r\n알 수 없는 옵션 +7"));
    assert.deepEqual(external, []);
  });

  test(game + " uses complete structured rare rings without native text, including string frame IDs", async () => {
    const { PTB } = offlineWorker();
    const item = await captureListing({ ...rareRing, frameType: undefined, frameTypeId: "Rare" }, game);
    const text = await PTB.pobItemText(item, "poe.kakaogames.com", game);
    assert.match(text, /^Rarity: Rare\nDoom Circle\nGold Ring\n/);
    assert.match(text, /Level: 65\n--------\nItem Level: 84/);
    assert.match(text, /\+15% to Fire and Cold Resistances \(implicit\)\n--------\n\+93 to maximum Life$/);
    assert.equal(await captureListing({ ...rareRing, identified: false }, game), null);
    assert.equal(await captureListing({ ...rareRing, influences: { elder: true } }, game), null);
    assert.equal(await captureListing({ ...rareRing, explicitMods: [] }, game), null);
  });
}

const markets = [
  ["en", "www.pathofexile.com", "Gold Ring", "Item Level"],
  ["kr", "poe.kakaogames.com", "황금 반지", "아이템 레벨"],
  ["de", "de.pathofexile.com", "Goldring", "Gegenstandsstufe"],
  ["fr", "fr.pathofexile.com", "Anneau en or", "Niveau de l'objet"],
  ["jp", "jp.pathofexile.com", "金の指輪", "アイテムレベル"],
  ["es", "es.pathofexile.com", "Anillo de oro", "Nivel de objeto"],
  ["br", "br.pathofexile.com", "Anel de Ouro", "Nível do Item"],
  ["ru", "ru.pathofexile.com", "Золотое кольцо", "Уровень предмета"],
  ["th", "th.pathofexile.com", "Gold Ring", "เลเวลไอเทม"],
  ["tw", "pathofexile.tw", "金光戒指", "物品等級"],
];
for (const game of ["poe1", "poe2"]) {
  test(game + " copies equipment from every trade language using packaged data only", async () => {
    const { PTB, external } = offlineWorker();
    const id = "implicit.stat_2915988346";
    for (const [region, host, fixtureBase, level] of markets) {
      const base = region === "fr" && game === "poe2" ? "Bague en or" : fixtureBase;
      const code = ({ kr: "ko", jp: "ja", br: "pt" })[region] || region;
      const stats = asset("trade-filters/" + game + "/" + code + ".json").stats;
      const line = stats[id].replace("#", game === "poe2" ? "+15" : "15");
      const raw = ["Item Class: Rings", "Rarity: Normal", base, "--------", level + ": 84", "--------", line].join("\n");
      const item = { rarity: "Normal", baseType: base, typeLine: base, mods: [{ hash: "stat." + id, description: line }],
        nativeText: Buffer.from(raw).toString("base64") };
      const text = await PTB.pobItemText(item, host, game);
      assert.ok(text.includes("Rarity: Normal\nGold Ring"), region + "\n" + text);
      assert.ok(text.includes("Item Level: 84"), region);
      assert.ok(text.includes("+15% to Fire and Cold Resistances"), region);
    }
    assert.deepEqual(external, []);
  });
}

test("client templates preserve reordered roll slots, option IDs and negative variants", async () => {
  const { PTB, external } = offlineWorker();
  const jp = await PTB.pobStats("poe1", "jp");
  assert.equal(await jp({ description: "トラップを投げると3秒間移動スピードが16%増加する", hash: "stat.explicit.stat_3102860761" }),
    "16% increased Movement Speed for 3 seconds on Throwing a Trap");
  assert.equal(await jp({ description: "禁じられた肉体に一致するモッドがあればバーサーカーを割り当てる", hash: "stat.explicit.stat_1190333629" }),
    "Allocates Berserker if you have the matching modifier on Forbidden Flesh");
  const br = await PTB.pobStats("poe1", "br");
  assert.equal(await br({ description: "Velocidade de Ataque reduzida em 7%", hash: "stat.explicit.stat_210067635" }), "7% reduced Attack Speed");
  await assert.rejects(() => br({ description: "Unknown modifier 37%", hash: "stat.explicit.unknown" }));
  assert.deepEqual(external, []);
});
