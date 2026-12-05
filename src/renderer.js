const { createChart, CandlestickSeries, LineSeries, HistogramSeries, CrosshairMode, LineStyle } = LightweightCharts;

const TIMEFRAMES = ["1m", "5m", "15m", "1h", "1d", "1w", "1M"];
const isIntraday = (tf) => !["1d", "1w", "1M"].includes(tf);
const STOCK_POLL_MS = 2000; // stocks have no free stream, so poll fast
const STOCK_QUOTE_POLL_MS = 5000;
const SLOW_POLL_MS = 60000; // market closed or window hidden: prices barely move, so poll gently
const ZOOM_SENSITIVITY = 0.004; // higher = faster wheel zoom
const MIN_BARS = 5;
const RIGHT_OFFSET = 5;
const UP = "#26a69a";
const DOWN = "#ef5350";
const UP_EXT = "rgba(38, 166, 154, 0.4)"; // pre-market / after-hours bars are drawn faded
const DOWN_EXT = "rgba(239, 83, 80, 0.4)";

const $ = (id) => document.getElementById(id);
const isCrypto = (s) => /(USDT|USDC|BUSD)$/.test(s);

function defaultIndicators() {
  return {
    bb: { enabled: false, source: "close", length: 20, stdDev: 2, color: "#2962ff" },
    macd: { enabled: false, source: "close", fast: 12, slow: 26, signal: 9, macdColor: "#2962ff", signalColor: "#ff9800" },
    stochRsi: { enabled: false, source: "close", rsiLen: 14, stochLen: 14, kSmooth: 3, dSmooth: 3, kColor: "#2962ff", dColor: "#ff9800" },
    multi: {
      enabled: false,
      ...DEFAULT_MULTI_CFG,
      emaLengths: [...DEFAULT_MULTI_CFG.emaLengths],
      emaColors: [...DEFAULT_MULTI_CFG.emaColors],
      emaVisible: [...DEFAULT_MULTI_CFG.emaVisible],
      smaLengths: [...DEFAULT_MULTI_CFG.smaLengths],
      smaColors: [...DEFAULT_MULTI_CFG.smaColors],
      smaVisible: [...DEFAULT_MULTI_CFG.smaVisible],
    },
  };
}

function mergeIndicators(saved = {}) {
  const def = defaultIndicators();
  const s = saved || {};
  return {
    bb: { ...def.bb, ...(s.bb || {}) },
    macd: { ...def.macd, ...(s.macd || {}) },
    stochRsi: { ...def.stochRsi, ...(s.stochRsi || {}) },
    multi: {
      ...def.multi,
      ...(s.multi || {}),
      emaLengths: Array.isArray(s.multi?.emaLengths) ? [...s.multi.emaLengths] : def.multi.emaLengths,
      emaColors: Array.isArray(s.multi?.emaColors) ? [...s.multi.emaColors] : def.multi.emaColors,
      emaVisible: Array.isArray(s.multi?.emaVisible) ? [...s.multi.emaVisible] : def.multi.emaVisible,
      smaLengths: Array.isArray(s.multi?.smaLengths) ? [...s.multi.smaLengths] : def.multi.smaLengths,
      smaColors: Array.isArray(s.multi?.smaColors) ? [...s.multi.smaColors] : def.multi.smaColors,
      smaVisible: Array.isArray(s.multi?.smaVisible) ? [...s.multi.smaVisible] : def.multi.smaVisible,
    },
  };
}

let state = {
  watchlist: [],
  symbol: "",
  timeframe: "5m",
  tvListId: null,
  extended: true, // pre-market and after-hours bars for stocks
  chartType: "candles",
  detailsCollapsed: false,
  studies: { vol: true, vwap: true, ma: true },
  indicators: defaultIndicators(),
};
let quotes = {};
let lastBars = [];
let symbolInfo = null;
let loadToken = 0; // guards against stale responses after symbol/timeframe switch
let detailsToken = 0;

// ---------- chart ----------
const chart = createChart($("chart"), {
  autoSize: true,
  layout: {
    background: { color: "#131722" },
    textColor: "#d1d4dc",
    panes: { separatorColor: "#2a2e39", separatorHoverColor: "#2962ff", enableResize: true },
  },
  grid: { vertLines: { color: "#1e222d" }, horzLines: { color: "#1e222d" } },
  crosshair: { mode: CrosshairMode.Normal },
  rightPriceScale: { borderColor: "#2a2e39" },
  timeScale: { borderColor: "#2a2e39", timeVisible: true, secondsVisible: false, rightOffset: RIGHT_OFFSET },
  // wheel / pinch are handled by our own (much faster) handler below
  handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
  handleScale: { mouseWheel: false, pinch: false, axisPressedMouseMove: true },
});

let series = null;
let prevCloseLine = null;

function makeSeries() {
  if (series) chart.removeSeries(series);
  prevCloseLine = null;
  series =
    state.chartType !== "line"
      ? chart.addSeries(CandlestickSeries, {
          upColor: UP,
          downColor: DOWN,
          wickUpColor: UP,
          wickDownColor: DOWN,
          borderVisible: false,
        })
      : chart.addSeries(LineSeries, { color: "#2962ff", lineWidth: 2 });
}

function chartBars() {
  return state.chartType === "heikin" ? heikinAshi(lastBars) : lastBars;
}

