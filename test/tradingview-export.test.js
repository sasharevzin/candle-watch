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
