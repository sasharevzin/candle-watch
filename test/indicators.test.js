const test = require("node:test");
const assert = require("node:assert");
const { sma, ema, wma, rma, alma, linreg, vwap, bollingerBands, macd, stochRsi, multiSmaEmaBb, heikinAshi } = require("../src/indicators");

const bar = (time, close, volume = 100) => ({ time, open: close, high: close, low: close, close, volume });

test("sma averages the last n closes", () => {
  const bars = [1, 2, 3, 4, 5].map((c, i) => bar(i * 60, c));
  assert.deepStrictEqual(sma(bars, 3), [
    { time: 120, value: 2 },
    { time: 180, value: 3 },
    { time: 240, value: 4 },
  ]);
  assert.deepStrictEqual(sma(bars, 6), []);
});

test("sma maps times through the given function", () => {
  const bars = [bar(0, 1), bar(60, 3)];
  assert.deepStrictEqual(sma(bars, 2, (t) => t + 1), [{ time: 61, value: 2 }]);
});

test("vwap weights by volume and resets each local day", () => {
  // TZ=America/New_York (set by npm test): 2026-12-03 15:59 and 16:00 ET, then 2026-12-04 09:30 ET
  const d1 = Date.parse("2026-12-03T20:59:00Z") / 1000;
  const d2 = Date.parse("2026-12-04T14:30:00Z") / 1000;
  const out = vwap([bar(d1, 10, 100), bar(d1 + 60, 20, 300), bar(d2, 50, 10)]);
  assert.deepStrictEqual(out, [
    { time: d1, value: 10 },
    { time: d1 + 60, value: 17.5, color: "transparent" }, // last point of the day: no line into the next day
    { time: d2, value: 50 },
  ]);
});

test("vwap skips bars until there is volume", () => {
  const t = Date.parse("2026-12-04T09:00:00Z") / 1000;
  assert.deepStrictEqual(vwap([bar(t, 5, 0), bar(t + 60, 7, 10)]), [{ time: t + 60, value: 7 }]);
});

test("ema seeds with sma and applies exponential smoothing", () => {
  const bars = [1, 2, 3, 4, 5].map((c, i) => bar(i * 60, c));
  const out = ema(bars, 3);
  assert.strictEqual(out.length, 3);
  assert.strictEqual(out[0].value, 2);
  assert.strictEqual(out[1].value, 3);
  assert.strictEqual(out[2].value, 4);
});

test("wma, rma, alma and linreg produce expected values on linear series", () => {
  const bars = Array.from({ length: 10 }, (_, i) => bar(i * 60, 10 + i * 2));
  const w = wma(bars, 3);
  assert.strictEqual(w[0].value, (10 * 1 + 12 * 2 + 14 * 3) / 6);
  const r = rma(bars, 3);
  assert.strictEqual(r[0].value, 12);
  const a = alma(bars, 5, 0.85, 6);
  assert.strictEqual(a.length, 6);
  const lr = linreg(bars, 5, 0);
  assert.ok(Math.abs(lr[0].value - 18) < 1e-9);
});

test("bollingerBands computes middle, upper and lower bands", () => {
  const bars = [10, 10, 10, 20].map((c, i) => bar(i * 60, c));
  const bb = bollingerBands(bars, 3, 2);
  assert.strictEqual(bb.middle.length, 2);
  assert.strictEqual(bb.middle[0].value, 10);
  assert.strictEqual(bb.upper[0].value, 10);
  assert.strictEqual(bb.lower[0].value, 10);
  assert.ok(bb.upper[1].value > bb.middle[1].value);
  assert.ok(bb.lower[1].value < bb.middle[1].value);
});

test("macd computes macd, signal and histogram", () => {
  const bars = Array.from({ length: 50 }, (_, i) => bar(i * 60, 100 + Math.sin(i / 4) * 5 + i * 0.2));
  const m = macd(bars, 12, 26, 9);
  assert.strictEqual(m.macd.length, 50 - 26 + 1);
  assert.strictEqual(m.signal.length, m.macd.length - 9 + 1);
  assert.strictEqual(m.histogram.length, m.signal.length);
  const lastM = m.macd[m.macd.length - 1].value;
  const lastS = m.signal[m.signal.length - 1].value;
  assert.ok(Math.abs(m.histogram[m.histogram.length - 1].value - (lastM - lastS)) < 1e-9);
});

test("stochRsi stays in [0, 100] and produces k and d lines", () => {
  const bars = Array.from({ length: 60 }, (_, i) => bar(i * 60, 100 + Math.sin(i / 3) * 10));
  const s = stochRsi(bars, 14, 14, 3, 3);
  assert.ok(s.k.length > 0 && s.d.length > 0);
  for (const pt of [...s.k, ...s.d]) {
    assert.ok(pt.value >= 0 && pt.value <= 100, `out of range: ${pt.value}`);
  }
});

test("multiSmaEmaBb respects show flags and lengths", () => {
  const bars = Array.from({ length: 220 }, (_, i) => bar(i * 60, 100 + i * 0.5));
  const res = multiSmaEmaBb(bars, { showEmas: true, showSmas: false, showBb: true });
  assert.strictEqual(res.emas.length, 5);
  assert.ok(res.emas.every((arr) => arr.length > 0));
  assert.ok(res.smas.every((arr) => arr.length === 0));
  assert.ok(res.bb.upper.length > 0);
});

test("heikinAshi transforms OHLC correctly", () => {
  const bars = [
    { time: 0, open: 10, high: 14, low: 8, close: 12, volume: 100 },
    { time: 60, open: 12, high: 18, low: 11, close: 15, volume: 200 },
  ];
  const ha = heikinAshi(bars);
  assert.strictEqual(ha[0].open, 11);
  assert.strictEqual(ha[0].close, 11);
  assert.strictEqual(ha[0].high, 14);
  assert.strictEqual(ha[0].low, 8);
  assert.strictEqual(ha[1].open, 11);
  assert.strictEqual(ha[1].close, 14);
  assert.strictEqual(ha[1].high, 18);
  assert.strictEqual(ha[1].low, 11);
});
