// PoE 거래소 URL 파싱/생성 — globalThis.PTB 공유 네임스페이스 (빌드툴 없음, 클래식 스크립트)
globalThis.PTB = globalThis.PTB || {};

// host → realm 코드. PoE 거래소는 언어만 다른 동일 사이트.
// 한국만 poe.kakaogames.com, 대만은 pathofexile.tw, 나머지는 {lang}.pathofexile.com (영문은 www).
PTB.HOST_REALMS = [
  { re: /kakaogames/, realm: "kr" },
  { re: /pathofexile\.tw$/, realm: "tw" },
  { re: /^jp\./, realm: "jp" },
  { re: /^es\./, realm: "es" },
  { re: /^fr\./, realm: "fr" },
  { re: /^de\./, realm: "de" },
  { re: /^th\./, realm: "th" },
  { re: /^ru\./, realm: "ru" },
  { re: /^br\./, realm: "br" },
];
PTB.hostToRealm = function (host) {
  host = String(host || "");
  for (var i = 0; i < PTB.HOST_REALMS.length; i += 1) {
    if (PTB.HOST_REALMS[i].re.test(host)) return PTB.HOST_REALMS[i].realm;
  }
  return "en"; // www.pathofexile.com 등 = 영문(영국)
};

// realm → 표시용 국가 약자
PTB.REALM_LABEL = {
  kr: "KR", en: "EN", jp: "JP", es: "ES", fr: "FR", de: "DE", th: "TH", ru: "RU", br: "BR", tw: "TW",
  global: "EN", // 레거시(이전 버전 즐겨찾기)
};
PTB.realmLabel = function (realm) {
  return PTB.REALM_LABEL[realm] || String(realm || "").toUpperCase();
};

