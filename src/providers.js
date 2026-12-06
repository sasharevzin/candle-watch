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

function computePerformance(dailyBars, currentPrice) {
  if (!dailyBars.length || currentPrice == null) return {};
  const last = dailyBars[dailyBars.length - 1];
  const lastSec = last.time;
  const pctFrom = (refPrice) => (refPrice ? ((currentPrice - refPrice) / refPrice) * 100 : null);

  const findAtOrBefore = (targetSec) => {
    for (let i = dailyBars.length - 1; i >= 0; i--) {
      if (dailyBars[i].time <= targetSec) return dailyBars[i].close;
    }
    return null;
  };

  const day = 86400;
  const yearStart = Date.UTC(new Date(lastSec * 1000).getUTCFullYear(), 0, 1) / 1000;
  const ytdBar = dailyBars.find((b) => b.time >= yearStart);
  const ytdRef = findAtOrBefore(yearStart - 1) ?? ytdBar?.open ?? ytdBar?.close ?? null;

  return {
    "1W": pctFrom(findAtOrBefore(lastSec - 7 * day)),
    "1M": pctFrom(findAtOrBefore(lastSec - 30 * day)),
    "3M": pctFrom(findAtOrBefore(lastSec - 91 * day)),
    "6M": pctFrom(findAtOrBefore(lastSec - 182 * day)),
    "YTD": pctFrom(ytdRef),
    "1Y": pctFrom(findAtOrBefore(lastSec - 365 * day)),
  };
}

function computeSeasonals(dailyBars) {
  if (!dailyBars.length) return [];
  const byYear = new Map();
  for (const b of dailyBars) {
    const d = new Date(b.time * 1000);
    const y = d.getUTCFullYear();
    const startOfYear = Date.UTC(y, 0, 1);
    const dayOfYear = Math.floor((b.time * 1000 - startOfYear) / 86400000);
    if (!byYear.has(y)) byYear.set(y, []);
    byYear.get(y).push({ dayOfYear, close: b.close });
  }
  const years = [...byYear.keys()].sort((a, b) => b - a).slice(0, 3);
  return years
    .map((year) => {
      const pts = byYear.get(year);
      if (!pts || pts.length < 2) return null;
      const base = pts[0].close;
      if (!base) return null;
      return {
        year,
        points: pts.map((p) => ({ d: p.dayOfYear, pct: ((p.close - base) / base) * 100 })),
      };
    })
    .filter(Boolean);
}

async function fetchIncomeStatement(symbol) {
  try {
    const nowSec = Math.floor(Date.now() / 1000) + 86400;
    const fiveYearsAgo = nowSec - 6 * 365 * 86400;
    const url = `https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(
      symbol
    )}?type=annualTotalRevenue,annualNetIncome&period1=${fiveYearsAgo}&period2=${nowSec}`;
    const data = await getJson(url);
    const results = data.timeseries?.result || [];
    const byYear = new Map();
    for (const item of results) {
      const key = item.meta?.type?.[0];
      if (key !== "annualTotalRevenue" && key !== "annualNetIncome") continue;
      for (const entry of item[key] || []) {
        const y = String(entry.asOfDate || "").slice(0, 4);
        const val = entry.reportedValue?.raw;
        if (!y || val == null) continue;
        if (!byYear.has(y)) byYear.set(y, { year: `'${y.slice(2)}`, fullYear: y, revenue: null, netIncome: null });
        if (key === "annualTotalRevenue") byYear.get(y).revenue = val;
        if (key === "annualNetIncome") byYear.get(y).netIncome = val;
      }
    }
    return [...byYear.values()]
      .filter((r) => r.revenue != null && r.netIncome != null)
      .sort((a, b) => a.fullYear.localeCompare(b.fullYear))
      .slice(-5)
      .map((r) => ({
        year: r.year,
        revenue: r.revenue,
        netIncome: r.netIncome,
        marginPct: r.revenue ? (r.netIncome / r.revenue) * 100 : 0,
      }));
  } catch {
    return [];
  }
}

