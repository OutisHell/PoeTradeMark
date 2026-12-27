// A long trade ID can be a gzip-compressed query with locale-specific item text.
// Short server IDs are opaque and need no rewriting.
const tradeNamePacks = new Map();
async function loadTradeNames(game, region) {
  // The Turkish PoE2 trade catalog uses English item and base names.
  if (game === "poe2" && region === "tr") region = "en";
  const key = game + "/" + region;
  if (!tradeNamePacks.has(key)) {
    const resource = chrome.runtime.getURL("src/assets/trade-names/" + key + ".json");
    const result = fetch(resource).then((response) => {
      if (!response.ok) throw new Error("Trade name catalog unavailable");
      return response.json();
    }).catch((error) => {
      tradeNamePacks.delete(key);
      throw error;
    });
    tradeNamePacks.set(key, result);
  }
  return tradeNamePacks.get(key);
}

// The DB groups bases by their modifier pool. Resolve trade-language names
// locally once per results page, without sending any listings to the DB.
PTB.dbModifierPages = async function (game, region) {
  const [english, local, groups] = await Promise.all([
    loadTradeNames(game, "en"), loadTradeNames(game, region),
    fetch(chrome.runtime.getURL("src/assets/db-modifiers/" + game + ".json")).then(r => r.json()),
  ]);
  const pages = Object.create(null);
  function add(name, slug) {
    if (!name) return;
    const choices = pages[name] ??= [];
    if (!choices.includes(slug)) choices.push(slug);
  }
  const translated = new Map(english.type.map((name, i) => [name, local.type[i]]));
  for (const [slug, names] of Object.entries(groups)) {
    for (const name of names) {
      add(name, slug);
      add(translated.get(name), slug);
    }
  }
  for (const [alias, name] of Object.entries(local.aliases?.type || {})) {
    for (const slug of pages[name] || []) add(alias, slug);
  }
  return pages;
};

const regionOf = (host) => host === "pathofexile.com" ? "en" :
  Object.keys(PTB.tradeRegion.regions).find((key) => PTB.tradeRegion.regions[key][0] === host);
const sourceRegion = url => PTB.poe2Site(url)?.realm || regionOf(url.host);

// Older opaque links expose only the selected display text. Use the shipped name
// catalog to recognize a whole unique name, optionally followed by a whole base type.
PTB.namedTradeSelection = async function (href, title, namesFor = loadTradeNames) {
  const info = PTB.parseTradeUrl(href);
  if (!info || info.type !== "search" || !title) return false;
  const region = sourceRegion(new URL(href));
  if (!region) return false;
  const { name, type } = await namesFor(info.game, region);
  if (type.includes(title)) return false;
  return name.includes(title) || name.some(n => n && title.startsWith(n + " ") && type.includes(title.slice(n.length + 1)));
};

async function translateItemFields(query, game, from, to, namesFor) {
  const fields = ["name", "type"].filter((key) => {
    const value = query[key]?.option ?? query[key];
    return typeof value === "string" && value.length;
  });
  if (!fields.length || from === to) return false;
  const [source, destination] = await Promise.all([namesFor(game, from), namesFor(game, to)]);
  // Some localized bases have identical names. A specified unique can identify
  // the exact catalog row, but only when its localized base also matches.
  const uniqueBase = source.uniqueBases?.[query.name?.option ?? query.name];
  let changed = false;
  for (const field of fields) {
    const value = query[field]?.option ?? query[field];
    const aliases = source.aliases?.[field];
    const text = value.normalize("NFC").trim();
    const key = (aliases && Object.hasOwn(aliases, text) ? aliases[text] : text).toLowerCase();
    const translations = new Set();
    if (field === "type" && Number.isInteger(uniqueBase) && source.type[uniqueBase]?.toLowerCase() === key) {
      translations.add(destination.type[uniqueBase]);
    } else source[field].forEach((name, index) => {
      if (name && name.toLowerCase() === key) translations.add(destination[field][index]);
    });
    if (!translations.size && destination[field].includes(value)) continue;
    const [translated] = translations;
    if (translations.size !== 1 || !translated) {
      throw Object.assign(Error("Unknown or ambiguous trade item"), {
        code: translations.size > 1 ? "ambiguous-item" : "unknown-item", field, value,
      });
    }
    if (translated === value) continue;
    if (typeof query[field] === "string") query[field] = translated;
    else query[field].option = translated;
    changed = true;
  }
  return changed;
}

