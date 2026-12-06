// TradingView watchlist import.
//
// The watchlist lives on TradingView's servers, behind your login:
//   GET https://www.tradingview.com/api/v1/symbols_list/all/   (cookie auth: sessionid)
// To authenticate, we open the real TradingView sign-in page in a window with its own
// persistent session. You type your credentials into TradingView itself (2FA / captcha
// work), we never see them, and we only keep the resulting session cookie.

const electron = () => require("electron");

const PARTITION = "persist:tradingview";
const ORIGIN = "https://www.tradingview.com";
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

const ses = () => {
  const s = electron().session.fromPartition(PARTITION);
  s.setUserAgent(UA);
  return s;
};

async function hasSessionCookie() {
  const cookies = await ses().cookies.get({ url: ORIGIN, name: "sessionid" });
  return cookies.length > 0;
}

async function status() {
  return { connected: await hasSessionCookie() };
}

// Opens the sign-in window; resolves true once logged in, false if the window is closed first.
function login() {
  const { BrowserWindow } = electron();
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 520,
      height: 760,
      title: "Sign in to TradingView",
      webPreferences: { partition: PARTITION, contextIsolation: true, nodeIntegration: false },
    });
    win.setMenuBarVisibility(false);
    win.loadURL(`${ORIGIN}/accounts/signin/`, { userAgent: UA });

    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      if (!win.isDestroyed()) win.close();
      resolve(ok);
    };
    const timer = setInterval(async () => {
      if (await hasSessionCookie()) setTimeout(() => finish(true), 800); // let cookies flush
    }, 1000);
    win.on("closed", async () => finish(await hasSessionCookie()));
  });
}

async function logout() {
  await ses().clearStorageData();
  await ses().clearCache();
}

// ---------- TradingView symbol -> our symbol ----------
const CRYPTO_EXCHANGES = new Set([
  "BINANCE", "BINANCEUS", "COINBASE", "KRAKEN", "BITSTAMP", "BYBIT", "OKX", "GEMINI",
  "BITFINEX", "KUCOIN", "CRYPTO", "MEXC", "GATEIO", "HTX", "BITGET", "UPBIT", "BITTREX",
]);
const FOREX_EXCHANGES = new Set(["FX", "FX_IDC", "OANDA", "FOREXCOM", "SAXO", "PEPPERSTONE", "ICMARKETS", "CAPITALCOM", "EIGHTCAP"]);
const STOCK_EXCHANGES = new Set(["NASDAQ", "NYSE", "AMEX", "ARCA", "NYSEARCA", "BATS", "CBOE", "OTC"]);
const FUTURES_EXCHANGES = new Set(["CME", "CME_MINI", "CBOT", "CBOT_MINI", "COMEX", "NYMEX", "COMEX_MINI", "NYMEX_MINI"]);
const INDEX_MAP = {
  SPX: "^GSPC", SP500: "^GSPC", DJI: "^DJI", DJA: "^DJI", NDX: "^NDX", NDQ: "^NDX", IXIC: "^IXIC", COMP: "^IXIC",
  RUT: "^RUT", VIX: "^VIX", DXY: "DX-Y.NYB", US10Y: "^TNX", US02Y: "^IRX", NI225: "^N225", DAX: "^GDAXI",
  UKX: "^FTSE", HSI: "^HSI",
};

// Returns a symbol our data providers understand, or null if unsupported.
function mapSymbol(tv) {
  if (!tv || tv.startsWith("###")) return null; // section header
  const [exchange, ticker] = tv.includes(":") ? tv.split(":") : ["", tv];
  if (!ticker || /[^A-Za-z0-9.!_-]/.test(ticker)) return null; // spreads / expressions

  if (INDEX_MAP[ticker] && (!exchange || ["TVC", "SP", "DJ", "NASDAQ", "CBOE", "INDEX", "TVC_"].includes(exchange))) {
    return INDEX_MAP[ticker];
  }
  if (CRYPTO_EXCHANGES.has(exchange)) {
    if (/(USDT|USDC|BUSD)$/.test(ticker)) return ticker; // Binance data
    if (/USD$/.test(ticker)) return `${ticker.slice(0, -3)}-USD`; // Yahoo
    return null;
  }
  if (ticker === "XAUUSD") return "GC=F"; // gold / silver have no Yahoo "=X" pair
  if (ticker === "XAGUSD") return "SI=F";
  if (FOREX_EXCHANGES.has(exchange) && /^[A-Z]{6}$/.test(ticker)) return `${ticker}=X`;
  if (FUTURES_EXCHANGES.has(exchange) && /1!$/.test(ticker)) return `${ticker.slice(0, -2)}=F`;
  if (STOCK_EXCHANGES.has(exchange) || exchange === "") return ticker.replace(/\./g, "-");
  return null;
}

async function lists() {
  const res = await ses().fetch(`${ORIGIN}/api/v1/symbols_list/all/`, {
    credentials: "include",
    headers: { Referer: `${ORIGIN}/`, "User-Agent": UA, Accept: "application/json" },
  });
  if (res.status === 401 || res.status === 403) throw new Error("Not signed in to TradingView");
  if (!res.ok) throw new Error(`TradingView returned ${res.status}`);

  const data = await res.json();
  const raw = Array.isArray(data) ? data : data.lists || [];
  return raw.map((l) => {
    const all = (l.symbols || []).filter((s) => !String(s).startsWith("###"));
    const mapped = [...new Set(all.map(mapSymbol).filter(Boolean))];
    return {
      id: String(l.id),
      name: l.name || (l.color ? `${l.color} list` : `List ${l.id}`),
      active: !!l.active,
      symbols: mapped,
      skipped: all.length - mapped.length,
    };
  });
}

// A watchlist file from TradingView's "Export list": "###Section,NASDAQ:AAPL,BINANCE:BTCUSDT,..."
function parseExport(text, name) {
  const all = text
    .split(/[,\r\n]+/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("###"));
  const symbols = [...new Set(all.map(mapSymbol).filter(Boolean))];
  return { id: null, name, symbols, skipped: all.length - symbols.length };
}

module.exports = { status, login, logout, lists, mapSymbol, parseExport };
