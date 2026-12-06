// Price & indicator alert evaluation and watchlist helpers. Shared by renderer and Node tests.

function normalizeWatchlists(state) {
  const fallbackSymbols = Array.isArray(state.watchlist) ? [...state.watchlist] : [];
  let watchlists = Array.isArray(state.watchlists) && state.watchlists.length
    ? state.watchlists.map((w, i) => ({
        id: String(w.id || `list-${i + 1}`),
        name: String(w.name || `List ${i + 1}`),
        symbols: Array.isArray(w.symbols) ? [...w.symbols] : [],
        collapsed: !!w.collapsed,
      }))
    : [{ id: "default", name: "Main", symbols: fallbackSymbols, collapsed: false }];

  let activeId = watchlists.some((w) => w.id === state.activeWatchlistId)
    ? state.activeWatchlistId
    : watchlists[0].id;

  const active = watchlists.find((w) => w.id === activeId);
  return { watchlists, activeWatchlistId: activeId, watchlist: [...active.symbols] };
}

function reorderSections(watchlists, fromId, toId, placeAfter) {
  if (!fromId || !toId || fromId === toId) return watchlists;
  const moving = watchlists.find((w) => w.id === fromId);
  if (!moving) return watchlists;
  const rest = watchlists.filter((w) => w.id !== fromId);
  const idx = rest.findIndex((w) => w.id === toId);
  if (idx === -1) return watchlists;
  rest.splice(placeAfter ? idx + 1 : idx, 0, moving);
  return rest;
}

function moveSymbolBetweenLists(watchlists, sym, fromId, toId, targetSym = null, placeAfter = false) {
  if (!sym || !fromId || !toId) return watchlists;
  if (fromId === toId && sym === targetSym) return watchlists;
  const next = watchlists.map((w) => ({ ...w, symbols: [...w.symbols] }));
  const src = next.find((w) => w.id === fromId);
  const dst = next.find((w) => w.id === toId);
  if (!src || !dst) return watchlists;

  src.symbols = src.symbols.filter((s) => s !== sym);
  dst.symbols = dst.symbols.filter((s) => s !== sym);
  if (targetSym) {
    const idx = dst.symbols.indexOf(targetSym);
    if (idx !== -1) dst.symbols.splice(placeAfter ? idx + 1 : idx, 0, sym);
    else dst.symbols.push(sym);
  } else {
    dst.symbols.push(sym);
  }
  return next;
}

function evaluateAlerts(alerts, symbol, price, now = Date.now()) {
  if (!Array.isArray(alerts) || price == null || Number.isNaN(price)) {
    return { triggered: [], nextAlerts: alerts || [] };
  }
  const triggered = [];
  const nextAlerts = alerts.map((a) => {
    const kind = a.kind || "price";
    if (kind !== "price" || !a.active || a.symbol !== symbol) return a;
    const hit =
      (a.condition === "above" && price >= a.price) ||
      (a.condition === "below" && price <= a.price);
    if (!hit) return a;
    const updated = { ...a, active: false, triggeredAt: now };
    triggered.push(updated);
    return updated;
  });
  return { triggered, nextAlerts };
}

// Detect crossover between two aligned time-series arrays [{time, value}].
// Returns "bullish" (a crosses above b), "bearish" (a crosses below b), or null.
function detectCross(seriesA, seriesB) {
  if (!seriesA?.length || !seriesB?.length) return null;
  const mapB = new Map(seriesB.map((p) => [p.time, p.value]));
  const aligned = [];
  for (const p of seriesA) {
    if (mapB.has(p.time)) aligned.push({ time: p.time, a: p.value, b: mapB.get(p.time) });
  }
  if (aligned.length < 2) return null;
  const prev = aligned[aligned.length - 2];
  const cur = aligned[aligned.length - 1];
  if (prev.a <= prev.b && cur.a > cur.b) return { dir: "bullish", time: cur.time };
  if (prev.a >= prev.b && cur.a < cur.b) return { dir: "bearish", time: cur.time };
  return null;
}

function evaluateIndicatorAlerts(alerts, symbol, bars, indicatorsApi, macdCfg = {}, now = Date.now()) {
  if (!Array.isArray(alerts) || !Array.isArray(bars) || bars.length < 3 || !indicatorsApi) {
    return { triggered: [], nextAlerts: alerts || [] };
  }
  const triggered = [];
  const nextAlerts = alerts.map((a) => {
    if (!a.active || a.symbol !== symbol) return a;
    if (a.kind !== "macd_cross" && a.kind !== "ma_cross") return a;

    let cross = null;
    if (a.kind === "macd_cross") {
      const m = indicatorsApi.macd(
        bars,
        macdCfg.fast ?? 12,
        macdCfg.slow ?? 26,
        macdCfg.signal ?? 9,
        (t) => t,
        macdCfg.source || "close"
      );
      cross = detectCross(m.macd, m.signal);
    } else if (a.kind === "ma_cross") {
      const maType = a.maType || "sma";
      const fast = indicatorsApi.maByType(bars, maType, a.fastLen || 20);
      const slow = indicatorsApi.maByType(bars, maType, a.slowLen || 50);
      cross = detectCross(fast, slow);
    }

    if (!cross) return a;
    if (a.direction && a.direction !== "any" && a.direction !== cross.dir) return a;
    if (a.lastTriggeredBarTime === cross.time) return a;

    const updated = {
      ...a,
      active: false,
      triggeredAt: now,
      triggeredDir: cross.dir,
      lastTriggeredBarTime: cross.time,
    };
    triggered.push(updated);
    return updated;
  });
  return { triggered, nextAlerts };
}

if (typeof module !== "undefined") {
  module.exports = { normalizeWatchlists, reorderSections, moveSymbolBetweenLists, evaluateAlerts, detectCross, evaluateIndicatorAlerts };
}