PTB.transferQuerySearch = async function (href, to, namesFor = loadTradeNames) {
  const source = new URL(href);
  const target = PTB.tradeRegion.tradeUrl(href, to);
  if (!target || !PTB.tradeRegion.isQuerySearch(source)) throw new Error("Invalid trade URL");
  const url = new URL(target);
  const payload = JSON.parse(source.searchParams.get("q"));
  if (!payload?.query || typeof payload.query !== "object" || Array.isArray(payload.query)) throw new Error("Invalid trade query");
  if (await translateItemFields(payload.query, PTB.gameFromUrl(href), sourceRegion(source), to, namesFor)) {
    // Only replace q. Preserve the exact encoding and order of unrelated parameters.
    const parts = url.search.slice(1).split("&");
    const index = parts.findIndex((part) => new URLSearchParams(part).has("q"));
    parts[index] = "q=" + encodeURIComponent(JSON.stringify(payload));
    url.search = parts.join("&");
  }
  url.search += "&ptb_region_once=1";
  return url.href;
};

function searchRoute(href, includeExchange = false) {
  const url = new URL(href);
  const code = sourceRegion(url);
  if (!code || !PTB.tradeRegion.tradeUrl(href, "en")) throw Error("Unsupported trade site");
  const game = PTB.gameFromUrl(href);
  const root = PTB.poe2Site(url)?.root || (game === "poe2" ? "/trade2" : "/trade");
  const path = url.pathname.replace(/\/$/, "");
  const type = includeExchange && (path === root + "/exchange" || path.startsWith(root + "/exchange/")) ? "exchange" : "search";
  const base = root + "/" + type + (game === "poe2" ? "/poe2" : "");
  const parts = path.startsWith(base + "/") ? path.slice(base.length + 1).split("/") : [];
  if ((!parts.length && ![root, root + "/" + type, base].includes(path)) ||
      parts.length > 3 || (parts.length === 3 && parts[2] !== "live")) throw Error("Unsupported search route");
  return { url, code, game, base, league: PTB.decodePathPart(parts[0]), token: parts[1], live: parts[2] === "live" };
}

async function searchPayload(route) {
  let payload;
  if (route.token?.startsWith("H4sI")) payload = { query: await PTB.unpackTradeQuery(route.token) };
  else if (route.url.searchParams.has("q")) payload = JSON.parse(route.url.searchParams.get("q"));
  else return null;
  if (!payload?.query || typeof payload.query !== "object" || Array.isArray(payload.query)) throw Error("Invalid search");
  return payload;
}

PTB.tradeSnapshot = async function (href) {
  const route = searchRoute(href);
  const data = await searchPayload(route);
  const status = data?.query?.status?.option;
  if (!route.league || !PTB.tradeRegion.statuses.includes(status)) throw Error("Open a completed item search first");
  return { code: route.code, profile: { game: route.game, league: route.league, status } };
};

PTB.preferredTradeUrl = async function (href, settings, catalogFor = PTB.tradeLeagues) {
  const game = PTB.gameFromUrl(href);
  const code = settings?.code === "tr" && game !== "poe2" ? "" : settings?.code;
  if (!game || !PTB.tradeRegion.tradeUrl(href, code || "en")) return null;
  const otherSite = code && sourceRegion(new URL(href)) !== code;
  const siteLink = otherSite ? PTB.tradeRegion.tradeUrl(href, code, true) : null;
  const profile = settings?.profiles?.[game];
  if (!profile?.league && !profile?.status) return siteLink;
  let route;
  try { route = searchRoute(href, true); } catch { return siteLink; }
  const link = chrome.runtime.getURL("src/region/query.html") + "?preferred=" + (code || "source") + "&" + href;
  if (otherSite || (profile.league && profile.league !== "@latest" && profile.league !== route.league)) return link;
  if (profile.status) {
    const data = await searchPayload(route).catch(() => null);
    if ((data || !route.token) && data?.query.status?.option !== profile.status) return link;
  }
  if (profile.league === "@latest") {
    const catalog = await catalogFor(game);
    if (catalog.latest && catalog.latest !== route.league) return link;
  }
  return null;
};

