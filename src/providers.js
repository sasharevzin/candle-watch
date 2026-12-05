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
  "1w": { binance: "1w", yahoo: { interval: "1wk", range: "10y" } },
  "1M": { binance: "1M", yahoo: { interval: "1mo", range: "max" } },
};

async function getJson(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res.json();
}

// Short Yahoo ranges used when we only need the latest bars (live polling)
const LIVE_RANGE = { "1m": "1d", "5m": "1d", "15m": "1d", "60m": "5d", "1d": "5d", "1wk": "1mo", "1mo": "3mo" };
const NON_INTRADAY_INTERVALS = new Set(["1d", "1wk", "1mo"]);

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
  const prePost = extended && !NON_INTRADAY_INTERVALS.has(interval) ? "&includePrePost=true" : "";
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

// Regular-session price and change from Yahoo chart meta, shared by the watchlist and the details
// card so both always show the same change.
function regularChange(m) {
  const price = m.regularMarketPrice;
  const pct = m.regularMarketChangePercent;
  const prev = pct != null ? price / (1 + pct / 100) : m.previousClose ?? m.chartPreviousClose;
  const change = price - prev;
  return { price, prev, change, changePct: prev ? (change / prev) * 100 : 0 };
}

// True from pre-market open to after-hours close today, the only time stock prices move.
function isTrading(cp, nowSec = Date.now() / 1000) {
  return nowSec >= (cp?.pre || cp?.regular)?.start && nowSec < (cp?.post || cp?.regular)?.end;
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
  const { price, change, changePct } = regularChange(m);
  const out = { price, change, changePct, trading: isTrading(m.currentTradingPeriod) };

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

function marketStatusFromPeriods(cp, nowSec = Math.floor(Date.now() / 1000)) {
  if (!cp) return "Market closed";
  const inPeriod = (p) => p && nowSec >= p.start && nowSec < p.end;
  if (inPeriod(cp.regular)) return "Market open";
  if (inPeriod(cp.pre)) return "Pre-market";
  if (inPeriod(cp.post)) return "After hours";
  return "Market closed";
}

async function symbolDetails(symbol) {
  if (isCrypto(symbol)) {
    const [t, klines] = await Promise.all([
      getJson(`${BINANCE}/ticker/24hr?symbol=${symbol}`),
      getJson(`${BINANCE}/klines?symbol=${symbol}&interval=1d&limit=365`),
    ]);
    const m = symbol.match(/^(.+?)(USDT|USDC|BUSD)$/);
    const quoteCur = m ? m[2] : "USD";
    const baseName = m ? `${m[1]} / ${quoteCur}` : symbol;
    const vols30 = klines.slice(-30).map((k) => +k[5]).filter((v) => v > 0);
    const avgVolume30d = vols30.length ? vols30.reduce((a, b) => a + b, 0) / vols30.length : null;
    let week52Low = Infinity;
    let week52High = -Infinity;
    for (const k of klines) {
      const lo = +k[3];
      const hi = +k[2];
      if (lo < week52Low) week52Low = lo;
      if (hi > week52High) week52High = hi;
    }
    return {
      symbol,
      name: baseName,
      exchange: "BINANCE",
      instrumentType: "Crypto",
      currency: quoteCur,
      price: +t.lastPrice,
      change: +t.priceChange,
      changePct: +t.priceChangePercent,
      marketStatus: "24/7 Live",
      lastUpdate: Math.floor(Date.now() / 1000),
      volume: +t.volume,
      avgVolume30d,
      dayLow: +t.lowPrice,
      dayHigh: +t.highPrice,
      dayOpen: +t.openPrice,
      week52Low: Number.isFinite(week52Low) ? week52Low : null,
      week52High: Number.isFinite(week52High) ? week52High : null,
    };
  }

  const data = await getJson(`${YAHOO}/${encodeURIComponent(symbol)}?interval=1d&range=2mo`);
  const r = data.chart?.result?.[0];
  if (!r) throw new Error(data.chart?.error?.description || `No data for ${symbol}`);
  const m = r.meta;
  const { price, prev, change, changePct } = regularChange(m);
  const q = r.indicators?.quote?.[0] || {};
  const vols = (q.volume || []).filter((v) => v != null && v > 0);
  const last30 = vols.slice(-30);
  const avgVolume30d = last30.length ? last30.reduce((a, b) => a + b, 0) / last30.length : null;
  const opens = (q.open || []).filter((v) => v != null);
  const dayOpen = opens.length ? opens[opens.length - 1] : prev;

  return {
    symbol,
    name: m.longName || m.shortName || symbol,
    exchange: m.fullExchangeName || m.exchangeName || "",
    instrumentType: m.instrumentType || "",
    currency: m.currency || "USD",
    price,
    change,
    changePct,
    marketStatus: marketStatusFromPeriods(m.currentTradingPeriod),
    lastUpdate: m.regularMarketTime || Math.floor(Date.now() / 1000),
    volume: m.regularMarketVolume ?? (vols.length ? vols[vols.length - 1] : null),
    avgVolume30d,
    dayLow: m.regularMarketDayLow ?? null,
    dayHigh: m.regularMarketDayHigh ?? null,
    dayOpen,
    week52Low: m.fiftyTwoWeekLow ?? null,
    week52High: m.fiftyTwoWeekHigh ?? null,
  };
}

module.exports = { candles, quotes, symbolDetails, isTrading };
