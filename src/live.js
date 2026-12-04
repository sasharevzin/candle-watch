// Live crypto feed over Binance public WebSockets, relayed to the renderer.
// (Stocks have no free official stream, so the renderer polls those quickly instead.)

const STREAM = "wss://data-stream.binance.vision";

function makeStream(onMessage) {
  let ws = null;
  let url = null;
  let timer = null;

  function connect() {
    if (!url) return;
    const w = new WebSocket(url);
    ws = w;
    w.onmessage = (e) => {
      try {
        onMessage(JSON.parse(e.data));
      } catch {
        /* ignore malformed frame */
      }
    };
    w.onerror = () => {};
    w.onclose = () => {
      if (ws === w && url) timer = setTimeout(connect, 2000); // auto-reconnect
    };
  }

  return {
    set(next) {
      if (next === url) return;
      url = next;
      clearTimeout(timer);
      if (ws) {
        const old = ws;
        ws = null;
        old.close();
      }
      connect();
    },
  };
}

const isCrypto = (s) => /(USDT|USDC|BUSD)$/.test(s);

function createLive(send) {
  const klines = makeStream((m) => {
    if (m.e !== "kline") return;
    const k = m.k;
    send("live:candle", {
      symbol: m.s,
      timeframe: k.i,
      bar: { time: Math.floor(k.t / 1000), open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v },
    });
  });

  const tickers = makeStream((m) => {
    const t = m.data;
    if (!t || t.e !== "24hrMiniTicker") return;
    const price = +t.c;
    const open = +t.o;
    send("live:quote", { symbol: t.s, price, change: price - open, changePct: open ? ((price - open) / open) * 100 : 0 });
  });

  return {
    subscribe({ symbols = [], symbol, timeframe }) {
      const lower = (s) => s.toLowerCase();
      klines.set(symbol && isCrypto(symbol) ? `${STREAM}/ws/${lower(symbol)}@kline_${timeframe}` : null);
      const crypto = symbols.filter(isCrypto);
      tickers.set(
        crypto.length ? `${STREAM}/stream?streams=${crypto.map((s) => `${lower(s)}@miniTicker`).join("/")}` : null
      );
    },
  };
}

module.exports = { createLive };