// ---------- studies & indicators ----------
const quiet = { lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
const volSeries = chart.addSeries(HistogramSeries, { priceFormat: { type: "volume" }, priceScaleId: "vol", ...quiet });
chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
const vwapSeries = chart.addSeries(LineSeries, { color: "#ff9800", ...quiet });
const ma20Series = chart.addSeries(LineSeries, { color: "#f7c948", ...quiet });
const ma50Series = chart.addSeries(LineSeries, { color: "#ab47bc", ...quiet });

// Standalone Bollinger Bands
const bbUpperSeries = chart.addSeries(LineSeries, { color: "#2962ff", ...quiet });
const bbMiddleSeries = chart.addSeries(LineSeries, { color: "#2962ff", lineStyle: LineStyle.Dashed, ...quiet });
const bbLowerSeries = chart.addSeries(LineSeries, { color: "#2962ff", ...quiet });

// MultiSmaEmaBb_RRB overlay series (5 EMAs, 5 SMAs, 3 BB lines)
const multiEmaSeries = DEFAULT_MULTI_CFG.emaColors.map((color) => chart.addSeries(LineSeries, { color, ...quiet }));
const multiSmaSeries = DEFAULT_MULTI_CFG.smaColors.map((color) => chart.addSeries(LineSeries, { color, ...quiet }));
const multiBbUpper = chart.addSeries(LineSeries, { color: DEFAULT_MULTI_CFG.bbColor, ...quiet });
const multiBbMiddle = chart.addSeries(LineSeries, { color: DEFAULT_MULTI_CFG.bbColor, lineStyle: LineStyle.Dashed, ...quiet });
const multiBbLower = chart.addSeries(LineSeries, { color: DEFAULT_MULTI_CFG.bbColor, ...quiet });

// Sub-panes for MACD and Stoch RSI
let macdPane = null;
let stochPane = null;

function syncIndicatorPanes() {
  const { macd: macdCfg, stochRsi: stochCfg } = state.indicators;

  if (macdCfg.enabled && !macdPane) {
    const pane = chart.addPane();
    const idx = pane.paneIndex();
    const hist = chart.addSeries(HistogramSeries, { ...quiet }, idx);
    const macdLine = chart.addSeries(LineSeries, { color: macdCfg.macdColor, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false }, idx);
    const sigLine = chart.addSeries(LineSeries, { color: macdCfg.signalColor, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false }, idx);
    macdLine.createPriceLine({ price: 0, color: "#363a45", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false });
    macdPane = { pane, hist, macd: macdLine, signal: sigLine };
  } else if (!macdCfg.enabled && macdPane) {
    chart.removePane(macdPane.pane.paneIndex());
    macdPane = null;
  }

  if (stochCfg.enabled && !stochPane) {
    const pane = chart.addPane();
    const idx = pane.paneIndex();
    const k = chart.addSeries(LineSeries, { color: stochCfg.kColor, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false }, idx);
    const d = chart.addSeries(LineSeries, { color: stochCfg.dColor, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false }, idx);
    k.createPriceLine({ price: 80, color: "#787b86", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false });
    k.createPriceLine({ price: 20, color: "#787b86", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false });
    stochPane = { pane, k, d };
  } else if (!stochCfg.enabled && stochPane) {
    chart.removePane(stochPane.pane.paneIndex());
    stochPane = null;
  }

  const panes = chart.panes();
  if (panes[0]) panes[0].setStretchFactor(panes.length > 1 ? 3 : 1);
  for (let i = 1; i < panes.length; i++) panes[i].setStretchFactor(1);
}

// shortcut: recomputes every study on each live tick (~500 bars), fine at this size.
function renderStudies() {
  syncIndicatorPanes();
  const { vol, vwap: showVwap, ma } = state.studies;
  const intraday = isIntraday(state.timeframe);
  volSeries.setData(
    vol
      ? lastBars.map((b, i) => ({
          time: tzShift(b.time),
          value: b.volume,
          color: b.close >= (lastBars[i - 1]?.close ?? b.open) ? "rgba(38,166,154,0.35)" : "rgba(239,83,80,0.35)",
        }))
      : []
  );
  vwapSeries.setData(showVwap && intraday ? vwap(lastBars, tzShift) : []);
  ma20Series.setData(ma ? sma(lastBars, 20, tzShift) : []);
  ma50Series.setData(ma ? sma(lastBars, 50, tzShift) : []);
  chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.1, bottom: vol ? 0.25 : 0.1 } });

  // Standalone Bollinger Bands
  const bbCfg = state.indicators.bb;
  if (bbCfg.enabled) {
    const bb = bollingerBands(lastBars, bbCfg.length, bbCfg.stdDev, tzShift, bbCfg.source);
    bbUpperSeries.applyOptions({ color: bbCfg.color });
    bbMiddleSeries.applyOptions({ color: bbCfg.color });
    bbLowerSeries.applyOptions({ color: bbCfg.color });
    bbUpperSeries.setData(bb.upper);
    bbMiddleSeries.setData(bb.middle);
    bbLowerSeries.setData(bb.lower);
  } else {
    bbUpperSeries.setData([]);
    bbMiddleSeries.setData([]);
    bbLowerSeries.setData([]);
  }

  // MultiSmaEmaBb_RRB
  const mCfg = state.indicators.multi;
  if (mCfg.enabled) {
    const res = multiSmaEmaBb(lastBars, mCfg, tzShift);
    multiEmaSeries.forEach((s, i) => {
      s.applyOptions({ color: mCfg.emaColors[i] || DEFAULT_MULTI_CFG.emaColors[i] });
      s.setData(res.emas[i] || []);
    });
    multiSmaSeries.forEach((s, i) => {
      s.applyOptions({ color: mCfg.smaColors[i] || DEFAULT_MULTI_CFG.smaColors[i] });
      s.setData(res.smas[i] || []);
    });
    const mbbColor = mCfg.bbColor || DEFAULT_MULTI_CFG.bbColor;
    multiBbUpper.applyOptions({ color: mbbColor });
    multiBbMiddle.applyOptions({ color: mbbColor });
    multiBbLower.applyOptions({ color: mbbColor });
    multiBbUpper.setData(res.bb.upper);
    multiBbMiddle.setData(res.bb.middle);
    multiBbLower.setData(res.bb.lower);
  } else {
    multiEmaSeries.forEach((s) => s.setData([]));
    multiSmaSeries.forEach((s) => s.setData([]));
    multiBbUpper.setData([]);
    multiBbMiddle.setData([]);
    multiBbLower.setData([]);
  }

  // MACD sub-pane
  if (macdPane) {
    const mc = state.indicators.macd;
    const m = macd(lastBars, mc.fast, mc.slow, mc.signal, tzShift, mc.source);
    macdPane.macd.applyOptions({ color: mc.macdColor });
    macdPane.signal.applyOptions({ color: mc.signalColor });
    macdPane.hist.setData(m.histogram);
    macdPane.macd.setData(m.macd);
    macdPane.signal.setData(m.signal);
  }

  // Stoch RSI sub-pane
  if (stochPane) {
    const sc = state.indicators.stochRsi;
    const sr = stochRsi(lastBars, sc.rsiLen, sc.stochLen, sc.kSmooth, sc.dSmooth, tzShift, sc.source);
    stochPane.k.applyOptions({ color: sc.kColor });
    stochPane.d.applyOptions({ color: sc.dColor });
    stochPane.k.setData(sr.k);
    stochPane.d.setData(sr.d);
  }

  renderPrevClose();
}

// Dashed line at the previous regular-session close (stocks only; crypto has no close).
function renderPrevClose() {
  if (!series) return;
  const q = quotes[state.symbol];
  const price = q && !q.error && !isCrypto(state.symbol) ? q.price - q.change : null;
  if (prevCloseLine && prevCloseLine.options().price === price) return;
  if (prevCloseLine) series.removePriceLine(prevCloseLine);
  prevCloseLine =
    price == null
      ? null
      : series.createPriceLine({
          price,
          color: "#787b86",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: "Prev close",
        });
}

