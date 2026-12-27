// Build-time only. Keep English base names as keys so refreshing the translation
// packs cannot silently change which modifier pool a base uses.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const assets = new URL("../extension/src/assets/", import.meta.url);
const output = new URL("db-modifiers/", assets);
await mkdir(output, { recursive: true });

for (const game of ["poe1", "poe2"]) {
  const origin = game === "poe1" ? "https://poedb.tw/us/" : "https://poe2db.tw/us/";
  async function page(slug) {
    if (process.argv[2]) return readFile(join(process.argv[2], game + "-" + slug + ".html"), "utf8");
    await wait(750);
    const response = await fetch(origin + slug);
    if (!response.ok) throw Error(origin + slug + " returned " + response.status);
    return response.text();
  }
  const index = await page("Modifiers");
  const pages = new Set([...index.matchAll(/href="(?:\/us\/)?([\w%_-]+)#(?:ModifiersCalc|EnchantmentModifiers)"/g)].map(m => m[1]));
  const { type } = JSON.parse(await readFile(new URL("trade-names/" + game + "/en.json", assets), "utf8"));
  const singles = new Map(type.filter(Boolean).map(name => [encodeURIComponent(name.replaceAll("'", "").replaceAll(" ", "_")), name]));
  const groups = {}, specific = new Map();
  for (const slug of pages) {
    // Special pools (e.g. Bone Ring) take precedence over the item class.
    if (singles.has(slug)) {
      specific.set(singles.get(slug), slug);
      continue;
    }
    const html = await page(slug);
    const tabs = [...html.matchAll(/<div [^>]*id="([^"]+)"[^>]*class="tab-pane[^"]*"/g)];
    const i = tabs.findIndex(tab => tab[1].endsWith("Item"));
    if (i < 0 || !tabs.some(tab => tab[1] === "ModifiersCalc")) throw Error("Unknown DB layout at " + slug);
    // Other tabs can link to unrelated bases, including items used by skills.
    const section = html.slice(tabs[i].index, tabs[i + 1]?.index);
    const links = section.matchAll(/<a [^>]*class="whiteitem [^"]*"[^>]*href="[^"]+"[^>]*>([^<]+)<\/a>/g);
    groups[slug] = [...new Set([...links].map(m => m[1].replaceAll("&#039;", "'").replaceAll("&amp;", "&")))];
    if (!groups[slug].length) throw Error("Missing base items at " + slug);
  }
  if (!groups.Rings || !groups.Boots_dex) throw Error("Incomplete modifier index");
  if (game === "poe1") {
    for (const name of type.filter(Boolean)) {
      if (name.startsWith("Maven's Invitation: ")) specific.set(name, "Mavens_Invitation%3A_The_Feared");
    }
    for (const [slug, bases] of Object.entries({
      Convoking_Wand: ["Calling Wand", "Convening Wand"],
      Bone_Spirit_Shield: ["Ivory Spirit Shield", "Fossilised Spirit Shield"],
      Runic_Sabatons: ["Runic Greaves", "Runic Sollerets"], Runic_Gauntlets: ["Runic Gloves", "Runic Gages"],
      Runic_Crown: ["Runic Helm", "Runic Crest"],
    })) for (const name of bases) specific.set(name, slug);
  }
  for (const key in groups) groups[key] = groups[key].filter(name => !specific.has(name));
  for (const [name, slug] of specific) (groups[slug] ??= []).push(name);
  const rows = Object.entries(groups).map(([slug, names]) => "  " + JSON.stringify(slug) + ": " + JSON.stringify(names));
  await writeFile(new URL(game + ".json", output), "{\n" + rows.join(",\n") + "\n}\n");
  console.log(game, rows.length, "modifier pages");
}
