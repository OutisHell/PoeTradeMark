// Both surfaces use the same effective prices, including for collapsed groups.
PTB.bookmarkTotals = function (members) {
  const totals = new Map();
  const prices = [];
  for (const mark of members) {
    const price = PTB.bookmarkPrice(mark);
    if (!Number.isFinite(price?.amount) || price.amount <= 0 || !price.currency) continue;
    const { amount, currency } = price;
    totals.set(currency, (totals.get(currency) || 0) + amount);
    prices.push({ amount, currency, league: mark.league });
  }
  return { totals, prices };
};

PTB.convertBookmarkTotal = async function (prices, base, game) {
  const leagues = new Set(prices.filter(p => p.currency !== base).map(p => p.league));
  const bundles = new Map(await Promise.all(Array.from(leagues, async league =>
    [league, await PTB.rates.get(league, game)])));
  let total = 0;
  for (const { amount, currency, league } of prices) {
    const value = currency === base ? amount : PTB.rates.convert(bundles.get(league), amount, currency, base);
    if (!Number.isFinite(value)) return null;
    total += value;
  }
  return total;
};

// Some tiers share the same bundled image. Keep their numerals on every surface.
PTB.currencyIconElement = function (currency, src, name) {
  const wrap = document.createElement("span");
  wrap.className = "ptb-curr";
  const icon = document.createElement("img");
  icon.draggable = false;
  icon.alt = icon.title = name;
  icon.onerror = () => wrap.replaceWith(currency + " ");
  icon.src = src;
  wrap.appendChild(icon);
  if (/^(perfect|greater)-/.test(currency)) {
    const tier = document.createElement("span");
    tier.className = "ptb-curr-mark";
    tier.textContent = currency.startsWith("perfect-") ? "III" : "II";
    wrap.appendChild(tier);
  }
  return wrap;
};

function bookmarkMoney(game, currency, amount, converted = false) {
  const el = document.createElement("span");
  el.className = "ptb-bm-money";
  const name = PTB.currencyNames[game]?.[currency]?.[PTB.i18n.getLang()] || PTB.rates.itemName(null, currency);
  const icon = PTB.currencyIconElement(currency, PTB.rates.itemIcon({ game }, currency), name);
  const number = document.createElement("span");
  number.className = "ptb-bm-amount";
  number.textContent = PTB.rates.formatAmount(amount, converted);
  el.title = number.textContent + " " + name;
  el.append(icon, number);
  return el;
}

PTB.appendBookmarkPrice = function (parent, mark, className) {
  const price = PTB.bookmarkPrice(mark);
  if (!Number.isFinite(price?.amount) || !price.currency) return;
  const tag = bookmarkMoney(PTB.bookmarkGame(mark), price.currency, price.amount);
  tag.classList.add(className);
  tag.title += " · " + PTB.i18n.t(mark.manualPrice ? "lockPriceHint" : "observedLowest");
  if (!mark.manualPrice && price.at > 0) tag.title += " · " + new Date(price.at).toLocaleString();
  if (mark.manualPrice) {
    const badge = document.createElement("span");
    badge.className = "ptb-bm-fixed";
    badge.textContent = PTB.i18n.t("lockedPrice");
    tag.appendChild(badge);
  }
  parent.appendChild(tag);
};

const groupConversions = new WeakMap();

PTB.appendGroupPrices = function (toggle, members, game) {
  const { totals, prices } = PTB.bookmarkTotals(members);
  const t = PTB.i18n.t;
  const summary = document.createElement("span");
  summary.className = "ptb-bm-total";
  summary.append(t("groupTotal"));
  if (prices.length !== members.length) {
    summary.append(` (${prices.length}/${members.length})`);
    summary.title = t("priceMissing");
  }
  toggle.appendChild(summary);
  if (!prices.length) { summary.append(" —"); return; }
  for (const [currency, amount] of totals) summary.appendChild(bookmarkMoney(game, currency, amount));
  const converted = document.createElement("span");
  converted.className = "ptb-bm-converted";
  summary.appendChild(converted);
  groupConversions.set(converted, { prices, game });
};

// Only replace the conversion, keeping open editors and expanded filters intact.
PTB.refreshGroupConversions = function (list) {
  const targets = list.querySelectorAll(".ptb-bm-converted");
  if (!targets.length) return;
  const selectedBase = PTB.rates.getBase(groupConversions.get(targets[0]).game);
  for (const target of targets) {
    const { prices, game } = groupConversions.get(target);
    const pending = document.createElement("span");
    pending.textContent = "…";
    target.replaceChildren(PTB.i18n.t("groupConverted"), pending);
    selectedBase.then(async base => {
      const total = await PTB.convertBookmarkTotal(prices, base, game);
      // A newer base selection may already have replaced this placeholder.
      if (!pending.isConnected) return;
      if (total === null) target.textContent = PTB.i18n.t("rateUnavailable");
      else pending.replaceWith(bookmarkMoney(game, base, total, true));
    });
  }
};
