const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("api", {
  loadState: () => ipcRenderer.invoke("state:load"),
  saveState: (state) => ipcRenderer.invoke("state:save", state),
  candles: (symbol, timeframe) => ipcRenderer.invoke("candles", symbol, timeframe),
  quotes: (symbols) => ipcRenderer.invoke("quotes", symbols),
});
