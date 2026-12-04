const test = require("node:test");
const assert = require("node:assert");
const { sma, vwap } = require("../src/indicators");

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
