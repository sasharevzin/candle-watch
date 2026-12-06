const { createChart, CandlestickSeries, LineSeries, HistogramSeries, CrosshairMode, LineStyle } = LightweightCharts;

const TIMEFRAMES = ["1m", "5m", "15m", "1h", "1d", "1w", "1M"];
const isIntraday = (tf) => !["1d", "1w", "1M"].includes(tf);
const STOCK_POLL_MS = 2000; // stocks have no free stream, so poll fast
const STOCK_QUOTE_POLL_MS = 5000;
const SLOW_POLL_MS = 60000; // market closed or window hidden: prices barely move, so poll gently
const ZOOM_SENSITIVITY = 0.004; // higher = faster wheel zoom
const MIN_BARS = 5;
const DEFAULT_VISIBLE_BARS = 90;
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
  watchlists: [],
  activeWatchlistId: "default",
  alerts: [],
  showAlertLines: false,
  symbol: "",
  timeframe: "5m",
  tvListId: null,
  extended: true, // pre-market and after-hours bars for stocks
  chartType: "candles",
  visibleBars: DEFAULT_VISIBLE_BARS,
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
let alertLines = [];

function makeSeries() {
  if (series) chart.removeSeries(series);
  prevCloseLine = null;
  alertLines = [];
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
  renderAlertLines();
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
let saveZoomTimer = null;
function rememberZoom(from, to) {
  const span = Math.round(to - from);
  if (span < 15 || span > 300) return;
  state.visibleBars = span;
  clearTimeout(saveZoomTimer);
  saveZoomTimer = setTimeout(persist, 400);
}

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
  rememberZoom(from, to);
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

// Keep the user's comfortable bar resolution anchored at the latest candles across symbols & timeframes.
function applyLatestView() {
  const ts = chart.timeScale();
  const n = lastBars.length;
  if (!n) return;
  const span = Math.max(15, Math.min(300, state.visibleBars || DEFAULT_VISIBLE_BARS));
  const to = n - 1 + RIGHT_OFFSET;
  const from = Math.max(-0.5, to - span);
  chart.priceScale("right").applyOptions({ autoScale: true });
  ts.setVisibleLogicalRange({ from, to });
}

// Explicit Today button: only the latest day's bars (from local midnight of the last bar). Daily/weekly/monthly use latest view.
function showToday() {
  const ts = chart.timeScale();
  const n = lastBars.length;
  if (!n || !isIntraday(state.timeframe)) return applyLatestView();
  const midnight = new Date(lastBars[n - 1].time * 1000).setHours(0, 0, 0, 0) / 1000;
  const first = lastBars.findIndex((b) => b.time >= midnight);
  ts.setVisibleLogicalRange({ from: Math.min(first, n - MIN_BARS) - 0.5, to: n - 1 + RIGHT_OFFSET });
}

let viewRaf = null;
function scheduleLatestView() {
  applyLatestView();
  cancelAnimationFrame(viewRaf);
  viewRaf = requestAnimationFrame(() => {
    viewRaf = null;
    applyLatestView();
  });
}

function cancelPendingView() {
  if (viewRaf != null) {
    cancelAnimationFrame(viewRaf);
    viewRaf = null;
  }
}

$("zoom-in").onclick = () => { cancelPendingView(); zoomBy(1.6); };
$("zoom-out").onclick = () => { cancelPendingView(); zoomBy(1 / 1.6); };
$("zoom-fit").onclick = () => { cancelPendingView(); chart.timeScale().fitContent(); };
$("zoom-today").onclick = () => { cancelPendingView(); showToday(); };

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
  if (!$("ind-modal").hidden || !$("alerts-modal").hidden || !$("mobile-modal").hidden) {
    if (e.key === "Escape") {
      closeIndicatorModal();
      $("alerts-modal").hidden = true;
      $("mobile-modal").hidden = true;
    }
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
    scheduleLatestView();
    markLive();
    updateTitle();
    checkIndicatorAlerts();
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
  checkAlerts(state.symbol, bar.close);
  checkIndicatorAlerts();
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

function allWatchlistSymbols() {
  const seen = new Set();
  for (const w of state.watchlists || []) {
    for (const s of w.symbols || []) seen.add(s);
  }
  for (const s of state.watchlist || []) seen.add(s);
  return [...seen];
}

// ---------- live feed ----------
function subscribeLive() {
  api.subscribe({ symbols: allWatchlistSymbols(), symbol: state.symbol, timeframe: state.timeframe });
}

api.onLiveCandle(({ symbol, timeframe, bar }) => {
  if (symbol === state.symbol && timeframe === state.timeframe) applyBar(bar);
});

let renderQueued = false;
api.onLiveQuote((q) => {
  quotes[q.symbol] = q;
  if (!q.error) checkAlerts(q.symbol, q.price);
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

let dragKind = null; // "symbol" | "section"
let dragSym = null;
let dragFromSecId = null;
let dragSecId = null;

function clearDragClasses() {
  $("watchlist")
    .querySelectorAll(".dragging, .drag-over-top, .drag-over-bottom, .drag-over-sec")
    .forEach((el) => el.classList.remove("dragging", "drag-over-top", "drag-over-bottom", "drag-over-sec"));
}

function reorderWatchlist(fromSym, toSym, placeAfter, fromSecId = state.activeWatchlistId, toSecId = state.activeWatchlistId) {
  state.watchlists = moveSymbolBetweenLists(state.watchlists, fromSym, fromSecId, toSecId, toSym, placeAfter);
  const active = state.watchlists.find((w) => w.id === state.activeWatchlistId);
  if (active) state.watchlist = [...active.symbols];
  persist();
  renderWatchlist();
}

const CHEV_SVG = `<svg class="wl-chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 6 8 10 12 6"/></svg>`;

function renderWatchlist() {
  const container = $("watchlist");
  container.innerHTML = "";
  const lists = state.watchlists.length
    ? state.watchlists
    : [{ id: "default", name: "Main", symbols: state.watchlist, collapsed: false }];

  for (const sec of lists) {
    const secWrap = document.createElement("div");
    secWrap.className = "wl-section";

    const head = document.createElement("div");
    head.className = `wl-sec-head${sec.collapsed ? " collapsed" : ""}${sec.id === state.activeWatchlistId ? " active-sec" : ""}`;
    head.draggable = true;
    head.dataset.secId = sec.id;
    head.innerHTML = `${CHEV_SVG}<span class="wl-sec-title"></span>`;
    head.querySelector(".wl-sec-title").textContent = sec.name;

    head.onclick = () => {
      sec.collapsed = !sec.collapsed;
      state.activeWatchlistId = sec.id;
      state.watchlist = [...sec.symbols];
      persist();
      renderWatchlistBar();
      renderWatchlist();
    };

    head.ondragstart = (e) => {
      dragKind = "section";
      dragSecId = sec.id;
      head.classList.add("dragging");
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", "sec:" + sec.id);
      }
    };
    head.ondragover = (e) => {
      e.preventDefault();
      if (dragKind === "section" && dragSecId && dragSecId !== sec.id) {
        const rect = head.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        head.classList.toggle("drag-over-bottom", after);
        head.classList.toggle("drag-over-top", !after);
      } else if (dragKind === "symbol" && dragSym) {
        head.classList.add("drag-over-sec");
      }
    };
    head.ondragleave = () => {
      head.classList.remove("drag-over-top", "drag-over-bottom", "drag-over-sec");
    };
    head.ondrop = (e) => {
      e.preventDefault();
      head.classList.remove("drag-over-top", "drag-over-bottom", "drag-over-sec");
      if (dragKind === "section" && dragSecId && dragSecId !== sec.id) {
        const rect = head.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        state.watchlists = reorderSections(state.watchlists, dragSecId, sec.id, after);
        dragKind = dragSecId = null;
        persist();
        renderWatchlistBar();
        renderWatchlist();
      } else if (dragKind === "symbol" && dragSym) {
        const fromSym = dragSym;
        const fromSec = dragFromSecId;
        dragKind = dragSym = dragFromSecId = null;
        reorderWatchlist(fromSym, null, true, fromSec, sec.id);
      }
    };
    head.ondragend = () => {
      dragKind = dragSym = dragFromSecId = dragSecId = null;
      clearDragClasses();
    };

    secWrap.appendChild(head);

    if (!sec.collapsed) {
      if (!sec.symbols.length) {
        const empty = document.createElement("div");
        empty.className = "wl-sec-empty";
        empty.textContent = "Drop symbols here";
        empty.ondragover = (e) => {
          if (dragKind === "symbol") e.preventDefault();
        };
        empty.ondrop = (e) => {
          e.preventDefault();
          if (dragKind === "symbol" && dragSym) {
            const fromSym = dragSym;
            const fromSec = dragFromSecId;
            dragKind = dragSym = dragFromSecId = null;
            reorderWatchlist(fromSym, null, true, fromSec, sec.id);
          }
        };
        secWrap.appendChild(empty);
      } else {
        const ul = document.createElement("ul");
        for (const sym of sec.symbols) {
          const q = quotes[sym];
          const li = document.createElement("li");
          li.className = sym === state.symbol ? "active" : "";
          li.draggable = true;
          li.dataset.symbol = sym;
          li.dataset.secId = sec.id;
          const ok = q && !q.error;
          const pct = (v) => (v > 0 ? "+" : "") + (Math.abs(v) < 0.005 ? 0 : v).toFixed(2) + "%";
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
            removeSymbol(sym, sec.id);
          };

          li.ondragstart = (e) => {
            e.stopPropagation();
            dragKind = "symbol";
            dragSym = sym;
            dragFromSecId = sec.id;
            li.classList.add("dragging");
            if (e.dataTransfer) {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", sym);
            }
          };
          li.ondragover = (e) => {
            if (dragKind !== "symbol") return;
            e.preventDefault();
            if (!dragSym || (dragSym === sym && dragFromSecId === sec.id)) return;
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
            if (dragKind !== "symbol") return;
            e.preventDefault();
            const fromSym = dragSym || e.dataTransfer?.getData("text/plain");
            const fromSec = dragFromSecId || sec.id;
            const rect = li.getBoundingClientRect();
            const after = e.clientY > rect.top + rect.height / 2;
            li.classList.remove("drag-over-top", "drag-over-bottom");
            dragKind = dragSym = dragFromSecId = null;
            reorderWatchlist(fromSym, sym, after, fromSec, sec.id);
          };
          li.ondragend = () => {
            dragKind = dragSym = dragFromSecId = dragSecId = null;
            clearDragClasses();
          };

          ul.appendChild(li);
        }
        secWrap.appendChild(ul);
      }
    }
    container.appendChild(secWrap);
  }
  updateTitle();
}

function selectSymbol(sym) {
  if (sym === state.symbol) {
    setMobileView("chart");
    return;
  }
  state.symbol = sym;
  persist();
  renderWatchlist();
  loadChart();
  loadSymbolDetails();
  setMobileView("chart");
}

function removeSymbol(sym, secId = state.activeWatchlistId) {
  const sec = state.watchlists.find((w) => w.id === secId);
  if (sec) sec.symbols = sec.symbols.filter((s) => s !== sym);
  const active = state.watchlists.find((w) => w.id === state.activeWatchlistId);
  state.watchlist = active ? [...active.symbols] : state.watchlist.filter((s) => s !== sym);
  const all = allWatchlistSymbols();
  if (state.symbol === sym && all.length) {
    state.symbol = all[0];
    loadChart();
    loadSymbolDetails();
  } else {
    subscribeLive();
  }
  persist();
  renderWatchlistBar();
  renderWatchlist();
}

const SYMBOL_ALIASES = {
  VIX: "^VIX",
  SPX: "^GSPC",
  SP500: "^GSPC",
  GSPC: "^GSPC",
  NDX: "^NDX",
  NDQ: "^NDX",
  DJI: "^DJI",
  DJA: "^DJI",
  IXIC: "^IXIC",
  COMP: "^IXIC",
  RUT: "^RUT",
  TNX: "^TNX",
  US10Y: "^TNX",
  IRX: "^IRX",
  US02Y: "^IRX",
  DXY: "DX-Y.NYB",
  XAUUSD: "GC=F",
  XAGUSD: "SI=F",
  NI225: "^N225",
  N225: "^N225",
  DAX: "^GDAXI",
  GDAXI: "^GDAXI",
  UKX: "^FTSE",
  FTSE: "^FTSE",
  HSI: "^HSI",
};

let suggestItems = [];
let suggestIndex = -1;
let suggestTimer = null;
let suggestToken = 0;

function hideSuggestions() {
  suggestItems = [];
  suggestIndex = -1;
  $("add-suggest").hidden = true;
  $("add-suggest").innerHTML = "";
}

function renderSuggestions() {
  const ul = $("add-suggest");
  if (!suggestItems.length) return hideSuggestions();
  ul.innerHTML = "";
  suggestItems.forEach((item, i) => {
    const li = document.createElement("li");
    if (i === suggestIndex) li.className = "sel";
    const meta = [item.exchange, item.type].filter(Boolean).join(" • ");
    li.innerHTML = `
      <div class="sug-left">
        <span class="sug-sym">${esc(item.symbol)}</span>
        <span class="sug-name">${esc(item.name)}</span>
      </div>
      <span class="sug-meta">${esc(meta)}</span>`;
    li.onmousedown = (e) => {
      e.preventDefault();
      addSymbolByTicker(item.symbol);
    };
    ul.appendChild(li);
  });
  ul.hidden = false;
}

async function addSymbolByTicker(rawInput) {
  const input = $("add-input");
  const raw = String(rawInput || "").trim();
  const up = raw.toUpperCase();
  $("add-error").textContent = "";
  hideSuggestions();
  if (!raw) return;

  let sym = SYMBOL_ALIASES[up] || up;
  if (state.watchlist.includes(sym)) {
    input.value = "";
    return selectSymbol(sym);
  }
  let q = (await api.quotes([sym]))[sym];
  if ((!q || q.error) && !sym.startsWith("^") && /^[A-Z0-9.-]+$/.test(sym)) {
    const caret = "^" + sym;
    if (state.watchlist.includes(caret)) {
      input.value = "";
      return selectSymbol(caret);
    }
    const q2 = (await api.quotes([caret]))[caret];
    if (q2 && !q2.error) {
      sym = caret;
      q = q2;
    }
  }
  // If user typed a company name (e.g. "Apple", "Nvidia"), resolve via search
  if (!q || q.error) {
    const matches = await api.search(raw).catch(() => []);
    if (matches.length) {
      const top = matches[0].symbol;
      if (state.watchlist.includes(top)) {
        input.value = "";
        return selectSymbol(top);
      }
      const q3 = (await api.quotes([top]))[top];
      if (q3 && !q3.error) {
        sym = top;
        q = q3;
      }
    }
  }
  if (!q || q.error) {
    $("add-error").textContent = `Could not find "${raw}"`;
    return;
  }
  quotes[sym] = q;
  state.watchlist.push(sym);
  input.value = "";
  persist();
  renderWatchlistBar();
  selectSymbol(sym);
  renderWatchlist();
  subscribeLive();
}

$("add-input").addEventListener("input", () => {
  const q = $("add-input").value.trim();
  $("add-error").textContent = "";
  clearTimeout(suggestTimer);
  if (!q) return hideSuggestions();
  suggestTimer = setTimeout(async () => {
    const tok = ++suggestToken;
    try {
      const items = await api.search(q);
      if (tok !== suggestToken) return;
      suggestItems = items || [];
      suggestIndex = suggestItems.length ? 0 : -1;
      renderSuggestions();
    } catch {
      if (tok === suggestToken) hideSuggestions();
    }
  }, 180);
});

$("add-input").addEventListener("keydown", (e) => {
  if ($("add-suggest").hidden || !suggestItems.length) return;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    suggestIndex = (suggestIndex + 1) % suggestItems.length;
    renderSuggestions();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    suggestIndex = (suggestIndex - 1 + suggestItems.length) % suggestItems.length;
    renderSuggestions();
  } else if (e.key === "Escape") {
    e.preventDefault();
    hideSuggestions();
  }
});

$("add-input").addEventListener("blur", () => {
  setTimeout(hideSuggestions, 120);
});

$("add-form").onsubmit = async (e) => {
  e.preventDefault();
  if (!$("add-suggest").hidden && suggestIndex >= 0 && suggestItems[suggestIndex]) {
    return addSymbolByTicker(suggestItems[suggestIndex].symbol);
  }
  return addSymbolByTicker($("add-input").value);
};

async function refreshQuotes(symbols) {
  if (!symbols.length) return;
  try {
    const incoming = await api.quotes(symbols);
    quotes = { ...quotes, ...incoming };
    for (const [sym, q] of Object.entries(incoming)) {
      if (q && !q.error) checkAlerts(sym, q.price);
    }
    renderWatchlist();
    renderPrevClose();
    renderSymbolDetails();
  } catch {
    /* retry next tick */
  }
}

function persist() {
  const active = state.watchlists.find((w) => w.id === state.activeWatchlistId);
  if (active) active.symbols = [...state.watchlist];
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

function performanceHtml(perf) {
  if (!perf) return "";
  const keys = ["1W", "1M", "3M", "6M", "YTD", "1Y"];
  const tiles = keys
    .map((k) => {
      const v = perf[k];
      if (v == null || Number.isNaN(v)) return "";
      const cls = v >= 0 ? "up" : "down";
      const sign = v > 0 ? "+" : "";
      return `<div class="sd-perf-tile ${cls}"><div class="sd-perf-val">${sign}${v.toFixed(2)}%</div><div class="sd-perf-lbl">${k}</div></div>`;
    })
    .filter(Boolean);
  if (!tiles.length) return "";
  return `<div class="sd-subhead">Performance</div><div class="sd-perf-grid">${tiles.join("")}</div>`;
}

function incomeStatementHtml(rows, currency = "USD") {
  if (!Array.isArray(rows) || !rows.length) return "";
  const latest = rows[rows.length - 1];
  const W = 290;
  const H = 128;
  const padL = 6;
  const padR = 44;
  const padT = 10;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxVal = Math.max(...rows.map((r) => Math.max(r.revenue || 0, Math.abs(r.netIncome || 0))), 1);
  const niceMax = maxVal * 1.1;
  const margins = rows.map((r) => r.marginPct || 0);
  const minM = Math.min(...margins, 0);
  const maxM = Math.max(...margins, 10);
  const mSpan = maxM - minM || 1;

  const yVal = (v) => padT + plotH - (Math.max(0, v) / niceMax) * plotH;
  const yMar = (m) => padT + plotH - ((m - minM) / mSpan) * plotH * 0.85 - plotH * 0.05;

  let grid = "";
  for (let i = 0; i <= 4; i++) {
    const val = (niceMax * i) / 4;
    const y = yVal(val);
    grid += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#2a2e39" stroke-width="1"/>`;
    grid += `<text x="${W - padR + 4}" y="${(y + 3).toFixed(1)}" fill="#787b86" font-size="9">${fmtCompact(val)}</text>`;
  }

  const slotW = plotW / rows.length;
  const barW = Math.min(12, slotW * 0.28);
  let bars = "";
  const linePts = [];
  rows.forEach((r, i) => {
    const cx = padL + slotW * (i + 0.5);
    const revY = yVal(r.revenue);
    const niY = yVal(Math.max(0, r.netIncome));
    const baseY = padT + plotH;
    bars += `<rect x="${(cx - barW - 1.5).toFixed(1)}" y="${revY.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, baseY - revY).toFixed(1)}" rx="2" fill="#2962ff"/>`;
    bars += `<rect x="${(cx + 1.5).toFixed(1)}" y="${niY.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, baseY - niY).toFixed(1)}" rx="2" fill="#26c6da"/>`;
    bars += `<text x="${cx.toFixed(1)}" y="${H - 5}" text-anchor="middle" fill="#9598a1" font-size="10">${esc(r.year)}</text>`;
    linePts.push([cx, yMar(r.marginPct)]);
  });

  const poly = linePts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const dots = linePts
    .map(([x, y]) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.6" fill="#131722" stroke="#ff9800" stroke-width="1.6"/>`)
    .join("");

  return `
    <div class="sd-subhead">Income statement (${esc(latest.year)})</div>
    <div class="sd-inc-tip">
      <div class="sd-inc-tip-row"><span><span class="sd-legend-dot" style="background:#2962ff"></span> Revenue</span><b>${fmtCompact(latest.revenue)} ${esc(currency)}</b></div>
      <div class="sd-inc-tip-row"><span><span class="sd-legend-dot" style="background:#26c6da"></span> Net income</span><b>${fmtCompact(latest.netIncome)} ${esc(currency)}</b></div>
      <div class="sd-inc-tip-row"><span><span class="sd-legend-dot" style="background:#ff9800"></span> Net margin</span><b>${latest.marginPct.toFixed(2)}%</b></div>
    </div>
    <div class="sd-svg-box">
      <svg viewBox="0 0 ${W} ${H}">
        ${grid}
        ${bars}
        <polyline fill="none" stroke="#ff9800" stroke-width="1.6" points="${poly}"/>
        ${dots}
      </svg>
    </div>
    <div class="sd-legend-row">
      <span><i class="sd-legend-dot" style="background:#2962ff"></i>Revenue</span>
      <span><i class="sd-legend-dot" style="background:#26c6da"></i>Net income</span>
      <span><i class="sd-legend-dot" style="background:#ff9800"></i>Net margin %</span>
    </div>`;
}

function seasonalsHtml(seasonals) {
  if (!Array.isArray(seasonals) || !seasonals.length) return "";
  const W = 290;
  const H = 124;
  const padL = 6;
  const padR = 6;
  const padT = 10;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  let minP = 0;
  let maxP = 0;
  for (const s of seasonals) {
    for (const pt of s.points) {
      if (pt.pct < minP) minP = pt.pct;
      if (pt.pct > maxP) maxP = pt.pct;
    }
  }
  const span = maxP - minP || 1;
  const xDay = (d) => padL + (Math.min(365, Math.max(0, d)) / 365) * plotW;
  const yPct = (p) => padT + plotH - ((p - minP) / span) * plotH;

  const colors = ["#2962ff", "#26a69a", "#ff9800"];
  const vLines = [
    [0, "Jan"],
    [120, "May"],
    [243, "Sep"],
  ];
  let grid = `<line x1="${padL}" y1="${yPct(0).toFixed(1)}" x2="${W - padR}" y2="${yPct(0).toFixed(1)}" stroke="#5d606b" stroke-width="1"/>`;
  for (const [d, lbl] of vLines) {
    const x = xDay(d);
    grid += `<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${padT + plotH}" stroke="#2a2e39" stroke-dasharray="3,3"/>`;
    grid += `<text x="${(x + 2).toFixed(1)}" y="${H - 4}" fill="#9598a1" font-size="10">${lbl}</text>`;
  }

  let paths = "";
  let legend = "";
  // Draw oldest first so current year (index 0, thick blue) is on top
  for (let idx = seasonals.length - 1; idx >= 0; idx--) {
    const s = seasonals[idx];
    const col = colors[idx] || "#787b86";
    const sw = idx === 0 ? 2.2 : 1.3;
    const pts = s.points.map((p) => `${xDay(p.d).toFixed(1)},${yPct(p.pct).toFixed(1)}`).join(" ");
    paths += `<polyline fill="none" stroke="${col}" stroke-width="${sw}" points="${pts}"/>`;
    if (idx === 0 && s.points.length) {
      const last = s.points[s.points.length - 1];
      paths += `<circle cx="${xDay(last.d).toFixed(1)}" cy="${yPct(last.pct).toFixed(1)}" r="3.5" fill="${col}"/>`;
    }
  }
  seasonals.forEach((s, idx) => {
    const col = colors[idx] || "#787b86";
    legend += `<span><i class="sd-legend-dot" style="background:${col}"></i>${s.year}</span>`;
  });

  return `
    <div class="sd-subhead">Seasonals</div>
    <div class="sd-svg-box">
      <svg viewBox="0 0 ${W} ${H}">
        ${grid}
        ${paths}
      </svg>
    </div>
    <div class="sd-legend-row">${legend}</div>`;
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
    rangeBarHtml("52wk range", wLow, wHigh, price, price, dir) +
    performanceHtml(d?.performance) +
    incomeStatementHtml(d?.incomeStatement, d?.currency) +
    seasonalsHtml(d?.seasonals);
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

// ---------- multiple watchlists (TradingView-style) ----------
let wlFormMode = null; // "add" | "rename"

function renderWatchlistBar() {
  const sel = $("wl-select");
  sel.innerHTML = "";
  for (const w of state.watchlists) {
    const o = document.createElement("option");
    o.value = w.id;
    o.textContent = w.name;
    o.selected = w.id === state.activeWatchlistId;
    sel.appendChild(o);
  }
  $("wl-del").disabled = state.watchlists.length <= 1;
}

function switchWatchlist(id) {
  const target = state.watchlists.find((w) => w.id === id);
  if (!target) return;
  const prevActive = state.watchlists.find((w) => w.id === state.activeWatchlistId);
  if (prevActive) prevActive.symbols = [...state.watchlist];
  state.activeWatchlistId = target.id;
  state.watchlist = [...target.symbols];
  const symChanged = state.watchlist.length > 0 && !state.watchlist.includes(state.symbol);
  if (symChanged) state.symbol = state.watchlist[0];
  persist();
  renderWatchlistBar();
  renderWatchlist();
  if (symChanged) {
    loadChart();
    loadSymbolDetails();
  } else {
    subscribeLive();
  }
  refreshQuotes(state.watchlist);
}

$("wl-select").onchange = (e) => switchWatchlist(e.target.value);

function openWlForm(mode) {
  wlFormMode = mode;
  const active = state.watchlists.find((w) => w.id === state.activeWatchlistId);
  $("wl-name-input").value = mode === "rename" && active ? active.name : "";
  $("wl-name-input").placeholder = mode === "rename" ? "Rename watchlist" : "New watchlist name";
  $("wl-form").hidden = false;
  $("wl-name-input").focus();
}

$("wl-add").onclick = () => openWlForm("add");
$("wl-rename").onclick = () => openWlForm("rename");
$("wl-form-cancel").onclick = () => {
  $("wl-form").hidden = true;
  wlFormMode = null;
};

$("wl-form").onsubmit = (e) => {
  e.preventDefault();
  const name = $("wl-name-input").value.trim();
  if (!name) return;
  if (wlFormMode === "add") {
    const id = "wl-" + Date.now();
    state.watchlists.push({ id, name, symbols: [], collapsed: false });
    $("wl-form").hidden = true;
    wlFormMode = null;
    switchWatchlist(id);
  } else if (wlFormMode === "rename") {
    const active = state.watchlists.find((w) => w.id === state.activeWatchlistId);
    if (active) active.name = name;
    $("wl-form").hidden = true;
    wlFormMode = null;
    persist();
    renderWatchlistBar();
  }
};

$("wl-del").onclick = () => {
  if (state.watchlists.length <= 1) return;
  state.watchlists = state.watchlists.filter((w) => w.id !== state.activeWatchlistId);
  switchWatchlist(state.watchlists[0].id);
};

// ---------- price alerts & notifications ----------
function playAlertChime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.setValueAtTime(1174, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch {
    /* audio blocked before user gesture */
  }
}

function showToast(title, body) {
  const box = $("toast-box");
  const el = document.createElement("div");
  el.className = "toast";
  el.innerHTML = `<b>${esc(title)}</b><div>${esc(body)}</div>`;
  box.appendChild(el);
  setTimeout(() => el.remove(), 6000);
}

function renderAlertsBadge() {
  const activeCount = (state.alerts || []).filter((a) => a.active).length;
  const badge = $("alerts-badge");
  badge.textContent = String(activeCount);
  badge.hidden = activeCount === 0;
}

const EYE_OPEN_SVG = `<svg class="tb-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
const EYE_OFF_SVG = `<svg class="tb-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;

function renderAlertsEyeBtn() {
  const btn = $("alerts-eye-btn");
  if (!btn) return;
  const on = !!state.showAlertLines;
  btn.innerHTML = on ? EYE_OPEN_SVG : EYE_OFF_SVG;
  btn.classList.toggle("on", on);
  btn.title = on ? "Hide alert lines on chart" : "Show alert lines on chart";
}

function renderAlertLines() {
  if (!series) return;
  for (const l of alertLines) {
    try { series.removePriceLine(l); } catch {}
  }
  alertLines = [];
  if (!state.showAlertLines) return;
  for (const a of state.alerts || []) {
    if ((a.kind || "price") !== "price" || !a.active || a.symbol !== state.symbol || a.hiddenOnChart) continue;
    alertLines.push(
      series.createPriceLine({
        price: a.price,
        color: "#ff9800",
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: `Alert ${a.condition === "above" ? "≥" : "≤"}`,
      })
    );
  }
}

function alertTitleText(a) {
  if (a.kind === "macd_cross") {
    const dir = a.direction === "bullish" ? "Bullish ↑" : a.direction === "bearish" ? "Bearish ↓" : "Cross";
    return `${a.symbol} MACD ${dir}`;
  }
  if (a.kind === "ma_cross") {
    const dir = a.direction === "bullish" ? "↑" : a.direction === "bearish" ? "↓" : "×";
    return `${a.symbol} ${(a.maType || "sma").toUpperCase()} ${a.fastLen}/${a.slowLen} ${dir}`;
  }
  const cond = a.condition === "above" ? "≥" : "≤";
  return `${a.symbol} ${cond} ${fmt(a.price)}`;
}

function renderAlertsList() {
  renderAlertsEyeBtn();
  const ul = $("alerts-list");
  ul.innerHTML = "";
  const list = state.alerts || [];
  if (!list.length) {
    ul.innerHTML = `<li class="empty">No alerts yet. Add one above.</li>`;
    return;
  }
  for (const a of list) {
    const li = document.createElement("li");
    li.className = `alert-item ${a.active ? "" : "triggered"}`;
    const status = a.active ? "Active" : `Triggered ${new Date(a.triggeredAt).toLocaleTimeString()}`;
    const isPrice = (a.kind || "price") === "price";
    const visible = !!state.showAlertLines && !a.hiddenOnChart;
    li.innerHTML = `
      <div class="alert-meta">
        <span class="alert-title">${esc(alertTitleText(a))}</span>
        <span class="alert-sub">${esc(a.note ? a.note + " • " : "")}${status}</span>
      </div>
      <div class="alert-btns">
        ${isPrice && a.active ? `<button class="eye ${visible ? "on" : ""}" title="${visible ? "Hide line on chart" : "Show line on chart"}">${visible ? EYE_OPEN_SVG : EYE_OFF_SVG}</button>` : ""}
        ${a.active ? "" : '<button class="rearm" title="Re-enable">&#8635;</button>'}
        <button class="del" title="Delete">&times;</button>
      </div>`;
    const eye = li.querySelector(".eye");
    if (eye) {
      eye.onclick = () => {
        if (!state.showAlertLines) {
          state.showAlertLines = true;
          a.hiddenOnChart = false;
        } else {
          a.hiddenOnChart = !a.hiddenOnChart;
        }
        persist();
        renderAlertsList();
        renderAlertLines();
      };
    }
    const rearm = li.querySelector(".rearm");
    if (rearm) {
      rearm.onclick = () => {
        a.active = true;
        a.triggeredAt = null;
        a.lastTriggeredBarTime = null;
        persist();
        renderAlertsBadge();
        renderAlertsList();
        renderAlertLines();
      };
    }
    li.querySelector(".del").onclick = () => {
      state.alerts = state.alerts.filter((x) => x.id !== a.id);
      persist();
      renderAlertsBadge();
      renderAlertsList();
      renderAlertLines();
    };
    ul.appendChild(li);
  }
}

function fireAlertNotifications(triggered, priceInfo) {
  playAlertChime();
  for (const a of triggered) {
    const title = alertTitleText(a);
    const dirNote = a.triggeredDir ? ` (${a.triggeredDir})` : "";
    const body = `${a.note ? a.note + " — " : ""}${priceInfo}${dirNote}`;
    showToast(title, body);
    api.notify?.({ title: `Candle Watch: ${title}`, body });
  }
}

function checkAlerts(symbol, price) {
  if (!state.alerts?.length) return;
  const { triggered, nextAlerts } = evaluateAlerts(state.alerts, symbol, price);
  if (!triggered.length) return;
  state.alerts = nextAlerts;
  persist();
  renderAlertsBadge();
  renderAlertLines();
  if (!$("alerts-modal").hidden) renderAlertsList();
  fireAlertNotifications(triggered, `Price: ${fmt(price)}`);
}

function checkIndicatorAlerts() {
  if (!state.alerts?.length || !lastBars.length) return;
  const { triggered, nextAlerts } = evaluateIndicatorAlerts(
    state.alerts,
    state.symbol,
    lastBars,
    { macd, maByType },
    state.indicators.macd
  );
  if (!triggered.length) return;
  state.alerts = nextAlerts;
  persist();
  renderAlertsBadge();
  if (!$("alerts-modal").hidden) renderAlertsList();
  const lastClose = lastBars[lastBars.length - 1]?.close;
  fireAlertNotifications(triggered, `${state.timeframe} bar @ ${fmt(lastClose)}`);
}

function syncAlertFormFields() {
  const kind = $("alert-kind").value;
  $("alert-price-fields").hidden = kind !== "price";
  $("alert-price").required = kind === "price";
  $("alert-cross-fields").hidden = kind === "price";
  $("alert-ma-fields").hidden = kind !== "ma_cross";
}

$("alert-kind").onchange = syncAlertFormFields;

$("alerts-btn").onclick = () => {
  $("alert-sym").value = state.symbol || "";
  const cur = lastBars[lastBars.length - 1]?.close ?? quotes[state.symbol]?.price;
  $("alert-price").value = cur != null ? Number(cur.toFixed(4)) : "";
  $("alert-note").value = "";
  syncAlertFormFields();
  $("alerts-modal").hidden = false;
  renderAlertsList();
};
$("alerts-eye-btn").onclick = () => {
  state.showAlertLines = !state.showAlertLines;
  persist();
  renderAlertsList();
  renderAlertLines();
};
$("alerts-close").onclick = () => ($("alerts-modal").hidden = true);
$("alerts-modal").onclick = (e) => {
  if (e.target === $("alerts-modal")) $("alerts-modal").hidden = true;
};
$("alert-form").onsubmit = (e) => {
  e.preventDefault();
  const sym = $("alert-sym").value.trim().toUpperCase();
  const kind = $("alert-kind").value;
  const note = $("alert-note").value.trim();
  if (!sym) return;

  let item = { id: "al-" + Date.now(), kind, symbol: sym, note, active: true, triggeredAt: null };
  if (kind === "price") {
    const price = Number($("alert-price").value);
    if (Number.isNaN(price) || price <= 0) return;
    item.condition = $("alert-cond").value;
    item.price = price;
  } else if (kind === "macd_cross") {
    item.direction = $("alert-dir").value;
  } else if (kind === "ma_cross") {
    item.direction = $("alert-dir").value;
    item.maType = $("alert-ma-type").value;
    item.fastLen = Math.max(1, Math.round(Number($("alert-ma-fast").value) || 20));
    item.slowLen = Math.max(2, Math.round(Number($("alert-ma-slow").value) || 50));
  }

  if (typeof Notification !== "undefined" && Notification.permission === "default") {
    Notification.requestPermission().catch(() => {});
  }
  state.alerts = [item, ...(state.alerts || [])];
  $("alert-note").value = "";
  persist();
  renderAlertsBadge();
  renderAlertsList();
  renderAlertLines();
};

// ---------- mobile web access & responsive nav ----------
function setMobileView(view) {
  document.body.classList.toggle("mobile-watchlist", view === "watchlist");
  document.querySelectorAll("#mobile-nav button").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === view);
  });
}

document.querySelectorAll("#mobile-nav button").forEach((b) => {
  b.onclick = () => setMobileView(b.dataset.view);
});

$("mobile-btn").onclick = async () => {
  $("mobile-modal").hidden = false;
  const box = $("mobile-urls");
  box.innerHTML = "Loading...";
  try {
    const info = await api.serverInfo();
    box.innerHTML = "";
    for (const u of info.urls || []) {
      const row = document.createElement("div");
      row.className = "mobile-url-row";
      row.innerHTML = `<span>${esc(u)}</span><button type="button">Copy</button>`;
      row.querySelector("button").onclick = (e) => {
        navigator.clipboard?.writeText(u);
        e.target.textContent = "Copied!";
        setTimeout(() => (e.target.textContent = "Copy"), 1500);
      };
      box.appendChild(row);
    }
  } catch {
    box.innerHTML = "Web server is not running.";
  }
};
$("mobile-close").onclick = () => ($("mobile-modal").hidden = true);
$("mobile-modal").onclick = (e) => {
  if (e.target === $("mobile-modal")) $("mobile-modal").hidden = true;
};

// ---------- boot ----------
(async () => {
  const loaded = await api.loadState();
  const wlNorm = normalizeWatchlists(loaded);
  state = {
    ...state,
    ...loaded,
    ...wlNorm,
    alerts: Array.isArray(loaded.alerts) ? loaded.alerts : [],
    studies: { ...state.studies, ...(loaded.studies || {}) },
    indicators: mergeIndicators(loaded.indicators),
  };
  if (api.isWeb) {
    $("mobile-btn").hidden = true;
    $("tv-connect").hidden = true;
    $("tv-file").hidden = true;
  }
  renderToolbar();
  renderStudyButtons();
  renderTypeButtons();
  renderWatchlistBar();
  renderWatchlist();
  renderAlertsBadge();
  loadChart();
  loadSymbolDetails();
  refreshQuotes(allWatchlistSymbols());

  const stocks = () => allWatchlistSymbols().filter((s) => !isCrypto(s));
  setInterval(poller(pollChart, () => !stocksTrading([state.symbol])), STOCK_POLL_MS);
  setInterval(poller(() => refreshQuotes(stocks()), () => !stocksTrading(stocks())), STOCK_QUOTE_POLL_MS);

  const { connected } = await api.tvStatus();
  renderTv(connected);
  if (connected) syncTv(state.tvListId != null); // a file-imported list is kept, not replaced
})();
