const test = require("node:test");
const assert = require("node:assert");
const providers = require("../src/providers");

// 2026-12-04 ET: pre 04:00, regular 09:30-16:00, post until 20:00 (unix seconds)
const PRE = 1796374800;
const OPEN = 1796394600;
const CLOSE = 1796418000;

let calls = [];
function mockFetch(body) {
  calls = [];
  global.fetch = async (url) => {
    calls.push(url);
    return { ok: true, json: async () => body };
  };
}

const yahoo = (meta, timestamp, closes) => ({
  chart: {
    result: [
      {
        meta,
        timestamp,
        indicators: { quote: [{ open: closes, high: closes, low: closes, close: closes, volume: closes.map(() => 5) }] },
      },
    ],
  },
});

test("stock candles with extended hours tag pre-market and after-hours bars", async () => {
  const meta = {
    tradingPeriods: {
      pre: [[{ start: PRE, end: OPEN }]],
      regular: [[{ start: OPEN, end: CLOSE }]],
      post: [[{ start: CLOSE, end: CLOSE + 4 * 3600 }]],
    },
  };
  mockFetch(yahoo(meta, [PRE + 600, OPEN, CLOSE - 300, CLOSE + 600], [1, 2, 3, 4]));
  const bars = await providers.candles("AAPL", "5m", 500, false, true);
  assert.match(calls[0], /interval=5m&range=5d&includePrePost=true$/);
  assert.deepStrictEqual(
    bars.map((b) => [b.close, b.ext]),
    [[1, "pre"], [2, undefined], [3, undefined], [4, "post"]]
  );
});

test("stock candles without extended hours do not ask for them", async () => {
  mockFetch(yahoo({}, [OPEN], [2]));
  const bars = await providers.candles("AAPL", "5m");
  assert.doesNotMatch(calls[0], /includePrePost/);
  assert.strictEqual(bars[0].ext, undefined);
});

test("stock candles skip gaps", async () => {
  mockFetch(yahoo({}, [OPEN, OPEN + 300, OPEN + 600], [2, null, 4]));
  const bars = await providers.candles("AAPL", "5m");
  assert.deepStrictEqual(bars.map((b) => b.close), [2, 4]);
});

test("crypto candles come from Binance klines", async () => {
  mockFetch([[1796394600000, "1", "3", "0.5", "2", "10"]]);
  const bars = await providers.candles("BTCUSDT", "1m");
  assert.match(calls[0], /binance.*symbol=BTCUSDT&interval=1m/);
  assert.deepStrictEqual(bars, [{ time: 1796394600, open: 1, high: 3, low: 0.5, close: 2, volume: 10 }]);
});

test("weekly and monthly timeframes map to Binance and Yahoo without prePost", async () => {
  mockFetch(yahoo({}, [OPEN], [10]));
  await providers.candles("AAPL", "1w", 500, false, true);
  assert.match(calls[0], /interval=1wk&range=10y$/);

  mockFetch(yahoo({}, [OPEN], [10]));
  await providers.candles("AAPL", "1M", 500, false, true);
  assert.match(calls[0], /interval=1mo&range=max$/);

  mockFetch([[1796394600000, "1", "3", "0.5", "2", "10"]]);
  await providers.candles("BTCUSDT", "1w");
  assert.match(calls[0], /interval=1w/);

  mockFetch([[1796394600000, "1", "3", "0.5", "2", "10"]]);
  await providers.candles("BTCUSDT", "1M");
  assert.match(calls[0], /interval=1M/);
});

test("stock quote includes the after-hours price", async () => {
  const meta = {
    regularMarketPrice: 100,
    regularMarketChangePercent: -2,
    currentTradingPeriod: { regular: { start: OPEN, end: CLOSE } },
  };
  mockFetch(yahoo(meta, [CLOSE - 300, CLOSE + 300, CLOSE + 600], [100, 101, null]));
  const q = (await providers.quotes(["AAPL"])).AAPL;
  assert.strictEqual(q.price, 100);
  assert.ok(Math.abs(q.changePct + 2) < 1e-9);
  assert.strictEqual(q.extPrice, 101);
  assert.ok(Math.abs(q.extChangePct - 1) < 1e-9);
});