// lightweight-charts renders timestamps as UTC; shift so axis shows local time.
const tzShift = (t) => t - new Date(t * 1000).getTimezoneOffset() * 60;

function toPoint(b) {
  const time = tzShift(b.time);
  if (state.chartType === "line") return { time, value: b.close, ...(b.ext && { color: "rgba(41, 98, 255, 0.45)" }) };
  const p = { time, open: b.open, high: b.high, low: b.low, close: b.close };
  if (b.ext) p.color = p.wickColor = b.close >= b.open ? UP_EXT : DOWN_EXT;
  return p;
}

// `ref` picks the decimals (e.g. a price change formatted like its price)
function fmt(n, ref = n) {
  if (n == null || isNaN(n)) return "-";
  const abs = Math.abs(ref);
  const digits = abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: digits });
}

// ---------- zoom ----------
// factor > 1 zooms in. `anchorX` (px) keeps the bar under the cursor fixed; defaults to chart center.
function zoomBy(factor, anchorX) {
  const ts = chart.timeScale();
  const range = ts.getVisibleLogicalRange();
  if (!range) return;
  const x = anchorX ?? $("chart").clientWidth / 2;
  const anchor = ts.coordinateToLogical(x) ?? (range.from + range.to) / 2;
  let from = anchor - (anchor - range.from) / factor;
  let to = anchor + (range.to - anchor) / factor;
  if (to - from < MIN_BARS) {
    const mid = (from + to) / 2;
    from = mid - MIN_BARS / 2;
    to = mid + MIN_BARS / 2;
  }
  ts.setVisibleLogicalRange({ from, to });
}

$("chart").addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const rect = $("chart").getBoundingClientRect();
    const ts = chart.timeScale();
    const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY) && !e.ctrlKey;
    if (horizontal) {
      // trackpad two-finger sideways swipe = pan
      const range = ts.getVisibleLogicalRange();
      if (!range) return;
      const shift = (e.deltaX / rect.width) * (range.to - range.from);
      ts.setVisibleLogicalRange({ from: range.from + shift, to: range.to + shift });
    } else {
      // pinch (ctrlKey) deltas are small, so boost them
      const k = e.ctrlKey ? ZOOM_SENSITIVITY * 4 : ZOOM_SENSITIVITY;
      zoomBy(Math.exp(-e.deltaY * k), e.clientX - rect.left);
    }
  },
  { passive: false }
);

// Default view: only the latest day's bars (from local midnight of the last bar). Daily/weekly/monthly fit all.
function showToday() {
  const ts = chart.timeScale();
  const n = lastBars.length;
  if (!n || !isIntraday(state.timeframe)) return ts.fitContent();
  const midnight = new Date(lastBars[n - 1].time * 1000).setHours(0, 0, 0, 0) / 1000;
  const first = lastBars.findIndex((b) => b.time >= midnight);
  ts.setVisibleLogicalRange({ from: Math.min(first, n - MIN_BARS) - 0.5, to: n - 1 + RIGHT_OFFSET });
}

$("zoom-in").onclick = () => zoomBy(1.6);
$("zoom-out").onclick = () => zoomBy(1 / 1.6);
$("zoom-fit").onclick = () => chart.timeScale().fitContent();
$("zoom-today").onclick = showToday;

// Drag to zoom: with the box tool on (or holding Shift), drag across the chart to zoom to that time span.
let boxMode = false;
let boxStart = null;

function setBoxMode(on) {
  boxMode = on;
  $("zoom-box").classList.toggle("active", on);
  $("chart").classList.toggle("boxing", on);
}

$("zoom-box").onclick = () => setBoxMode(!boxMode);

// capture phase, so the chart's own drag-to-pan never sees this mousedown
$("chart").addEventListener(
  "mousedown",
  (e) => {
    if (e.button !== 0 || !(boxMode || e.shiftKey)) return;
    const rect = $("chart").getBoundingClientRect();
    const paneWidth = rect.width - chart.priceScale("right").width();
    const x = e.clientX - rect.left;
    if (x > paneWidth) return; // on the price axis: keep its own drag-to-scale
    e.stopPropagation();
    e.preventDefault();
    boxStart = { x, paneWidth };
    drawBox(x);
  },
  true
);

function drawBox(x) {
  const box = $("zoom-rect");
  const cx = Math.max(0, Math.min(x, boxStart.paneWidth));
  box.style.left = Math.min(boxStart.x, cx) + "px";
  box.style.width = Math.abs(cx - boxStart.x) + "px";
  box.hidden = false;
  return cx;
}

window.addEventListener("mousemove", (e) => {
  if (boxStart) drawBox(e.clientX - $("chart").getBoundingClientRect().left);
});

window.addEventListener("mouseup", (e) => {
  if (!boxStart) return;
  const x = drawBox(e.clientX - $("chart").getBoundingClientRect().left);
  const ts = chart.timeScale();
  const a = ts.coordinateToLogical(Math.min(boxStart.x, x));
  const b = ts.coordinateToLogical(Math.max(boxStart.x, x));
  boxStart = null;
  $("zoom-rect").hidden = true;
  if (a == null || b == null || b - a < 1) return; // a click, not a drag
  const mid = (a + b) / 2;
  const half = Math.max(b - a, MIN_BARS) / 2;
  ts.setVisibleLogicalRange({ from: mid - half, to: mid + half });
  setBoxMode(false);
});

window.addEventListener("keydown", (e) => {
  if (!$("ind-modal").hidden) {
    if (e.key === "Escape") closeIndicatorModal();
    return;
  }
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
  if (e.key === "+" || e.key === "=") zoomBy(1.4);
  else if (e.key === "-" || e.key === "_") zoomBy(1 / 1.4);
  else if (e.key === "0") chart.timeScale().fitContent();
  else if (e.key === "t" || e.key === "T") showToday();
  else if (e.key === "z" || e.key === "Z") setBoxMode(!boxMode);
  else if (e.key === "Escape") setBoxMode(false);
});