async function symbolDetails(symbol) {
  if (isCrypto(symbol)) {
    const [t, klines] = await Promise.all([
      getJson(`${BINANCE}/ticker/24hr?symbol=${symbol}`),
      getJson(`${BINANCE}/klines?symbol=${symbol}&interval=1d&limit=1000`),
    ]);
    const m = symbol.match(/^(.+?)(USDT|USDC|BUSD)$/);
    const quoteCur = m ? m[2] : "USD";
    const baseName = m ? `${m[1]} / ${quoteCur}` : symbol;
    const last365 = klines.slice(-365);
    const vols30 = last365.slice(-30).map((k) => +k[5]).filter((v) => v > 0);
    const avgVolume30d = vols30.length ? vols30.reduce((a, b) => a + b, 0) / vols30.length : null;
    let week52Low = Infinity;
    let week52High = -Infinity;
    for (const k of last365) {
      const lo = +k[3];
      const hi = +k[2];
      if (lo < week52Low) week52Low = lo;
      if (hi > week52High) week52High = hi;
    }
    const dailyBars = klines.map((k) => ({ time: Math.floor(k[0] / 1000), open: +k[1], close: +k[4] }));
    const price = +t.lastPrice;
    return {
      symbol,
      name: baseName,
      exchange: "BINANCE",
      instrumentType: "Crypto",
      currency: quoteCur,
      price,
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
      performance: computePerformance(dailyBars, price),
      seasonals: computeSeasonals(dailyBars),
      incomeStatement: [],
    };
  }

  const [data, incomeStatement] = await Promise.all([
    getJson(`${YAHOO}/${encodeURIComponent(symbol)}?interval=1d&range=3y`),
    fetchIncomeStatement(symbol),
  ]);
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

  const dailyBars = [];
  (r.timestamp || []).forEach((t, i) => {
    if (q.close?.[i] != null) dailyBars.push({ time: t, open: q.open?.[i] ?? q.close[i], close: q.close[i] });
  });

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
    performance: computePerformance(dailyBars, price),
    seasonals: computeSeasonals(dailyBars),
    incomeStatement,
  };
}

const CRYPTO_SEARCH = [
  { symbol: "BTCUSDT", name: "Bitcoin / USDT", exchange: "BINANCE", type: "CRYPTO", keys: ["BTC", "BITCOIN"] },
  { symbol: "ETHUSDT", name: "Ethereum / USDT", exchange: "BINANCE", type: "CRYPTO", keys: ["ETH", "ETHEREUM"] },
  { symbol: "SOLUSDT", name: "Solana / USDT", exchange: "BINANCE", type: "CRYPTO", keys: ["SOL", "SOLANA"] },
  { symbol: "BNBUSDT", name: "BNB / USDT", exchange: "BINANCE", type: "CRYPTO", keys: ["BNB", "BINANCE"] },
  { symbol: "XRPUSDT", name: "XRP / USDT", exchange: "BINANCE", type: "CRYPTO", keys: ["XRP", "RIPPLE"] },
  { symbol: "DOGEUSDT", name: "Dogecoin / USDT", exchange: "BINANCE", type: "CRYPTO", keys: ["DOGE", "DOGECOIN"] },
  { symbol: "ADAUSDT", name: "Cardano / USDT", exchange: "BINANCE", type: "CRYPTO", keys: ["ADA", "CARDANO"] },
  { symbol: "AVAXUSDT", name: "Avalanche / USDT", exchange: "BINANCE", type: "CRYPTO", keys: ["AVAX", "AVALANCHE"] },
  { symbol: "LINKUSDT", name: "Chainlink / USDT", exchange: "BINANCE", type: "CRYPTO", keys: ["LINK", "CHAINLINK"] },
];

async function searchSymbols(query) {
  const q = String(query || "").trim();
  if (!q) return [];
  const up = q.toUpperCase();
  const out = [];
  const seen = new Set();

  for (const c of CRYPTO_SEARCH) {
    if (c.symbol.startsWith(up) || c.keys.some((k) => k.startsWith(up) || up.includes(k))) {
      out.push({ symbol: c.symbol, name: c.name, exchange: c.exchange, type: c.type });
      seen.add(c.symbol);
    }
  }

  try {
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0`;
    const data = await getJson(url);
    for (const item of data.quotes || []) {
      if (!item.symbol || seen.has(item.symbol)) continue;
      if (item.quoteType === "OPTION") continue;
      seen.add(item.symbol);
      out.push({
        symbol: item.symbol,
        name: item.shortname || item.longname || item.symbol,
        exchange: item.exchDisp || item.exchange || "",
        type: item.quoteType || "",
      });
    }
  } catch {
    /* return crypto matches if Yahoo search fails */
  }
  return out.slice(0, 8);
}

module.exports = { candles, quotes, symbolDetails, searchSymbols, isTrading };
