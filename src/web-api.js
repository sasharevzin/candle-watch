// Browser / Mobile PWA adapter for window.api.
// When running inside Electron, preload.js already defines window.api and this file is a no-op.

if (typeof window !== "undefined" && !window.api) {
  const candleListeners = new Set();
  const quoteListeners = new Set();

  let es = null;
  function connectEvents() {
    if (es) return;
    es = new EventSource("/api/events");
    es.addEventListener("live:candle", (e) => {
      const data = JSON.parse(e.data);
      candleListeners.forEach((cb) => cb(data));
    });
    es.addEventListener("live:quote", (e) => {
      const data = JSON.parse(e.data);
      quoteListeners.forEach((cb) => cb(data));
    });
  }
  connectEvents();

  async function req(url, opts) {
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  window.api = {
    isWeb: true,
    loadState: () => req("/api/state"),
    saveState: (state) =>
      req("/api/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state),
      }),
    candles: (symbol, timeframe, limit, live, extended) => {
      const p = new URLSearchParams({ symbol, timeframe });
      if (limit != null) p.set("limit", String(limit));
      if (live) p.set("live", "1");
      if (extended) p.set("extended", "1");
      return req(`/api/candles?${p}`);
    },
    quotes: (symbols) => req(`/api/quotes?symbols=${encodeURIComponent(symbols.join(","))}`),
    details: (symbol) => req(`/api/details?symbol=${encodeURIComponent(symbol)}`),
    search: (q) => req(`/api/search?q=${encodeURIComponent(q)}`),
    subscribe: (sub) =>
      req("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sub),
      }),
    onLiveCandle: (cb) => candleListeners.add(cb),
    onLiveQuote: (cb) => quoteListeners.add(cb),
    notify: ({ title, body }) => {
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        new Notification(title, { body });
      }
      return Promise.resolve();
    },
    serverInfo: () => req("/api/server-info"),
    // TradingView login requires Electron BrowserWindow; file import works via hidden file input if needed
    tvStatus: () => Promise.resolve({ connected: false }),
    tvLogin: () => Promise.resolve(false),
    tvLogout: () => Promise.resolve(),
    tvLists: () => Promise.resolve([]),
    tvImportFile: () => Promise.resolve(null),
  };
}