// ---------- legend (OHLC of the bar under the cursor, else the last bar) ----------
function renderLegend(i = lastBars.length - 1) {
  const b = lastBars[i];
  if (!b) return ($("legend").innerHTML = "");
  const prev = lastBars[i - 1]?.close ?? b.open;
  const chg = b.close - prev;
  const dir = chg >= 0 ? "up" : "down";
  const sign = chg >= 0 ? "+" : "";
  const vol = b.volume ? Intl.NumberFormat(undefined, { notation: "compact" }).format(b.volume) : "-";
  $("legend").innerHTML =
    `O <b class="${dir}">${fmt(b.open)}</b> H <b class="${dir}">${fmt(b.high)}</b> ` +
    `L <b class="${dir}">${fmt(b.low)}</b> C <b class="${dir}">${fmt(b.close)}</b> ` +
    `<b class="${dir}">${sign}${fmt(chg, b.close)} (${sign}${((chg / prev) * 100).toFixed(2)}%)</b> Vol <b>${vol}</b>` +
    (b.ext ? ` <span class="tag">${b.ext === "pre" ? "Pre-market" : "After hours"}</span>` : "");
}

let hoverIndex = null;
chart.subscribeCrosshairMove((p) => {
  hoverIndex = p.time && p.logical != null ? Math.round(p.logical) : null;
  renderLegend(hoverIndex ?? undefined);
});

// ---------- data ----------
async function loadChart() {
  const token = ++loadToken;
  setStatus("Loading...");
  subscribeLive();
  try {
    const bars = await api.candles(state.symbol, state.timeframe, undefined, false, state.extended);
    if (token !== loadToken) return;
    lastBars = bars;
    makeSeries();
    series.setData(chartBars().map(toPoint));
    renderStudies();
    renderLegend();
    showToday();
    markLive();
    updateTitle();
  } catch (e) {
    if (token !== loadToken) return;
    setStatus("Error: " + e.message.slice(0, 60));
  }
}

// merge a single (possibly still forming) bar into the chart
function applyBar(bar) {
  if (!series) return;
  const last = lastBars[lastBars.length - 1];
  if (last && bar.time < last.time) return; // chart can only update the newest bar or append
  if (last && last.time === bar.time) lastBars[lastBars.length - 1] = bar;
  else lastBars.push(bar);
  const display = state.chartType === "heikin" ? heikinAshi(lastBars)[lastBars.length - 1] : bar;
  series.update(toPoint(display));
  renderStudies();
  if (hoverIndex == null) renderLegend();
  markLive();
  updateTitle();
  renderSymbolDetails();
}

// stocks: poll the latest few bars
async function pollChart() {
  if (isCrypto(state.symbol)) return; // crypto arrives over the WebSocket
  const token = loadToken;
  try {
    const bars = await api.candles(state.symbol, state.timeframe, 5, true, state.extended);
    if (token !== loadToken) return;
    bars.slice(-3).forEach(applyBar);
  } catch {
    /* transient network error, next tick retries */
  }
}

// A symbol not quoted yet counts as trading, so its first quote comes fast.
const stocksTrading = (symbols) => symbols.some((s) => quotes[s]?.trading !== false);

// Wraps a poll so ticks never overlap (a late reply could overwrite newer data) and, while
// slow() is true or the window is hidden, it runs only once per SLOW_POLL_MS.
function poller(fn, slow) {
  let busy = false;
  let last = 0;
  return async () => {
    if (busy || ((document.hidden || slow()) && Date.now() - last < SLOW_POLL_MS)) return;
    busy = true;
    last = Date.now();
    try {
      await fn();
    } finally {
      busy = false;
    }
  };
}

function updateTitle() {
  $("symbol").textContent = state.symbol;
  const last = lastBars[lastBars.length - 1];
  const q = quotes[state.symbol];
  const price = last ? last.close : q?.price;
  $("price").textContent = price != null ? fmt(price) : "";
  $("price").className = q && !q.error ? (q.change >= 0 ? "up" : "down") : "";
}

function setStatus(text, live = false) {
  $("status").textContent = text;
  $("status").classList.toggle("live", live);
}

function markLive() {
  $("status").title = isCrypto(state.symbol) ? "Streaming" : "Polling";
  setStatus(`Live ${new Date().toLocaleTimeString()}`, true);
}

// ---------- live feed ----------
function subscribeLive() {
  api.subscribe({ symbols: state.watchlist, symbol: state.symbol, timeframe: state.timeframe });
}

api.onLiveCandle(({ symbol, timeframe, bar }) => {
  if (symbol === state.symbol && timeframe === state.timeframe) applyBar(bar);
});

let renderQueued = false;
api.onLiveQuote((q) => {
  quotes[q.symbol] = q;
  if (renderQueued) return;
  renderQueued = true;
  setTimeout(() => {
    renderQueued = false;
    renderWatchlist();
  }, 250);
});

// ---------- toolbar ----------
function renderToolbar() {
  const box = $("timeframes");
  box.innerHTML = "";
  for (const tf of TIMEFRAMES) {
    const b = document.createElement("button");
    b.textContent = tf;
    b.className = tf === state.timeframe ? "active" : "";
    b.onclick = () => {
      state.timeframe = tf;
      persist();
      renderToolbar();
      loadChart();
    };
    box.appendChild(b);
  }
}

// Ext refetches (it changes which bars exist); the other toggles only redraw.
function renderStudyButtons() {
  $("ext").classList.toggle("active", state.extended);
  document.querySelectorAll("#studies [data-study]").forEach((b) => {
    b.classList.toggle("active", state.studies[b.dataset.study]);
  });
  document.querySelectorAll("#studies [data-ind]").forEach((b) => {
    b.classList.toggle("active", !!state.indicators[b.dataset.ind]?.enabled);
  });
}

$("ext").onclick = () => {
  state.extended = !state.extended;
  persist();
  renderStudyButtons();
  loadChart();
};

document.querySelectorAll("#studies [data-study]").forEach((b) => {
  b.onclick = () => {
    state.studies = { ...state.studies, [b.dataset.study]: !state.studies[b.dataset.study] };
    persist();
    renderStudyButtons();
    renderStudies();
  };
});

document.querySelectorAll("#studies [data-ind]").forEach((b) => {
  const key = b.dataset.ind;
  b.onclick = () => {
    state.indicators[key] = { ...state.indicators[key], enabled: !state.indicators[key].enabled };
    persist();
    renderStudyButtons();
    renderStudies();
  };
  b.oncontextmenu = (e) => {
    e.preventDefault();
    openIndicatorModal(key);
  };
});

$("ind-settings-btn").onclick = () => openIndicatorModal("multi");

function renderTypeButtons() {
  document.querySelectorAll("#types button").forEach((x) => {
    x.classList.toggle("active", x.dataset.type === state.chartType);
  });
}

