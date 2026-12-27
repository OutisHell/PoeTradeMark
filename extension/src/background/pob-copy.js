(() => {
  const clean = PTB.cleanPobLine;
  const flags = new Set(["implicit", "enchant", "fractured", "crafted", "crucible", "scourge", "rune"]);
  function decode(text) {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(text), c => c.charCodeAt(0)));
  }

  let aliasKey, aliases;
  async function englishNames(item, game, region) {
    const names = { type: item.baseType };
    if (!names.type) throw Error("Missing base type");
    if (item.rarity === "Unique" || item.rarity === "Relic") names.name = item.name;
    try {
      const translated = { ...names };
      await translateItemFields(translated, game, region, "en", loadTradeNames);
      return translated;
    } catch {
      // The reverse direction can be unambiguous even when one English name
      // has several localized forms. These aliases are for PoB import only.
      const key = game + "/" + region;
      if (aliasKey !== key || !aliases) {
        aliasKey = key;
        aliases = fetch(chrome.runtime.getURL("src/assets/pob-base-aliases/" + key + ".json")).then(res => {
          if (!res.ok) throw Error("Missing item name aliases");
          return res.json();
        }).catch(error => { if (aliasKey === key) aliases = undefined; throw error; });
      }
      const data = await aliases;
      for (const [field, value] of Object.entries(names)) {
        if (!value) continue;
        if (Object.hasOwn(data[field], value.toLowerCase())) names[field] = data[field][value.toLowerCase()];
        else {
          const single = { [field]: value };
          await translateItemFields(single, game, region, "en", loadTradeNames);
          names[field] = single[field];
        }
      }
    }
    return names;
  }

  function modifierSuffix(mod) {
    const kind = mod.hash?.replace(/^stat\./, "").split(".")[0] || mod.kind;
    return flags.has(kind) ? " (" + kind + ")" : "";
  }

  function modifierText(mod, translate) {
    return translate(mod).then(text => text + modifierSuffix(mod));
  }

  // One UI group can contain either a multi-line stat or several standalone
  // stats. Combine it only when the entire text has a single translation.
  async function groupedMods(mods, translate) {
    const result = [];
    for (let i = 0; i < mods.length;) {
      const first = mods[i++];
      if (!first.group) { result.push(first); continue; }
      const lines = [first];
      while (mods[i]?.group === first.group && mods[i].kind === first.kind) lines.push(mods[i++]);
      const description = lines.map(m => m.description).join("\n");
      const joined = { ...first, description };
      if (lines.length > 1 && description.length <= 4096 && await translate(joined).catch(() => null)) result.push(joined);
      else result.push(...lines);
    }
    return result;
  }

  // Trade may split a single Timeless Jewel roll into separate display lines.
  // Keep the seed and the conquest line together for the two-line stat template.
  function timelessMods(mods) {
    const result = [];
    for (const mod of mods) {
      for (const line of mod.description.split(/\r?\n/)) {
        const prev = result.at(-1);
        if (prev && prev.kind === mod.kind && /^반경 내 패시브 스킬이 .+의 지배를 받음$/.test(clean(line))) {
          prev.description += "\n" + line;
        } else result.push({ ...mod, description: line });
      }
    }
    return result;
  }

  function propertyText(prop) {
    const label = clean(prop.name || "");
    if (prop.displayMode === 3 || label.includes("{0}") || label.includes("%0")) {
      const used = new Set();
      const text = label.replace(/\{(\d+)\}|%(\d+)/g, (_, brace, percent) => {
        const index = Number(brace ?? percent);
        const value = prop.values?.[index]?.[0];
        if (value == null) throw Error("Missing property value");
        used.add(index);
        return value;
      });
      if (used.size !== (prop.values?.length || 0)) throw Error("Unknown item property");
      return clean(text);
    }
    if (prop.values?.length > 1) {
      if (!label || prop.values.some(v => !v?.[0])) throw Error("Missing property value");
      return clean(label + ": " + prop.values.map(v => v[0]).join(", "));
    }
    const value = prop.values?.[0]?.[0];
    if (value == null) return label;
    if (!label) return clean(String(value));
    return clean(label + ": " + value);
  }

  // Category headers have no roll. Only skip known class names, never
  // arbitrary valueless lines (which can themselves be item properties).
  function equipmentClasses(game, region) {
    const labels = PTB.tradeCategoryLabels[game][region] || {};
    const classes = new Set(["주얼", "칼구르 주얼", "바알 허리띠", "한손 검", "양손 검",
      "Jewel", "Jewels", "Kalguuran Jewel", "Kalguuran Jewels", "Vaal Belt", "Vaal Belts", "Belts"]);
    for (const [id, label] of Object.entries(labels)) {
      if (!/^(weapon|armour|accessory|flask|jewel|tincture)(\.|$)/.test(id)) continue;
      classes.add(label);
      if (region === "kr") classes.add(label.replace(/^(?:모든|임의의|기본) /, ""));
    }
    return classes;
  }

  // Some listings omit native copy text. Never discard a property or skill
  // that cannot be represented in the structured fallback.
  async function simpleBody(item, translate, field, game, region) {
    if (!item.simple || !Number.isInteger(item.ilvl)) throw Error("Missing item copy text");
    const parts = [], properties = [];
    const classes = equipmentClasses(game, region);
    for (const prop of item.properties || []) {
      const label = propertyText(prop);
      if (classes.has(label)) continue;
      const line = field(label, item);
      if (!line || !/\d|^Radius: .+/.test(line) ||
          (prop.values?.length > 1 && prop.displayMode !== 3 && !/[{%]0/.test(prop.name) && !line.startsWith("Elemental Damage: "))) {
        throw Error("Unknown item property");
      }
      properties.push(line);
    }
    for (const mod of item.mods) {
      if (mod.kind === "utility") properties.push(await modifierText(mod, translate));
    }
    if (properties.length) parts.push(properties.join("\n"));
    const requirements = new Map();
    for (const prop of item.requirements || []) {
      const label = ({ 62: "Level", 63: "Str", 64: "Dex", 65: "Int" })[prop.type];
      const value = prop.values?.[0]?.[0];
      if (!label || requirements.has(label) || prop.values?.length !== 1 || !/^\d+$/.test(value)) throw Error("Unknown requirement");
      requirements.set(label, label + ": " + value);
    }
    if (requirements.size) parts.push(["Requirements:", ...requirements.values()].join("\n"));
    if (item.sockets?.length) {
      const sockets = PTB.pobSocketLine(item.sockets, game);
      if (!sockets) throw Error("Unknown socket");
      parts.push(sockets);
    }
    parts.push("Item Level: " + item.ilvl);
    for (const prop of item.grantedSkills || []) {
      const skill = field(propertyText(prop), item);
      if (!skill?.startsWith("Grants Skill: ")) throw Error("Unknown granted skill");
      parts.push(skill);
    }
    for (const kind of ["enchant", "rune", "implicit", "explicit"]) {
      const mods = item.mods.filter(m => m.kind === kind);
      if (mods.length) parts.push((await Promise.all(mods.map(m => modifierText(m, translate)))).join("\n"));
    }
    if (item.corrupted) parts.push("Corrupted");
    return parts;
  }

  async function translateBody(raw, item, translate, field) {
    const [header, ...sections] = raw.replace(/\r/g, "").trim().split(/\n--------\n/);
    if (!sections.length || header.split("\n").length < 3) throw Error("Missing item header");
    const itemClass = clean(header.split("\n", 1)[0]).split(/[:：]/).slice(1).join(":").trim();
    const flavor = clean((item.flavour || []).join(" "));
    const instructions = typeof item.descrText === "string" ? clean(item.descrText) : "";
    const byText = new Map();
    let maxLines = 1;
    for (const mod of item.mods) {
      const key = clean(mod.description);
      // Some trade clipboard lines include a type marker absent from the
      // displayed mod. Accept only the marker confirmed by that specific mod.
      const suffix = modifierSuffix(mod);
      for (const variant of suffix ? [key, key + suffix] : [key]) {
        if (!byText.has(variant)) byText.set(variant, []);
        byText.get(variant).push(mod);
      }
      maxLines = Math.max(maxLines, mod.description.split("\n").length);
    }
    const result = [];
    for (const section of sections) {
      if (!section.trim() || clean(section) === flavor || clean(section) === instructions) continue;
      const lines = section.split("\n"), translated = [];
      for (let i = 0; i < lines.length; i++) {
        const line = clean(lines[i]);
        if (!line || line === itemClass) continue;
        let matched;
        for (let size = Math.min(maxLines, lines.length - i); size >= 1; size--) {
          matched = byText.get(clean(lines.slice(i, i + size).join(" ")));
          if (matched) { i += size - 1; break; }
        }
        if (matched) {
          const choices = new Set(await Promise.all(matched.map(mod => modifierText(mod, translate))));
          if (choices.size !== 1) throw Error("Ambiguous item line");
          translated.push(...choices);
        } else {
          const text = field(lines[i], item);
          if (text == null) throw Error("Unrecognised item line");
          if (text) translated.push(text);
        }
      }
      if (translated.length) result.push(translated.join("\n"));
    }
    return result;
  }

  PTB.pobItemText = async function (item, host, game, region = PTB.hostToRealm(host)) {
    if (!item || !["poe1", "poe2"].includes(game)) throw Error("Missing listing");
    const raw = item.nativeText ? decode(item.nativeText) : null;
    const englishHeader = raw && /^(?:Item Class: [^\r\n]+\r?\n)?Rarity: /i.test(raw);
    if (englishHeader && (region === "en" || region === "tr")) return raw;
    if (region === "tr") throw Error("Turkish PoB modifier data unavailable");
    const names = await englishNames(item, game, region);
    if (game === "poe2" && region === "kr" && names.type === "Timeless Jewel") {
      item = { ...item, mods: timelessMods(item.mods) };
    }
    // Localized sites can return English clipboard text. Mixed-language
    // listings also use "Rarity:", so verify the base and item level as well.
    if (englishHeader && /^[\x20-\x7e\r\n]+$/.test(raw) && /^Item Level: \d+\r?$/m.test(raw) &&
        raw.split(/\r?\n--------\r?\n/, 1)[0].split(/\r?\n/).includes(names.type)) return raw;
    const [titles, field, translate] = await Promise.all([
      PTB.pobTitleLines(item, names, game, region), PTB.pobFields(region, game),
      region === "en" ? (mod => Promise.resolve(mod.description)) : PTB.pobStats(game, region),
    ]);
    if (region === "kr" && item.mods.some(mod => mod.group)) {
      item = { ...item, mods: await groupedMods(item.mods, translate) };
    }
    const header = ["Rarity: " + item.rarity, ...titles].join("\n");
    const body = raw ? await translateBody(raw, item, translate, field) : await simpleBody(item, translate, field, game, region);
    return [header, ...body].join("\n--------\n");
  };
})();