// The query is in the trade site's language, even if the extension UI uses another.
PTB.listingDbUrl = function (game, realm, name, modifierPages, attributes) {
  const host = game === "poe2" ? "poe2db.tw" : "poedb.tw";
  const locale = { en: "us", br: "pt", es: "sp" }[realm] || realm;
  const root = "https://" + host + "/" + locale + "/";
  const pages = modifierPages?.[name];
  if (Array.isArray(pages)) {
    // Some bases (e.g. Two-Toned Boots) have different defence variants.
    const page = pages.length === 1 ? pages[0] :
      attributes && pages.find(slug => /_((?:str|dex|int)(?:_(?:dex|int))*)$/.exec(slug)?.[1] === attributes);
    if (page) return root + page + "#ModifiersCalc";
  }
  // English search can redirect even exact matches (e.g. Gold Ring) to the home page.
  if (realm === "en" && /^[A-Za-z0-9][A-Za-z0-9 '’\-]*$/.test(name)) {
    return root + name.replace(/['’]/g, "").replace(/\s+/g, "_");
  }
  return root + "search?" + new URLSearchParams({ q: name });
};

// URL 경로 조각 디코딩. 이미 디코딩된 값("Forbidden Rites")은 그대로.
PTB.decodePathPart = function (value) {
  const raw = String(value || "");
  try {
    return decodeURIComponent(raw.replace(/\+/g, " "));
  } catch {
    return raw;
  }
};

// PoE2 shares a global hostname across languages. Korea and Taiwan have separate sites.
PTB.poe2Locales = ["en", "br", "ru", "th", "de", "fr", "es", "jp", "tr"];
PTB.poe2Site = function (url) {
  const match = /^\/(?:([a-z]{2})\/)?trade(?=\/|$)/.exec(url.pathname);
  if (!match || url.protocol !== "https:" || url.port || url.username || url.password) return null;
  const host = url.hostname;
  const locale = match[1];
  let realm;
  if (host === "poe2.kakaogames.com" && (!locale || locale === "kr")) realm = "kr";
  if (/^(?:www\.)?pathofexile2\.tw$/.test(host) && (!locale || locale === "tw")) realm = "tw";
  if (/^(?:www\.)?pathofexile2\.com$/.test(host) && (!locale || locale === "us" || PTB.poe2Locales.includes(locale))) {
    realm = !locale || locale === "us" ? "en" : locale;
  }
  return realm ? { realm, root: match[0] } : null;
};

PTB.poe2Origin = function (realm) {
  if (realm === "kr") return "https://poe2.kakaogames.com/kr";
  if (realm === "tw") return "https://pathofexile2.tw";
  if (!PTB.poe2Locales.includes(realm)) throw Error("Unknown PoE2 trade language");
  return "https://pathofexile2.com" + (realm === "en" ? "" : "/" + realm);
};

// 공식 거래소에서만 현재 게임을 정한다. 다른 사이트의 /trade는 백업 범위를 정할 수 없다.
PTB.gameFromUrl = function (href) {
  try {
    const url = new URL(href);
    if (PTB.poe2Site(url)) return "poe2";
    const { protocol, hostname, pathname: path } = url;
    if (!["https:", "http:"].includes(protocol) ||
        !(hostname === "poe.kakaogames.com" || /(^|\.)pathofexile\.(com|tw)$/.test(hostname))) return null;
    if (path === "/trade2" || path.indexOf("/trade2/") === 0) return "poe2";
    if (path === "/trade" || path.indexOf("/trade/") === 0) return "poe1";
    return null;
  } catch {
    return null;
  }
};

// PoE 1: https://{host}/trade/(search|exchange)/{league}/{searchId}
// PoE 2: https://{host}/[locale/]trade/(search|exchange)/poe2/{league}/{searchId}
// Legacy PoE 2: https://{host}/trade2/(search|exchange)/poe2/{league}/{searchId}
// → {host,realm,game,type,league,searchId} | null
PTB.parseTradeUrl = function (href) {
  try {
    const url = new URL(href);
    const site = PTB.poe2Site(url);
    const path = site ? "/trade2" + url.pathname.slice(site.root.length) : url.pathname;
    const m = path.match(/^\/trade\/(search|exchange)\/([^/]+)\/([^/]+)\/?$/) ||
      path.match(/^\/trade2\/(search|exchange)\/poe2\/([^/]+)\/([^/]+)(?:\/live)?\/?$/);
    const game = PTB.gameFromUrl(href);
    if (!m || !game) return null;
    return {
      host: url.host,
      realm: site?.realm || PTB.hostToRealm(url.host),
      game,
      type: m[1],
      league: PTB.decodePathPart(m[2]),
      searchId: m[3],
    };
  } catch {
    return null;
  }
};

PTB.buildTradeUrl = function ({ host, game, type, league, searchId, realm }) {
  const path = game === "poe2" ? `trade2/${type}/poe2` : `trade/${type}`;
  const leagueSeg = encodeURIComponent(PTB.decodePathPart(league));
  const site = game === "poe2" && PTB.poe2Site(new URL("https://" + host + "/trade"));
  if (site) {
    const language = site.realm === "en" && PTB.poe2Locales.includes(realm) ? realm : site.realm;
    const base = new URL(PTB.poe2Origin(language));
    base.hostname = host;
    return base.href.replace(/\/$/, "") + "/trade/" + type + "/poe2/" + leagueSeg + "/" + searchId;
  }
  return `https://${host}/${path}/${leagueSeg}/${searchId}`;
};

// Keep the stored URL available for identity checks when opening a pre-migration bookmark.
PTB.currentTradeUrl = function (mark) {
  const href = PTB.buildTradeUrl(mark);
  if (mark.game !== "poe2") return href;
  const url = new URL(href);
  if (PTB.poe2Site(url) || !PTB.parseTradeUrl(href)) return href;
  return PTB.poe2Origin(PTB.hostToRealm(url.host)) + url.pathname.replace(/^\/trade2\//, "/trade/");
};

// Open through the extension so the destination tab knows which single bookmark was clicked.
PTB.bookmarkJumpUrl = bookmark => chrome.runtime.getURL("src/region/query.html") +
  "?bookmark=" + encodeURIComponent(bookmark.id);

PTB.packTradeQuery = async function (query) {
  const stream = new Blob([JSON.stringify(query)]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

PTB.unpackTradeQuery = async function (token) {
  const binary = atob(decodeURIComponent(token).replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 1024 * 1024) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return JSON.parse(await new Blob(chunks).text());
};

// Object property order and gzip headers can differ when trade rebuilds a URL.
// Array order and every search condition remain part of its identity.
PTB.tradeQueryKey = function (query) {
  if (!query || typeof query !== "object" || Array.isArray(query)) return null;
  return JSON.stringify(query, (_, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const sorted = Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
    // On revisit, trade omits disabled:false from enabled stat filters.
    if (typeof sorted.id === "string" && sorted.disabled === false) delete sorted.disabled;
    return sorted;
  });
};