document.querySelectorAll("#types button").forEach((b) => {
  b.onclick = () => {
    state.chartType = b.dataset.type;
    persist();
    renderTypeButtons();
    const range = chart.timeScale().getVisibleLogicalRange();
    makeSeries();
    series.setData(chartBars().map(toPoint));
    renderPrevClose();
    if (range) chart.timeScale().setVisibleLogicalRange(range);
  };
});

// ---------- indicator settings modal ----------
const SOURCES = [
  ["close", "Close"],
  ["open", "Open"],
  ["high", "High"],
  ["low", "Low"],
  ["hl2", "HL2"],
  ["hlc3", "HLC3"],
  ["ohlc4", "OHLC4"],
];
const MA_TYPES = ["ema", "sma", "wma", "rma", "alma", "linreg"];
const TAB_TITLES = {
  multi: "MultiSmaEmaBb_RRB",
  bb: "Bollinger Bands",
  macd: "MACD",
  stochRsi: "Stochastic RSI",
};

let modalTab = "multi";
let modalSubtab = "inputs";
let draftIndicators = null;

function openIndicatorModal(tab = "multi") {
  modalTab = tab;
  modalSubtab = "inputs";
  draftIndicators = mergeIndicators(state.indicators);
  $("ind-modal").hidden = false;
  renderIndicatorModal();
}

function closeIndicatorModal() {
  $("ind-modal").hidden = true;
  draftIndicators = null;
}

function makeSelect(options, value, onChange) {
  const sel = document.createElement("select");
  for (const opt of options) {
    const [val, label] = Array.isArray(opt) ? opt : [opt, opt];
    const o = document.createElement("option");
    o.value = val;
    o.textContent = label;
    o.selected = val === value;
    sel.appendChild(o);
  }
  sel.onchange = () => onChange(sel.value);
  return sel;
}

function makeNumber(value, step, min, onChange) {
  const inp = document.createElement("input");
  inp.type = "number";
  inp.value = value;
  if (step != null) inp.step = step;
  if (min != null) inp.min = min;
  inp.onchange = () => {
    const n = Number(inp.value);
    if (!Number.isNaN(n)) onChange(n);
  };
  return inp;
}

function addRow(parent, labelText, control) {
  const row = document.createElement("div");
  row.className = "ind-row";
  const lbl = document.createElement("label");
  lbl.textContent = labelText;
  row.append(lbl, control);
  parent.appendChild(row);
}

function addCheck(parent, labelText, checked, onChange) {
  const lbl = document.createElement("label");
  lbl.className = "ind-check";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.checked = !!checked;
  cb.onchange = () => onChange(cb.checked);
  lbl.append(cb, document.createTextNode(labelText));
  parent.appendChild(lbl);
}

function addStyleRow(parent, labelText, visible, color, onVis, onColor) {
  const row = document.createElement("div");
  row.className = "ind-style-row";
  const lbl = document.createElement("label");
  lbl.className = "ind-check";
  if (onVis) {
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !!visible;
    cb.onchange = () => onVis(cb.checked);
    lbl.append(cb);
  }
  lbl.append(document.createTextNode(labelText));
  const col = document.createElement("input");
  col.type = "color";
  col.value = color;
  col.oninput = () => onColor(col.value);
  row.append(lbl, col);
  parent.appendChild(row);
}

function renderIndicatorModal() {
  if (!draftIndicators) return;
  $("ind-title").textContent = TAB_TITLES[modalTab];
  document.querySelectorAll("#ind-picker button").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === modalTab);
  });
  document.querySelectorAll("#ind-subtabs button").forEach((b) => {
    b.classList.toggle("active", b.dataset.subtab === modalSubtab);
  });

  const body = $("ind-body");
  body.innerHTML = "";

  if (modalTab === "multi") {
    const c = draftIndicators.multi;
    if (modalSubtab === "inputs") {
      addRow(body, "Source", makeSelect(SOURCES, c.source, (v) => (c.source = v)));
      addRow(body, "EMAs Group MA Type", makeSelect(MA_TYPES, c.emaType, (v) => (c.emaType = v)));
      c.emaLengths.forEach((len, i) => {
        addRow(body, `EMA${i + 1} length`, makeNumber(len, 1, 1, (v) => (c.emaLengths[i] = Math.max(1, Math.round(v)))));
      });
      addRow(body, "SMAs Group MA Type", makeSelect(MA_TYPES, c.smaType, (v) => (c.smaType = v)));
      c.smaLengths.forEach((len, i) => {
        addRow(body, `SMA${i + 1} length`, makeNumber(len, 1, 1, (v) => (c.smaLengths[i] = Math.max(1, Math.round(v)))));
      });
      addRow(body, "BB length", makeNumber(c.bbLength, 1, 1, (v) => (c.bbLength = Math.max(1, Math.round(v)))));
      addRow(body, "BB standard deviation", makeNumber(c.bbStdDev, 0.1, 0.1, (v) => (c.bbStdDev = Math.max(0.1, v))));
      addCheck(body, "Show All EMAs", c.showEmas, (v) => (c.showEmas = v));
      addCheck(body, "Show All SMAs", c.showSmas, (v) => (c.showSmas = v));
      addCheck(body, "Show All BB", c.showBb, (v) => (c.showBb = v));
      addRow(body, "ALMA Offset (for alma only)", makeNumber(c.almaOffset, 0.05, 0, (v) => (c.almaOffset = v)));
      addRow(body, "ALMA Sigma Smoothing (for alma only)", makeNumber(c.almaSigma, 1, 1, (v) => (c.almaSigma = v)));
      addRow(body, "Linreg Offset (for linreg only)", makeNumber(c.linregOffset, 1, 0, (v) => (c.linregOffset = v)));
    } else {
      const s1 = document.createElement("div");
      s1.className = "ind-section";
      s1.textContent = "EMAs";
      body.appendChild(s1);
      c.emaLengths.forEach((len, i) => {
        addStyleRow(
          body,
          `EMA${i + 1} (${c.emaType.toUpperCase()} ${len})`,
          c.emaVisible[i],
          c.emaColors[i],
          (v) => (c.emaVisible[i] = v),
          (v) => (c.emaColors[i] = v)
        );
      });
      const s2 = document.createElement("div");
      s2.className = "ind-section";
      s2.textContent = "SMAs";
      body.appendChild(s2);
      c.smaLengths.forEach((len, i) => {
        addStyleRow(
          body,
          `SMA${i + 1} (${c.smaType.toUpperCase()} ${len})`,
          c.smaVisible[i],
          c.smaColors[i],
          (v) => (c.smaVisible[i] = v),
          (v) => (c.smaColors[i] = v)
        );
      });
      const s3 = document.createElement("div");
      s3.className = "ind-section";
      s3.textContent = "Bollinger Bands";
      body.appendChild(s3);
      addStyleRow(body, `BB (${c.bbLength}, ${c.bbStdDev})`, c.showBb, c.bbColor, (v) => (c.showBb = v), (v) => (c.bbColor = v));
    }
  } else if (modalTab === "bb") {
    const c = draftIndicators.bb;
    if (modalSubtab === "inputs") {
      addRow(body, "Source", makeSelect(SOURCES, c.source, (v) => (c.source = v)));
      addRow(body, "Length", makeNumber(c.length, 1, 1, (v) => (c.length = Math.max(1, Math.round(v)))));
      addRow(body, "StdDev", makeNumber(c.stdDev, 0.1, 0.1, (v) => (c.stdDev = Math.max(0.1, v))));
    } else {
      addStyleRow(body, "Bands color", true, c.color, null, (v) => (c.color = v));
    }
  } else if (modalTab === "macd") {
    const c = draftIndicators.macd;
    if (modalSubtab === "inputs") {
      addRow(body, "Source", makeSelect(SOURCES, c.source, (v) => (c.source = v)));
      addRow(body, "Fast length", makeNumber(c.fast, 1, 1, (v) => (c.fast = Math.max(1, Math.round(v)))));
      addRow(body, "Slow length", makeNumber(c.slow, 1, 1, (v) => (c.slow = Math.max(1, Math.round(v)))));
      addRow(body, "Signal smoothing", makeNumber(c.signal, 1, 1, (v) => (c.signal = Math.max(1, Math.round(v)))));
    } else {
      addStyleRow(body, "MACD line", true, c.macdColor, null, (v) => (c.macdColor = v));
      addStyleRow(body, "Signal line", true, c.signalColor, null, (v) => (c.signalColor = v));
    }
  } else if (modalTab === "stochRsi") {
    const c = draftIndicators.stochRsi;
    if (modalSubtab === "inputs") {
      addRow(body, "Source", makeSelect(SOURCES, c.source, (v) => (c.source = v)));
      addRow(body, "RSI length", makeNumber(c.rsiLen, 1, 1, (v) => (c.rsiLen = Math.max(1, Math.round(v)))));
      addRow(body, "Stochastic length", makeNumber(c.stochLen, 1, 1, (v) => (c.stochLen = Math.max(1, Math.round(v)))));
      addRow(body, "K smoothing", makeNumber(c.kSmooth, 1, 1, (v) => (c.kSmooth = Math.max(1, Math.round(v)))));
      addRow(body, "D smoothing", makeNumber(c.dSmooth, 1, 1, (v) => (c.dSmooth = Math.max(1, Math.round(v)))));
    } else {
      addStyleRow(body, "%K line", true, c.kColor, null, (v) => (c.kColor = v));
      addStyleRow(body, "%D line", true, c.dColor, null, (v) => (c.dColor = v));
    }
  }
}

