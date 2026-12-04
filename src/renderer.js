const { createChart, CandlestickSeries, LineSeries, HistogramSeries, CrosshairMode, LineStyle } = LightweightCharts;

const TIMEFRAMES = ["1m", "5m", "15m", "1h", "1d"];
const STOCK_POLL_MS = 2000; // stocks have no free stream, so poll fast
const STOCK_QUOTE_POLL_MS = 5000;
const ZOOM_SENSITIVITY = 0.004; // higher = faster wheel zoom
const MIN_BARS = 5;
const RIGHT_OFFSET = 5;
const UP = "#26a69a";
const DOWN = "#ef5350";
const UP_EXT = "rgba(38, 166, 154, 0.4)"; // pre-market / after-hours bars are drawn faded
const DOWN_EXT = "rgba(239, 83, 80, 0.4)";

const $ = (id) => document.getElementById(id);
const isCrypto = (s) => /(USDT|USDC|BUSD)$/.test(s);

let state = {
  watchlist: [],
  symbol: "",
  timeframe: "5m",
  tvListId: null,
  extended: true, // pre-market and after-hours bars for stocks
  studies: { vol: true, vwap: true, ma: true },
};
let chartType = "candles";
let quotes = {};
let lastBars = [];
let loadToken = 0; // guards against stale responses after symbol/timeframe switch

// ---------- chart ----------
const chart = createChart($("chart"), {
  autoSize: true,
  layout: { background: { color: "#131722" }, textColor: "#d1d4dc" },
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
    chartType === "candles"
      ? chart.addSeries(CandlestickSeries, {
          upColor: UP,
          downColor: DOWN,
          wickUpColor: UP,
          wickDownColor: DOWN,
          borderVisible: false,
        })
      : chart.addSeries(LineSeries, { color: "#2962ff", lineWidth: 2 });
}

// ---------- studies: volume, VWAP, moving averages ----------
const quiet = { lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
const volSeries = chart.addSeries(HistogramSeries, { priceFormat: { type: "volume" }, priceScaleId: "vol", ...quiet });
chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
const vwapSeries = chart.addSeries(LineSeries, { color: "#ff9800", ...quiet });
const ma20Series = chart.addSeries(LineSeries, { color: "#f7c948", ...quiet });
const ma50Series = chart.addSeries(LineSeries, { color: "#ab47bc", ...quiet });

const localDay = (t) => new Date(t * 1000).toDateString();

function sma(bars, n) {
  const out = [];
  let sum = 0;
  bars.forEach((b, i) => {
    sum += b.close;
    if (i >= n) sum -= bars[i - n].close;
    if (i >= n - 1) out.push({ time: tzShift(b.time), value: sum / n });
  });
  return out;
}

// Session VWAP, reset at each local day.
function vwap(bars) {
  const out = [];
  let day = null;
  let pv = 0;
  let vol = 0;
  for (const b of bars) {
    if (localDay(b.time) !== day) {
      day = localDay(b.time);
      pv = vol = 0;
      // the chart joins points across gaps; a line segment takes its start point's color
      if (out.length) out[out.length - 1].color = "transparent";
    }
    pv += ((b.high + b.low + b.close) / 3) * b.volume;
    vol += b.volume;
    if (vol > 0) out.push({ time: tzShift(b.time), value: pv / vol });
  }
  return out;
}

// shortcut: recomputes every study on each live tick (~500 bars), fine at this size.
function renderStudies() {
  const { vol, vwap: showVwap, ma } = state.studies;
  const intraday = state.timeframe !== "1d";
  volSeries.setData(
    vol
      ? lastBars.map((b, i) => ({
          time: tzShift(b.time),
          value: b.volume,
          color: b.close >= (lastBars[i - 1]?.close ?? b.open) ? "rgba(38,166,154,0.35)" : "rgba(239,83,80,0.35)",
        }))
      : []
  );
  vwapSeries.setData(showVwap && intraday ? vwap(lastBars) : []);
  ma20Series.setData(ma ? sma(lastBars, 20) : []);
  ma50Series.setData(ma ? sma(lastBars, 50) : []);
  chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.1, bottom: vol ? 0.25 : 0.1 } });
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
  if (chartType !== "candles") return { time, value: b.close, ...(b.ext && { color: "rgba(41, 98, 255, 0.45)" }) };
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

// Default view: only the latest day's bars (from local midnight of the last bar). Daily bars fit all.
function showToday() {
  const ts = chart.timeScale();
  const n = lastBars.length;
  if (!n || state.timeframe === "1d") return ts.fitContent();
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
    series.setData(bars.map(toPoint));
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
  series.update(toPoint(bar));
  if (last && last.time === bar.time) lastBars[lastBars.length - 1] = bar;
  else lastBars.push(bar);
  renderStudies();
  if (hoverIndex == null) renderLegend();
  markLive();
  updateTitle();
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

document.querySelectorAll("#types button").forEach((b) => {
  b.onclick = () => {
    chartType = b.dataset.type;
    document.querySelectorAll("#types button").forEach((x) => x.classList.toggle("active", x === b));
    const range = chart.timeScale().getVisibleLogicalRange();
    makeSeries();
    series.setData(lastBars.map(toPoint));
    renderPrevClose();
    if (range) chart.timeScale().setVisibleLogicalRange(range);
  };
});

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

function renderWatchlist() {
  const ul = $("watchlist");
  ul.innerHTML = "";
  for (const sym of state.watchlist) {
    const q = quotes[sym];
    const li = document.createElement("li");
    li.className = sym === state.symbol ? "active" : "";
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
}

function removeSymbol(sym) {
  state.watchlist = state.watchlist.filter((s) => s !== sym);
  if (state.symbol === sym && state.watchlist.length) {
    state.symbol = state.watchlist[0];
    loadChart();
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
  if (symbolChanged) loadChart();
  else subscribeLive();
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

// ---------- boot ----------
(async () => {
  state = { ...state, ...(await api.loadState()) };
  renderToolbar();
  renderStudyButtons();
  renderWatchlist();
  loadChart();
  refreshQuotes(state.watchlist);

  setInterval(pollChart, STOCK_POLL_MS);
  setInterval(() => refreshQuotes(state.watchlist.filter((s) => !isCrypto(s))), STOCK_QUOTE_POLL_MS);

  const { connected } = await api.tvStatus();
  renderTv(connected);
  if (connected) syncTv(state.tvListId != null); // a file-imported list is kept, not replaced
})();
