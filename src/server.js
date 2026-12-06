// Built-in HTTP + SSE server so Candle Watch can be opened from a phone or any browser on the network.
// Can be started inside Electron (sharing state.json and live feed) or standalone via `npm run web`.

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const store = require("./store");
const providers = require("./providers");
const { createLive } = require("./live");

const DEFAULT_PORT = Number(process.env.CANDLE_WATCH_PORT) || 3847;
const DEFAULT_WATCHLIST = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "AAPL", "TSLA", "NVDA", "SPY"];
const SRC_DIR = __dirname;
const LWC_PATH = path.join(__dirname, "../node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

function getLanUrls(port) {
  const urls = [];
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const n of list || []) {
      if (n.family === "IPv4" && !n.internal) urls.push(`http://${n.address}:${port}`);
    }
  }
  urls.push(`http://localhost:${port}`);
  return urls;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 2 * 1024 * 1024) reject(new Error("Body too large"));
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}

function startWebServer({ stateFile, port = DEFAULT_PORT, live: externalLive = null } = {}) {
  const sseClients = new Set();
  const broadcast = (channel, payload) => {
    const msg = `event: ${channel}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(msg);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const live = externalLive || createLive(broadcast);
  const resolvedStateFile =
    stateFile ||
    path.join(os.homedir(), "Library/Application Support/candle-watch/state.json");

  let actualPort = port;

  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const p = u.pathname;

      if (p === "/api/events" && req.method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write(": connected\n\n");
        sseClients.add(res);
        req.on("close", () => sseClients.delete(res));
        return;
      }

      if (p === "/api/server-info" && req.method === "GET") {
        return sendJson(res, 200, { port: actualPort, urls: getLanUrls(actualPort) });
      }

      if (p === "/api/state" && req.method === "GET") {
        const s = store.load(resolvedStateFile, {
          watchlist: DEFAULT_WATCHLIST,
          symbol: DEFAULT_WATCHLIST[0],
          timeframe: "5m",
        });
        return sendJson(res, 200, s);
      }

      if (p === "/api/state" && req.method === "POST") {
        const body = await readBody(req);
        fs.mkdirSync(path.dirname(resolvedStateFile), { recursive: true });
        store.save(resolvedStateFile, body);
        return sendJson(res, 200, { ok: true });
      }

      if (p === "/api/candles" && req.method === "GET") {
        const symbol = u.searchParams.get("symbol") || "";
        const timeframe = u.searchParams.get("timeframe") || "5m";
        const limit = u.searchParams.has("limit") ? Number(u.searchParams.get("limit")) : undefined;
        const isLive = u.searchParams.get("live") === "1";
        const extended = u.searchParams.get("extended") === "1";
        const bars = await providers.candles(symbol, timeframe, limit, isLive, extended);
        return sendJson(res, 200, bars);
      }

      if (p === "/api/quotes" && req.method === "GET") {
        const raw = u.searchParams.get("symbols") || "";
        const symbols = raw.split(",").map((s) => s.trim()).filter(Boolean);
        const q = await providers.quotes(symbols);
        return sendJson(res, 200, q);
      }

      if (p === "/api/details" && req.method === "GET") {
        const symbol = u.searchParams.get("symbol") || "";
        const d = await providers.symbolDetails(symbol);
        return sendJson(res, 200, d);
      }

      if (p === "/api/search" && req.method === "GET") {
        const q = u.searchParams.get("q") || "";
        const items = await providers.searchSymbols(q);
        return sendJson(res, 200, items);
      }

      if (p === "/api/subscribe" && req.method === "POST") {
        const sub = await readBody(req);
        live.subscribe(sub);
        return sendJson(res, 200, { ok: true });
      }

      // Static assets
      if (p === "/node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js") {
        res.writeHead(200, { "Content-Type": MIME[".js"] });
        return fs.createReadStream(LWC_PATH).pipe(res);
      }

      const rel = p === "/" ? "index.html" : p.replace(/^\/+/, "");
      const file = path.resolve(SRC_DIR, rel);
      if (!file.startsWith(SRC_DIR + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        return res.end("Not found");
      }
      const ext = path.extname(file);
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      sendJson(res, 500, { error: e.message || "Server error" });
    }
  });

  server.on("error", () => {
    // Port already in use (e.g. second instance); ignore cleanly
  });

  server.listen(port, "0.0.0.0", () => {
    const addr = server.address();
    if (addr && typeof addr === "object") actualPort = addr.port;
  });

  return {
    server,
    broadcast,
    getInfo: () => ({ port: actualPort, urls: getLanUrls(actualPort) }),
    close: () => {
      for (const res of sseClients) res.end();
      sseClients.clear();
      server.close();
    },
  };
}

if (require.main === module) {
  const srv = startWebServer();
  srv.server.on("listening", () => {
    const info = srv.getInfo();
    console.log("Candle Watch web server running:");
    for (const u of info.urls) console.log("  " + u);
  });
}

module.exports = { startWebServer, getLanUrls };
