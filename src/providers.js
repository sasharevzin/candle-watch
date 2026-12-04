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

// Regular-session [start, end) windows (unix seconds) from a Yahoo chart result.
function regularSessions(meta) {
  const tp = meta.tradingPeriods;
  const periods = Array.isArray(tp) ? tp.flat() : tp?.regular?.flat() || [];
  if (!periods.length && meta.currentTradingPeriod?.regular) periods.push(meta.currentTradingPeriod.regular);
  return periods.map((p) => [p.start, p.end]);
}

// `extended` adds pre-market and after-hours bars for stocks; those bars get `ext: "pre" | "post"`.
async function candles(symbol, timeframe, limit = 500, live = false, extended = false) {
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
  const prePost = extended && interval !== "1d" ? "&includePrePost=true" : "";
  const data = await getJson(
    `${YAHOO}/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}${prePost}`
  );
  const r = data.chart?.result?.[0];
  if (!r) throw new Error(data.chart?.error?.description || `No data for ${symbol}`);
  const q = r.indicators.quote[0];
  const sessions = prePost ? regularSessions(r.meta) : [];
  // pre-market ends at most 12h before a session opens; after-hours is further from the next open
  const extKind = (t) =>
    !sessions.length || sessions.some(([s, e]) => t >= s && t < e)
      ? null
      : sessions.some(([s]) => s > t && s - t < 12 * 3600)
        ? "pre"
        : "post";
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
      ...(extKind(t) && { ext: extKind(t) }),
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

// Regular-session price and change, plus the latest pre-market / after-hours price when the
// newest bar is outside the regular session (extPrice, extChangePct vs the regular price).
async function stockQuote(symbol) {
  const data = await getJson(
    `${YAHOO}/${encodeURIComponent(symbol)}?interval=5m&range=1d&includePrePost=true`
  );
  const r = data.chart?.result?.[0];
  if (!r) throw new Error(data.chart?.error?.description || `No data for ${symbol}`);
  const m = r.meta;
  const price = m.regularMarketPrice;
  const pct = m.regularMarketChangePercent;
  const prev = pct != null ? price / (1 + pct / 100) : m.previousClose ?? m.chartPreviousClose;
  const change = price - prev;
  const out = { price, change, changePct: prev ? (change / prev) * 100 : 0 };

  const ts = r.timestamp || [];
  const closes = r.indicators.quote[0].close || [];
  let i = closes.length - 1;
  while (i >= 0 && closes[i] == null) i--;
  const reg = m.currentTradingPeriod?.regular;
  if (i >= 0 && reg && (ts[i] < reg.start || ts[i] >= reg.end)) {
    out.extPrice = closes[i];
    out.extChangePct = ((closes[i] - price) / price) * 100;
  }
  return out;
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
