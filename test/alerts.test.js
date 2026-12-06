const test = require("node:test");
const assert = require("node:assert");
const { normalizeWatchlists, reorderSections, moveSymbolBetweenLists, evaluateAlerts, detectCross, evaluateIndicatorAlerts } = require("../src/alerts");
const indicators = require("../src/indicators");

test("normalizeWatchlists migrates legacy single watchlist to named list", () => {
  const res = normalizeWatchlists({ watchlist: ["AAPL", "TSLA"] });
  assert.strictEqual(res.watchlists.length, 1);
  assert.strictEqual(res.watchlists[0].name, "Main");
  assert.deepStrictEqual(res.watchlist, ["AAPL", "TSLA"]);
});

test("normalizeWatchlists keeps multiple lists and active selection", () => {
  const res = normalizeWatchlists({
    watchlists: [
      { id: "a", name: "Tech", symbols: ["AAPL"] },
      { id: "b", name: "Crypto", symbols: ["BTCUSDT"] },
    ],
    activeWatchlistId: "b",
  });
  assert.strictEqual(res.activeWatchlistId, "b");
  assert.deepStrictEqual(res.watchlist, ["BTCUSDT"]);
});

test("evaluateAlerts triggers above and below alerts once", () => {
  const alerts = [
    { id: "1", symbol: "AAPL", condition: "above", price: 150, active: true, triggeredAt: null },
    { id: "2", symbol: "AAPL", condition: "below", price: 100, active: true, triggeredAt: null },
    { id: "3", symbol: "MSFT", condition: "above", price: 100, active: true, triggeredAt: null },
  ];
  const r1 = evaluateAlerts(alerts, "AAPL", 155, 12345);
  assert.strictEqual(r1.triggered.length, 1);
  assert.strictEqual(r1.triggered[0].id, "1");
  assert.strictEqual(r1.nextAlerts[0].active, false);
  assert.strictEqual(r1.nextAlerts[0].triggeredAt, 12345);
  assert.strictEqual(r1.nextAlerts[1].active, true);
  assert.strictEqual(r1.nextAlerts[2].active, true);

  // Already triggered alert does not fire again
  const r2 = evaluateAlerts(r1.nextAlerts, "AAPL", 160, 12346);
  assert.strictEqual(r2.triggered.length, 0);
});

test("detectCross detects bullish and bearish crossovers", () => {
  const bull = detectCross(
    [{ time: 1, value: 9 }, { time: 2, value: 11 }],
    [{ time: 1, value: 10 }, { time: 2, value: 10 }]
  );
  assert.deepStrictEqual(bull, { dir: "bullish", time: 2 });

  const bear = detectCross(
    [{ time: 1, value: 11 }, { time: 2, value: 9 }],
    [{ time: 1, value: 10 }, { time: 2, value: 10 }]
  );
  assert.deepStrictEqual(bear, { dir: "bearish", time: 2 });
});

test("evaluateIndicatorAlerts triggers on MA crossover", () => {
  // Downtrend then sharp jump so SMA(2) crosses above SMA(4) on the last bar
  const closes = [20, 18, 16, 14, 12, 30];
  const bars = closes.map((c, i) => ({ time: i * 60, open: c, high: c, low: c, close: c, volume: 100 }));
  const alerts = [
    { id: "m1", kind: "ma_cross", symbol: "AAPL", maType: "sma", fastLen: 2, slowLen: 4, direction: "bullish", active: true },
  ];
  const r = evaluateIndicatorAlerts(alerts, "AAPL", bars, indicators, {}, 999);
  assert.strictEqual(r.triggered.length, 1);
  assert.strictEqual(r.triggered[0].triggeredDir, "bullish");
  assert.strictEqual(r.nextAlerts[0].active, false);
});

test("reorderSections and moveSymbolBetweenLists update order and cross-list moves", () => {
  const lists = [
    { id: "a", name: "INDICES", symbols: ["^VIX", "SPY"], collapsed: false },
    { id: "b", name: "STOCKS", symbols: ["AAPL", "NVDA"], collapsed: false },
  ];
  const reordered = reorderSections(lists, "b", "a", false);
  assert.deepStrictEqual(reordered.map((l) => l.id), ["b", "a"]);

  const moved = moveSymbolBetweenLists(lists, "AAPL", "b", "a", "SPY", false);
  assert.deepStrictEqual(moved[0].symbols, ["^VIX", "AAPL", "SPY"]);
  assert.deepStrictEqual(moved[1].symbols, ["NVDA"]);
});