document.querySelectorAll("#ind-picker button").forEach((b) => {
  b.onclick = () => {
    modalTab = b.dataset.tab;
    renderIndicatorModal();
  };
});
document.querySelectorAll("#ind-subtabs button").forEach((b) => {
  b.onclick = () => {
    modalSubtab = b.dataset.subtab;
    renderIndicatorModal();
  };
});
$("ind-close").onclick = closeIndicatorModal;
$("ind-cancel").onclick = closeIndicatorModal;
$("ind-modal").onclick = (e) => {
  if (e.target === $("ind-modal")) closeIndicatorModal();
};
$("ind-defaults").onclick = () => {
  if (!draftIndicators) return;
  const def = defaultIndicators()[modalTab];
  draftIndicators[modalTab] = { ...def, enabled: draftIndicators[modalTab].enabled };
  renderIndicatorModal();
};
$("ind-ok").onclick = () => {
  if (!draftIndicators) return;
  // Auto-enable the edited indicator when pressing Ok so changes are immediately visible
  draftIndicators[modalTab].enabled = true;
  state.indicators = mergeIndicators(draftIndicators);
  closeIndicatorModal();
  persist();
  renderStudyButtons();
  renderStudies();
};

// ---------- watchlist ----------
// Company / coin logos from financialmodelingprep.com (no key); a letter badge when there is none.
const logoMissing = new Set();
function logo(sym) {
  const base = isCrypto(sym) ? sym.replace(/(USDT|USDC|BUSD)$/, "USD") : sym;
  const fallback = () => {
    const s = document.createElement("span");
    s.className = "logo";
    s.textContent = sym.replace(/^\^/, "")[0] || "?";
    return s;
  };
  if (logoMissing.has(sym) || !/^[A-Z0-9.-]+$/.test(base)) return fallback();
  const img = document.createElement("img");
  img.className = "logo";
  img.src = `https://financialmodelingprep.com/image-stock/${encodeURIComponent(base)}.png`;
  img.onerror = () => {
    logoMissing.add(sym);
    img.replaceWith(fallback());
  };
  return img;
}

let dragSym = null;

function reorderWatchlist(fromSym, toSym, placeAfter) {
  if (!fromSym || !toSym || fromSym === toSym) return;
  const list = state.watchlist.filter((s) => s !== fromSym);
  const idx = list.indexOf(toSym);
  if (idx === -1) return;
  list.splice(placeAfter ? idx + 1 : idx, 0, fromSym);
  state.watchlist = list;
  persist();
  renderWatchlist();
}

