// node tools/harvest-pob-trade.mjs <snapshot-directory>
// Save the Korean and English /api/trade/data/stats responses as
// {poe1,poe2}-{ko,en}-stats.json. The extension never queries these at copy time.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const directory = process.argv[2];
const assets = new URL("../extension/src/assets/", import.meta.url);
const read = file => JSON.parse(readFileSync(file, "utf8"));

// These English search filters contain a bare option marker or a fixed
// example. Use the displayed Korean variant and keep the actual roll.
const displayed = new Map([
  ["로아 깃털 루어", "Rhoa Feather Lure"],
  ["카루이 돌 낚싯바늘", "Karui Stone Hook"],
  ["처치 시 #레벨 농포 확산 발동", "Trigger Level # Stalking Pustule on Kill"],
  ["20레벨 쉐이퍼의 기억 소환 사용 가능\n쉐이퍼의 기억이 사용하는 20레벨 쉐이퍼의 유린 사용 가능",
    "Grants Level 20 Summon Shaper Memory\nGrants Level 20 Shaper's Devastation, which will be used by Shaper Memory"],
  ["균열이 #%의 초과 확률로 1회 추가 파생", "#% Surpassing Chance for Fissures to Branch an additional time"],
]);

// Reviewed Korean placeholder positions for multi-roll stats not covered
// by the client rules. English slot numbers follow the order of the Korean
// rolls. A repeated index must match the same value on both occurrences.
const slots = new Map();
for (const [source, target, ids] of [
  ["01", "01", [182714578, 3869628136, 1718051959, 13590525, 611792282, 902577520, 3128272024,
    1051688002, 1312481589, 1563068812, 776258428, 1306304169, 1993913925, 331648983,
    258955603, 1350284505, 3686924792, 276836516, 1004313259, 1356088065]],
  ["0123", "0123", [3938603844, 1563396443, 2697534676, 190652296, 1955786041]],
  ["01", "10", [3595254837, 2949855061]],
  ["012", "021", [555644318]],
  ["00", "0", [1381972535, 1156957589, 3018691556]],
]) {
  for (const id of ids) slots.set("stat_" + id, [source, target]);
}

function pairFor(id, ko, en) {
  const order = slots.get(id.split(".")[1]);
  if (!order) return [ko, en];
  return [ko, en].map((line, index) => {
    if (line.split("#").length - 1 !== order[index].length) throw Error("Changed rolls for " + id);
    let i = 0;
    return line.replace(/#/g, () => "{" + order[index][i++] + "}");
  });
}

for (const game of ["poe1", "poe2"]) {
  const catalog = lang => read(new URL("trade-filters/" + game + "/" + lang + ".json", assets)).stats;
  const ko = catalog("ko"), en = catalog("en");
  function groupById(lang) {
    const groups = read(join(directory, game + "-" + lang + "-stats.json")).result;
    const rows = new Map();
    for (const { entries } of groups) {
      for (const { id, text } of entries) {
        if (!/^(explicit|implicit|enchant|rune|skill)\./.test(id) || !text) continue;
        if (!rows.has(id)) rows.set(id, []);
        rows.get(id).push(text);
      }
    }
    return rows;
  }
  const english = groupById("en"), pairs = {};
  const fieldFile = new URL("pob-fields/" + game + "/kr.json", assets);
  const fields = read(fieldFile);
  for (const [id, texts] of groupById("ko")) {
    // The trade API repeats IDs for e.g. area and map versions of a stat.
    // Match occurrences within that ID only, never by global row position.
    const targets = english.get(id);
    if (texts.length !== targets?.length) {
      console.warn("Keeping existing translation for unpaired stat", id);
      continue;
    }
    // Native and structured granted skills both use the field reader.
    if (id.startsWith("skill.") && fields.skills && texts.length === 1) {
      const name = /^스킬 부여: #레벨 (.+)$/.exec(texts[0])?.[1];
      const target = /^Grants Skill: Level # (.+)$/.exec(targets[0])?.[1];
      if (name && target) fields.skills[name] = target;
    }
    const rows = texts.map((text, index) => pairFor(id, text, displayed.get(text) || targets[index]));
    if (rows.length === 1 && ko[id] === rows[0][0] && en[id] === rows[0][1]) continue;
    pairs[id] = rows;
    if (ko[id] && en[id] && !texts.includes(ko[id])) pairs[id].push([ko[id], en[id]]);
  }
  const file = new URL("pob-stats/" + game + "/ko-trade.json", assets);
  writeFileSync(file, JSON.stringify(pairs) + "\n");
  if (fields.skills) writeFileSync(fieldFile, JSON.stringify(fields) + "\n");
  console.log(game, Object.keys(pairs).length, "supplemental trade IDs");
}
