const { createChart, CandlestickSeries, LineSeries, CrosshairMode } = LightweightCharts;

const TIMEFRAMES = ["1m", "5m", "15m", "1h", "1d"];
const CANDLE_POLL_MS = 5000;
const QUOTE_POLL_MS = 10000;

const $ = (id) => document.getElementById(id);

let state = { watchlist: [], symbol: "", timeframe: "5m" };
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
  timeScale: { borderColor: "#2a2e39", timeVisible: true, secondsVisible: false },
});

let series = null;

function makeSeries() {
  if (series) chart.removeSeries(series);
  series =
    chartType === "candles"
      ? chart.addSeries(CandlestickSeries, {
          upColor: "#26a69a",
          downColor: "#ef5350",
          wickUpColor: "#26a69a",
          wickDownColor: "#ef5350",
          borderVisible: false,
        })
      : chart.addSeries(LineSeries, { color: "#2962ff", lineWidth: 2 });
}

// lightweight-charts renders timestamps as UTC; shift so axis shows local time.
const tzShift = (t) => t - new Date(t * 1000).getTimezoneOffset() * 60;

function toPoint(b) {
  const time = tzShift(b.time);
  return chartType === "candles"
    ? { time, open: b.open, high: b.high, low: b.low, close: b.close }
    : { time, value: b.close };
}

function fmt(n) {
  if (n == null || isNaN(n)) return "-";
  const abs = Math.abs(n);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: digits });
}

async function loadChart() {
  const token = ++loadToken;
  setStatus("Loading...");
  try {
    const bars = await api.candles(state.symbol, state.timeframe);
    if (token !== loadToken) return;
    lastBars = bars;
    makeSeries();
    series.setData(bars.map(toPoint));
    chart.timeScale().fitContent();
    setStatus("Live");
    updateTitle();
  } catch (e) {
    if (token !== loadToken) return;
    setStatus("Error: " + e.message.slice(0, 60));
  }
}

async function pollChart() {
  const token = loadToken;
  try {
    const bars = await api.candles(state.symbol, state.timeframe, 5);
    if (token !== loadToken || !series) return;
    bars.slice(-3).forEach((b) => series.update(toPoint(b)));
    lastBars = lastBars.filter((o) => o.time < bars[0].time).concat(bars);
    updateTitle();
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

function setStatus(text) {
  $("status").textContent = text;
}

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

document.querySelectorAll("#types button").forEach((b) => {
  b.onclick = () => {
    chartType = b.dataset.type;
    document.querySelectorAll("#types button").forEach((x) => x.classList.toggle("active", x === b));
    makeSeries();
    series.setData(lastBars.map(toPoint));
  };
});

// ---------- watchlist ----------
function renderWatchlist() {
  const ul = $("watchlist");
  ul.innerHTML = "";
  for (const sym of state.watchlist) {
    const q = quotes[sym];
    const li = document.createElement("li");
    li.className = sym === state.symbol ? "active" : "";
    const dir = q && !q.error ? (q.change >= 0 ? "up" : "down") : "";
    const sign = q && q.changePct > 0 ? "+" : "";
    li.innerHTML = `
      <span class="sym"></span>
      <span class="px ${dir}">${q && !q.error ? fmt(q.price) : q?.error ? "n/a" : "..."}</span>
      <span class="chg ${dir}">${q && !q.error ? sign + q.changePct.toFixed(2) + "%" : ""}</span>
      <span class="rm" title="Remove">x</span>`;
    li.querySelector(".sym").textContent = sym;
    li.onclick = () => selectSymbol(sym);
    li.querySelector(".rm").onclick = (e) => {
      e.stopPropagation();
      removeSymbol(sym);
    };
    ul.appendChild(li);
  }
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
};

async function refreshQuotes() {
  if (!state.watchlist.length) return;
  try {
    quotes = { ...quotes, ...(await api.quotes(state.watchlist)) };
    renderWatchlist();
    updateTitle();
  } catch {
    /* retry next tick */
  }
}

function persist() {
  api.saveState(state);
}

// ---------- boot ----------
(async () => {
  state = { ...state, ...(await api.loadState()) };
  renderToolbar();
  renderWatchlist();
  loadChart();
  refreshQuotes();
  setInterval(pollChart, CANDLE_POLL_MS);
  setInterval(refreshQuotes, QUOTE_POLL_MS);
})();