function renderWatchlist() {
  const ul = $("watchlist");
  ul.innerHTML = "";
  for (const sym of state.watchlist) {
    const q = quotes[sym];
    const li = document.createElement("li");
    li.className = sym === state.symbol ? "active" : "";
    li.draggable = true;
    li.dataset.symbol = sym;
    const ok = q && !q.error;
    const pct = (v) => (v > 0 ? "+" : "") + (Math.abs(v) < 0.005 ? 0 : v).toFixed(2) + "%"; // no "-0.00%"
    const cls = (v) => (v >= 0 ? "up" : "down");
    const hasExt = ok && q.extChangePct != null;
    li.innerHTML = `
      <span class="sym"><span class="logo"></span><span class="name"></span></span>
      <span class="px">${ok ? fmt(q.price) : q?.error ? "n/a" : "..."}</span>
      <span class="chg ${ok ? cls(q.changePct) : ""}">${ok ? pct(q.changePct) : ""}</span>
      <span class="ext ${hasExt ? cls(q.extChangePct) : ""}" title="${hasExt ? "Ext price " + fmt(q.extPrice) : ""}">${hasExt ? pct(q.extChangePct) : ""}</span>
      <span class="rm" title="Remove">x</span>`;
    li.querySelector(".name").textContent = sym;
    li.querySelector(".logo").replaceWith(logo(sym));
    li.onclick = () => selectSymbol(sym);
    li.querySelector(".rm").onclick = (e) => {
      e.stopPropagation();
      removeSymbol(sym);
    };

    li.ondragstart = (e) => {
      dragSym = sym;
      li.classList.add("dragging");
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", sym);
      }
    };
    li.ondragover = (e) => {
      e.preventDefault();
      if (!dragSym || dragSym === sym) return;
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      const rect = li.getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;
      li.classList.toggle("drag-over-bottom", after);
      li.classList.toggle("drag-over-top", !after);
    };
    li.ondragleave = () => {
      li.classList.remove("drag-over-top", "drag-over-bottom");
    };
    li.ondrop = (e) => {
      e.preventDefault();
      const from = dragSym || e.dataTransfer?.getData("text/plain");
      const rect = li.getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;
      li.classList.remove("drag-over-top", "drag-over-bottom");
      dragSym = null;
      reorderWatchlist(from, sym, after);
    };
    li.ondragend = () => {
      dragSym = null;
      ul.querySelectorAll("li").forEach((el) => el.classList.remove("dragging", "drag-over-top", "drag-over-bottom"));
    };

    ul.appendChild(li);
  }
  updateTitle();
}

function selectSymbol(sym) {
  if (sym === state.symbol) return;
  state.symbol = sym;
  persist();
  renderWatchlist();
  loadChart();
  loadSymbolDetails();
}

function removeSymbol(sym) {
  state.watchlist = state.watchlist.filter((s) => s !== sym);
  if (state.symbol === sym && state.watchlist.length) {
    state.symbol = state.watchlist[0];
    loadChart();
    loadSymbolDetails();
  } else {
    subscribeLive();
  }
  persist();
  renderWatchlist();
}

$("add-form").onsubmit = async (e) => {
  e.preventDefault();
  const input = $("add-input");
  const sym = input.value.trim().toUpperCase();
  $("add-error").textContent = "";
  if (!sym) return;
  if (state.watchlist.includes(sym)) {
    input.value = "";
    return selectSymbol(sym);
  }
  const q = (await api.quotes([sym]))[sym];
  if (!q || q.error) {
    $("add-error").textContent = `Could not find "${sym}"`;
    return;
  }
  quotes[sym] = q;
  state.watchlist.push(sym);
  input.value = "";
  persist();
  selectSymbol(sym);
  renderWatchlist();
  subscribeLive();
};

async function refreshQuotes(symbols) {
  if (!symbols.length) return;
  try {
    quotes = { ...quotes, ...(await api.quotes(symbols)) };
    renderWatchlist();
    renderPrevClose();
    renderSymbolDetails();
  } catch {
    /* retry next tick */
  }
}

function persist() {
  api.saveState(state);
}

// ---------- TradingView watchlist ----------
let tvLists = [];

function tvMsg(text, isErr = false) {
  $("tv-msg").textContent = text;
  $("tv-msg").className = isErr ? "err" : "";
}

function renderTv(connected) {
  $("tv-connect").hidden = connected;
  $("tv-connected").hidden = !connected;
  const sel = $("tv-lists");
  sel.innerHTML = "";
  if (!tvLists.some((l) => l.id === state.tvListId)) {
    sel.innerHTML = `<option value="" disabled selected>Choose a list</option>`;
  }
  for (const l of tvLists) {
    const o = document.createElement("option");
    o.value = l.id;
    o.textContent = `${l.name} (${l.symbols.length})`;
    o.selected = l.id === state.tvListId;
    sel.appendChild(o);
  }
}

function applyList(list) {
  if (!list.symbols.length) {
    tvMsg(`"${list.name}" has no supported symbols`, true);
    return;
  }
  state.tvListId = list.id; // null for a file import: no account list to re-sync on launch
  state.watchlist = list.symbols;
  const symbolChanged = !list.symbols.includes(state.symbol);
  if (symbolChanged) state.symbol = list.symbols[0];
  persist();
  renderWatchlist();
  const skipped = list.skipped ? `, ${list.skipped} unsupported skipped` : "";
  tvMsg(`${list.id ? "Synced" : "Imported"} "${list.name}": ${list.symbols.length} symbols${skipped}`);
  renderTv(!$("tv-connected").hidden);
  if (symbolChanged) {
    loadChart();
    loadSymbolDetails();
  } else subscribeLive();
  refreshQuotes(list.symbols);
}

// apply = false only loads the account's lists into the dropdown (used on launch after a file import)
async function syncTv(apply = true) {
  try {
    tvLists = await api.tvLists();
    if (!tvLists.length) {
      renderTv(true);
      return tvMsg("No watchlists found on your TradingView account", true);
    }
    if (!apply) return renderTv(true);
    const list = tvLists.find((l) => l.id === state.tvListId) || tvLists.find((l) => l.active) || tvLists[0];
    state.tvListId = list.id;
    renderTv(true);
    applyList(list);
  } catch (e) {
    renderTv(false);
    tvMsg(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""), true);
  }
}

$("tv-connect").onclick = async () => {
  tvMsg("Waiting for sign-in...");
  if (await api.tvLogin()) syncTv();
  else tvMsg("Sign-in cancelled", true);
};
$("tv-sync").onclick = () => syncTv();
$("tv-file").onclick = async () => {
  try {
    const list = await api.tvImportFile();
    if (list) applyList(list);
  } catch (e) {
    tvMsg("Could not read the file", true);
  }
};
$("tv-logout").onclick = async () => {
  await api.tvLogout();
  state.tvListId = null;
  persist();
  renderTv(false);
  tvMsg("Signed out of TradingView");
};
$("tv-lists").onchange = (e) => {
  const list = tvLists.find((l) => l.id === e.target.value);
  if (list) applyList(list);
};

// ---------- symbol details card (TradingView style) ----------
function fmtCompact(n) {
  if (n == null || Number.isNaN(n)) return "-";
  const abs = Math.abs(n);
  if (abs >= 1e9) return (n / 1e9).toFixed(2) + " B";
  if (abs >= 1e6) return (n / 1e6).toFixed(2) + " M";
  if (abs >= 1e3) return (n / 1e3).toFixed(2) + " K";
  return n.toFixed(2);
}

