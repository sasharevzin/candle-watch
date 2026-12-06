const { contextBridge, ipcRenderer } = require("electron");

const on = (channel) => (cb) => ipcRenderer.on(channel, (_e, payload) => cb(payload));

contextBridge.exposeInMainWorld("api", {
  loadState: () => ipcRenderer.invoke("state:load"),
  saveState: (state) => ipcRenderer.invoke("state:save", state),
  candles: (symbol, timeframe, limit, live, extended) =>
    ipcRenderer.invoke("candles", symbol, timeframe, limit, live, extended),
  quotes: (symbols) => ipcRenderer.invoke("quotes", symbols),
  details: (symbol) => ipcRenderer.invoke("details", symbol),
  search: (query) => ipcRenderer.invoke("search", query),

  subscribe: (sub) => ipcRenderer.invoke("live:subscribe", sub),
  onLiveCandle: on("live:candle"),
  onLiveQuote: on("live:quote"),
  notify: (payload) => ipcRenderer.invoke("notify", payload),
  serverInfo: () => ipcRenderer.invoke("server:info"),

  tvStatus: () => ipcRenderer.invoke("tv:status"),
  tvLogin: () => ipcRenderer.invoke("tv:login"),
  tvLogout: () => ipcRenderer.invoke("tv:logout"),
  tvLists: () => ipcRenderer.invoke("tv:lists"),
  tvImportFile: () => ipcRenderer.invoke("tv:importFile"),
});