PTB.profileTradeUrl = async function (href, to, profile, namesFor = loadTradeNames, catalogFor = PTB.tradeLeagues) {
  const route = searchRoute(href, true);
  const url = to ? new URL(PTB.tradeRegion.tradeUrl(href, to)) : new URL(href);
  let league = profile.league || route.league;
  if (league === "@latest" || !league) {
    const catalog = await catalogFor(route.game);
    league = catalog.latest || route.league || catalog.leagues[0].id;
  }
  const base = to && PTB.poe2Site(url) ? searchRoute(url.href, true).base : route.base;
  url.pathname = base + "/" + encodeURIComponent(league);
  const data = await searchPayload(route);
  if (!data && route.token && profile.status) {
    throw Object.assign(Error("Cannot change status in an opaque trade ID"), { code: "opaque-search" });
  }
  const query = data?.query || {};
  let changed = await translateItemFields(query, route.game, route.code, to || route.code, namesFor);
  if (profile.status && query.status?.option !== profile.status) {
    query.status = { ...query.status, option: profile.status };
    changed = true;
  }
  if (route.token) {
    const token = changed ? await PTB.packTradeQuery(query) : route.token;
    url.pathname += "/" + token + (route.live ? "/live" : "");
  } else if (changed) {
    const value = "q=" + encodeURIComponent(JSON.stringify({ ...data, query }));
    const parts = url.search.slice(1).split("&").filter(Boolean);
    const index = parts.findIndex((part) => new URLSearchParams(part).has("q"));
    if (index < 0) parts.push(value);
    else parts[index] = value;
    url.search = parts.join("&");
  }
  url.search += (url.search ? "&" : "?") + "ptb_region_once=1";
  return url.href;
};

PTB.localizeTradeSearch = async function (href, namesFor = loadTradeNames) {
  const url = new URL(href);
  const from = regionOf(url.searchParams.get("ptb_from")), to = regionOf(url.host);
  if (url.protocol !== "https:" || !from || !to || from === to) return null;
  const match = url.pathname.match(/^(\/trade\/search\/[^/]+\/|\/trade2\/search\/poe2\/[^/]+\/)(H4sI[^/]{1,65536})(\/live)?\/?$/);
  if (!match) return null;
  let query;
  try { query = await PTB.unpackTradeQuery(match[2]); } catch { return null; }
  if (!query || typeof query !== "object") return null;
  if (!await translateItemFields(query, PTB.gameFromUrl(href), from, to, namesFor)) return null;
  const token = await PTB.packTradeQuery(query);
  url.pathname = url.pathname.replace(match[2], token);
  url.search = url.search.slice(1).split("&").filter((part) => !part.startsWith("ptb_from=")).join("&");
  return url.href;
};

PTB.manualTradeDestination = async function (source, code, namesFor = loadTradeNames) {
  if (PTB.tradeRegion.isQuerySearch(new URL(source))) return PTB.transferQuerySearch(source, code, namesFor);
  if (PTB.poe2Site(new URL(source)) && /\/H4sI[^/]+(?:\/live)?\/?$/.test(new URL(source).pathname)) {
    return PTB.profileTradeUrl(source, code, {}, namesFor);
  }
  const href = PTB.tradeRegion.tradeUrl(source, code, true);
  if (!href) throw Error("Unsupported trade site");
  const translated = await PTB.localizeTradeSearch(href, namesFor);
  const url = new URL(translated || href);
  // Do not re-run the translation when the trade page loads.
  url.search = url.search.slice(1).split("&").filter(part => !part.startsWith("ptb_from=")).join("&");
  return url.href;
};
