const test = require("node:test");
const assert = require("node:assert");
const { parseExport } = require("../src/tradingview");

test("parses a TradingView Export list file", () => {
  const text = "###Stocks,NASDAQ:AAPL,NYSE:BRK.B,NASDAQ:AAPL\n###Crypto,BINANCE:BTCUSDT,COINBASE:ETHUSD,FX:EURUSD,TVC:VIX,NSE:RELIANCE\n";
  assert.deepStrictEqual(parseExport(text, "My list"), {
    id: null,
    name: "My list",
    symbols: ["AAPL", "BRK-B", "BTCUSDT", "ETH-USD", "EURUSD=X", "^VIX"],
    skipped: 2, // duplicate AAPL and unsupported NSE:RELIANCE
  });
});

const { mapSymbol } = require("../src/tradingview");

test("maps TradingView symbols to data source symbols", () => {
  const cases = {
    "NASDAQ:AAPL": "AAPL",
    "NYSE:BRK.B": "BRK-B",
    "BINANCE:BTCUSDT": "BTCUSDT",
    "COINBASE:BTCUSD": "BTC-USD",
    "OANDA:XAUUSD": "GC=F",
    "FX:EURUSD": "EURUSD=X",
    "CME_MINI:ES1!": "ES=F",
    "SP:SPX": "^GSPC",
    "TVC:VIX": "^VIX",
    "NSE:RELIANCE": null,
    "NASDAQ:AAPL/NASDAQ:MSFT": null,
    "###Section": null,
  };
  for (const [tv, want] of Object.entries(cases)) assert.strictEqual(mapSymbol(tv), want, tv);
});
