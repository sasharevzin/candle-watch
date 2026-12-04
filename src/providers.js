// Market data providers. Runs in the Electron main process (no CORS issues).
//   - Crypto pairs ending in USDT/USDC/BUSD -> Binance public market data
//   - Everything else (stocks, ETFs, indices) -> Yahoo Finance chart endpoint

const BINANCE = "https://data-api.binance.vision/api/v3";
const YAHOO = "https://query1.finance.yahoo.com/v8/finance/chart";
const UA = "Mozilla/5.0 (candle-watch)";

const isCrypto = (s) => /(USDT|USDC|BUSD)$/.test(s);

// timeframe -> provider params
const TIMEFRAMES = {
  "1m": { binance: "1m", yahoo: { interval: "1m", range: "1d" } },
  "5m": { binance: "5m", yahoo: { interval: "5m", range: "5d" } },
  "15m": { binance: "15m", yahoo: { interval: "15m", range: "1mo" } },
  "1h": { binance: "1h", yahoo: { interval: "60m", range: "3mo" } },
  "1d": { binance: "1d", yahoo: { interval: "1d", range: "2y" } },
};

async function getJson(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res.json();
}

// Short Yahoo ranges used when we only need the latest bars (live polling)
const LIVE_RANGE = { "1m": "1d", "5m": "1d", "15m": "1d", "60m": "5d", "1d": "5d" };

async function candles(symbol, timeframe, limit = 500, live = false) {
  const tf = TIMEFRAMES[timeframe];
  if (!tf) throw new Error(`Unknown timeframe ${timeframe}`);

  if (isCrypto(symbol)) {
    const rows = await getJson(
      `${BINANCE}/klines?symbol=${symbol}&interval=${tf.binance}&limit=${limit}`
    );
    return rows.map((k) => ({
      time: Math.floor(k[0] / 1000),
      open: +k[1],
      high: +k[2],
      low: +k[3],
      close: +k[4],
      volume: +k[5],
    }));
  }

  const { interval } = tf.yahoo;
  const range = live ? LIVE_RANGE[interval] : tf.yahoo.range;
  const data = await getJson(
    `${YAHOO}/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`
  );
  const r = data.chart?.result?.[0];
  if (!r) throw new Error(data.chart?.error?.description || `No data for ${symbol}`);
  const q = r.indicators.quote[0];
  const out = [];
  (r.timestamp || []).forEach((t, i) => {
    if (q.open[i] == null || q.close[i] == null) return; // skip gaps
    out.push({
      time: t,
      open: q.open[i],
      high: q.high[i],
      low: q.low[i],
      close: q.close[i],
      volume: q.volume[i] || 0,
    });
  });
  return out.slice(-limit);
}

const toQuote = (t) => ({
  price: +t.lastPrice,
  change: +t.priceChange,
  changePct: +t.priceChangePercent,
});

async function cryptoQuotes(symbols) {
  if (!symbols.length) return {};
  const out = {};
  try {
    const list = encodeURIComponent(JSON.stringify(symbols));
    const rows = await getJson(`${BINANCE}/ticker/24hr?symbols=${list}`);
    for (const t of rows) out[t.symbol] = toQuote(t);
  } catch {
    // One invalid symbol fails the whole batch, so retry individually.
    await Promise.all(
      symbols.map((s) =>
        getJson(`${BINANCE}/ticker/24hr?symbol=${s}`)
          .then((t) => (out[s] = toQuote(t)))
          .catch((e) => (out[s] = { error: e.message }))
      )
    );
  }
  return out;
}

async function stockQuote(symbol) {
  const data = await getJson(`${YAHOO}/${encodeURIComponent(symbol)}?interval=1d&range=5d`);
  const r = data.chart?.result?.[0];
  if (!r) throw new Error(data.chart?.error?.description || `No data for ${symbol}`);
  const price = r.meta.regularMarketPrice;
  const closes = (r.indicators.quote[0].close || []).filter((c) => c != null);
  const prev = closes.length > 1 ? closes[closes.length - 2] : r.meta.chartPreviousClose;
  const change = price - prev;
  return { price, change, changePct: prev ? (change / prev) * 100 : 0 };
}

// Returns { SYMBOL: {price, change, changePct} | {error} }
async function quotes(symbols) {
  const out = {};
  const crypto = symbols.filter(isCrypto);
  const stocks = symbols.filter((s) => !isCrypto(s));

  await Promise.all([
    cryptoQuotes(crypto)
      .then((q) => Object.assign(out, q))
      .catch((e) => crypto.forEach((s) => (out[s] = { error: e.message }))),
    ...stocks.map((s) =>
      stockQuote(s)
        .then((q) => (out[s] = q))
        .catch((e) => (out[s] = { error: e.message }))
    ),
  ]);
  for (const s of crypto) if (!out[s]) out[s] = { error: "Unknown symbol" };
  return out;
}

module.exports = { candles, quotes, TIMEFRAMES };