test("stock quote has no extended price during regular hours", async () => {
  const meta = {
    regularMarketPrice: 100,
    regularMarketChangePercent: 1,
    currentTradingPeriod: { regular: { start: OPEN, end: CLOSE } },
  };
  mockFetch(yahoo(meta, [OPEN, OPEN + 300], [99, 100]));
  const q = (await providers.quotes(["AAPL"])).AAPL;
  assert.strictEqual(q.extPrice, undefined);
});

test("a failing symbol reports an error without failing the others", async () => {
  global.fetch = async (url) =>
    url.includes("BAD")
      ? { ok: false, status: 404, statusText: "Not Found" }
      : { ok: true, json: async () => yahoo({ regularMarketPrice: 5, regularMarketChangePercent: 0 }, [], []) };
  const q = await providers.quotes(["BAD", "AAPL"]);
  assert.ok(q.BAD.error);
  assert.strictEqual(q.AAPL.price, 5);
});

test("symbolDetails returns metadata, 30d avg volume and ranges for stocks", async () => {
  const meta = {
    longName: "Invesco QQQ Trust",
    fullExchangeName: "NASDAQ",
    instrumentType: "ETF",
    currency: "USD",
    regularMarketPrice: 500,
    regularMarketChangePercent: -2,
    regularMarketVolume: 50000000,
    regularMarketDayLow: 495,
    regularMarketDayHigh: 510,
    fiftyTwoWeekLow: 400,
    fiftyTwoWeekHigh: 550,
    regularMarketTime: OPEN,
  };
  mockFetch(yahoo(meta, [OPEN, OPEN + 86400], [505, 500]));
  const d = await providers.symbolDetails("QQQ");
  assert.strictEqual(d.name, "Invesco QQQ Trust");
  assert.strictEqual(d.exchange, "NASDAQ");
  assert.strictEqual(d.dayLow, 495);
  assert.strictEqual(d.week52High, 550);
  assert.strictEqual(d.avgVolume30d, 5);
});

test("searchSymbols finds crypto and Yahoo company matches", async () => {
  mockFetch({
    quotes: [
      { symbol: "NVDA", shortname: "NVIDIA Corporation", exchDisp: "NASDAQ", quoteType: "EQUITY" },
      { symbol: "OPT1", shortname: "Ignored Option", quoteType: "OPTION" },
    ],
  });
  const res = await providers.searchSymbols("nvidia");
  assert.strictEqual(res.length, 1);
  assert.strictEqual(res[0].symbol, "NVDA");
  assert.strictEqual(res[0].name, "NVIDIA Corporation");

  mockFetch({ quotes: [] });
  const cryptoRes = await providers.searchSymbols("bitcoin");
  assert.strictEqual(cryptoRes[0].symbol, "BTCUSDT");
});

test("isTrading covers pre-market to after-hours and nothing else", () => {
  const cp = {
    pre: { start: PRE, end: OPEN },
    regular: { start: OPEN, end: CLOSE },
    post: { start: CLOSE, end: CLOSE + 4 * 3600 },
  };
  assert.strictEqual(providers.isTrading(cp, PRE - 1), false);
  assert.strictEqual(providers.isTrading(cp, PRE), true);
  assert.strictEqual(providers.isTrading(cp, CLOSE + 3600), true);
  assert.strictEqual(providers.isTrading(cp, CLOSE + 4 * 3600), false);
  assert.strictEqual(providers.isTrading({ regular: { start: OPEN, end: CLOSE } }, PRE + 60), false);
  assert.strictEqual(providers.isTrading(undefined, OPEN), false);
});