function fmtTzTime(unixSec) {
  if (!unixSec) return "";
  const d = new Date(unixSec * 1000);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const offMin = -d.getTimezoneOffset();
  const sign = offMin >= 0 ? "+" : "-";
  const offH = Math.floor(Math.abs(offMin) / 60);
  return `Last update at ${hh}:${mm} GMT${sign}${offH}`;
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function rangeBarHtml(label, low, high, price, openRef, dir) {
  if (low == null || high == null || high <= low || price == null) return "";
  const pct = (v) => Math.max(0, Math.min(100, ((v - low) / (high - low)) * 100));
  const curPct = pct(price);
  const refPct = openRef != null ? pct(openRef) : curPct;
  const left = Math.min(curPct, refPct);
  const width = Math.max(1.5, Math.abs(curPct - refPct));
  return `
    <div class="sd-range">
      <div class="sd-range-head">
        <span>${fmt(low, price)}</span>
        <span class="sd-range-label">${label}</span>
        <span>${fmt(high, price)}</span>
      </div>
      <div class="sd-range-track">
        <div class="sd-range-fill ${dir}" style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%"></div>
        <div class="sd-range-ptr" style="left:${curPct.toFixed(1)}%"></div>
      </div>
    </div>`;
}

function renderSymbolDetails() {
  const panel = $("sym-details");
  panel.classList.toggle("collapsed", !!state.detailsCollapsed);
  $("sd-toggle").innerHTML = state.detailsCollapsed ? "&#9656;" : "&#9662;";

  const sym = state.symbol;
  $("sd-sym").textContent = sym || "";
  const logoSlot = $("sd-logo");
  logoSlot.innerHTML = "";
  if (sym) logoSlot.appendChild(logo(sym));

  const body = $("sd-body");
  if (!sym) {
    body.innerHTML = "";
    return;
  }

  const d = symbolInfo && symbolInfo.symbol === sym ? symbolInfo : null;
  const q = quotes[sym];
  const last = lastBars[lastBars.length - 1];
  const price = last?.close ?? (q && !q.error ? q.price : d?.price);
  const change = q && !q.error ? q.change : d?.change;
  const changePct = q && !q.error ? q.changePct : d?.changePct;
  const dir = (change ?? 0) >= 0 ? "up" : "down";
  const sign = (change ?? 0) >= 0 ? "+" : "";

  const nameLine = d ? `${esc(d.name)}${d.exchange ? " &bull; " + esc(d.exchange) : ""}` : "Loading details...";
  const typeLine = d?.instrumentType ? `<div class="sd-type">${esc(d.instrumentType)}</div>` : "";
  const cur = d?.currency ? `<span class="sd-cur">${esc(d.currency)}</span>` : "";
  const chgText =
    change != null && changePct != null
      ? `<span class="sd-chg ${dir}">${sign}${fmt(change, price)} ${sign}${changePct.toFixed(2)}%</span>`
      : "";

  const statusText = d?.marketStatus || (isCrypto(sym) ? "24/7 Live" : "");
  const dotCls =
    statusText === "Market open" || statusText === "24/7 Live"
      ? "open"
      : statusText === "Pre-market" || statusText === "After hours"
        ? "ext"
        : "";
  const statusHtml = statusText ? `<div class="sd-status"><span class="sd-dot ${dotCls}"></span>${esc(statusText)}</div>` : "";
  const updHtml = d?.lastUpdate ? `<div class="sd-updated">${fmtTzTime(d.lastUpdate)}</div>` : "";

  let volHtml = "";
  if (d && (d.volume != null || d.avgVolume30d != null)) {
    const v = d.volume || 0;
    const avg = d.avgVolume30d || 0;
    const total = v + avg || 1;
    const curW = Math.max(4, Math.min(96, (v / total) * 100));
    volHtml = `
      <div class="sd-vol-head"><span>Volume</span><span>Avg. volume (30D)</span></div>
      <div class="sd-vol-vals"><span>${fmtCompact(d.volume)}</span><span>${fmtCompact(d.avgVolume30d)}</span></div>
      <div class="sd-vol-bar">
        <div class="sd-vol-cur" style="width:${curW.toFixed(1)}%"></div>
        <div class="sd-vol-avg" style="width:${(100 - curW).toFixed(1)}%"></div>
      </div>`;
  }

  const dayLow = d?.dayLow != null && price != null ? Math.min(d.dayLow, price) : d?.dayLow;
  const dayHigh = d?.dayHigh != null && price != null ? Math.max(d.dayHigh, price) : d?.dayHigh;
  const wLow = d?.week52Low != null && price != null ? Math.min(d.week52Low, price) : d?.week52Low;
  const wHigh = d?.week52High != null && price != null ? Math.max(d.week52High, price) : d?.week52High;

  body.innerHTML =
    `<div class="sd-name" title="${esc(d?.name || sym)}">${nameLine}</div>` +
    typeLine +
    `<div class="sd-price-row"><span class="sd-price">${price != null ? fmt(price) : "-"}</span>${cur}${chgText}</div>` +
    statusHtml +
    updHtml +
    volHtml +
    rangeBarHtml("Day's range", dayLow, dayHigh, price, d?.dayOpen, dir) +
    rangeBarHtml("52wk range", wLow, wHigh, price, price, dir);
}

async function loadSymbolDetails() {
  const sym = state.symbol;
  if (!sym) return;
  const token = ++detailsToken;
  renderSymbolDetails();
  try {
    const info = await api.details(sym);
    if (token !== detailsToken) return;
    symbolInfo = info;
    renderSymbolDetails();
  } catch {
    if (token !== detailsToken) return;
    symbolInfo = null;
    renderSymbolDetails();
  }
}

$("sd-toggle").onclick = () => {
  state.detailsCollapsed = !state.detailsCollapsed;
  persist();
  renderSymbolDetails();
};

// ---------- boot ----------
(async () => {
  const loaded = await api.loadState();
  state = {
    ...state,
    ...loaded,
    studies: { ...state.studies, ...(loaded.studies || {}) },
    indicators: mergeIndicators(loaded.indicators),
  };
  renderToolbar();
  renderStudyButtons();
  renderTypeButtons();
  renderWatchlist();
  loadChart();
  loadSymbolDetails();
  refreshQuotes(state.watchlist);

  const stocks = () => state.watchlist.filter((s) => !isCrypto(s));
  setInterval(poller(pollChart, () => !stocksTrading([state.symbol])), STOCK_POLL_MS);
  setInterval(poller(() => refreshQuotes(stocks()), () => !stocksTrading(stocks())), STOCK_QUOTE_POLL_MS);

  const { connected } = await api.tvStatus();
  renderTv(connected);
  if (connected) syncTv(state.tvListId != null); // a file-imported list is kept, not replaced
})();
