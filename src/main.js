const { app, BrowserWindow, ipcMain, dialog, Menu, Notification } = require("electron");
const path = require("path");
const fs = require("fs");
const store = require("./store");
const providers = require("./providers");
const tradingview = require("./tradingview");
const { createLive } = require("./live");
const { startWebServer } = require("./server");
const updater = require("./updater");

const DEFAULT_WATCHLIST = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "AAPL", "TSLA", "NVDA", "SPY"];
const stateFile = () => path.join(app.getPath("userData"), "state.json");

const loadState = () =>
  store.load(stateFile(), { watchlist: DEFAULT_WATCHLIST, symbol: DEFAULT_WATCHLIST[0], timeframe: "5m" });

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: "#131722",
    title: "Candle Watch",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, "index.html"));
}

app.whenReady().then(() => {
  ipcMain.handle("state:load", () => loadState());
  ipcMain.handle("state:save", (_e, state) => store.save(stateFile(), state));
  ipcMain.handle("candles", (_e, symbol, timeframe, limit, live, extended) =>
    providers.candles(symbol, timeframe, limit, live, extended)
  );
  ipcMain.handle("quotes", (_e, symbols) => providers.quotes(symbols));
  ipcMain.handle("details", (_e, symbol) => providers.symbolDetails(symbol));
  ipcMain.handle("search", (_e, query) => providers.searchSymbols(query));

  ipcMain.handle("tv:status", () => tradingview.status());
  ipcMain.handle("tv:login", () => tradingview.login());
  ipcMain.handle("tv:logout", () => tradingview.logout());
  ipcMain.handle("tv:lists", () => tradingview.lists());
  ipcMain.handle("tv:importFile", async (e) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: "Import TradingView watchlist",
      filters: [{ name: "TradingView watchlist", extensions: ["txt"] }],
      properties: ["openFile"],
    });
    if (canceled || !filePaths[0]) return null;
    const file = filePaths[0];
    return tradingview.parseExport(fs.readFileSync(file, "utf8"), path.basename(file, path.extname(file)));
  });

  let webServer = null;
  const live = createLive((channel, payload) => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed() && w.webContents.getURL().startsWith("file:")) w.webContents.send(channel, payload);
    }
    if (webServer) webServer.broadcast(channel, payload);
  });
  ipcMain.handle("live:subscribe", (_e, sub) => live.subscribe(sub));
  ipcMain.handle("notify", (_e, { title, body }) => {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  });

  if (process.env.CANDLE_WATCH_NO_SERVER !== "1") {
    webServer = startWebServer({ stateFile: stateFile(), live });
  }
  ipcMain.handle("server:info", () => (webServer ? webServer.getInfo() : { port: null, urls: [] }));
  app.on("before-quit", () => webServer && webServer.close());

  // The standard Mac menus, plus Check for Updates in the app menu
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        role: "appMenu",
        submenu: [
          { role: "about" },
          { label: "Check for Updates…", click: () => updater.check(true) },
          { type: "separator" },
          { role: "services" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
    ])
  );

  createWindow();
  updater.start();
  app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on("window-all-closed", () => process.platform !== "darwin" && app.quit());
