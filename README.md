# Candle Watch

A small desktop app with a candlestick chart on the left and your watchlist on the right.
Live prices for crypto (streaming) and stocks (fast polling), and optional import of your
TradingView watchlist.

Built with Electron and TradingView's open-source
[lightweight-charts](https://github.com/tradingview/lightweight-charts).

## Download

Grab the file for your system from the
[latest release](https://github.com/sasharevzin/candle-watch/releases/latest). No Node.js or
any other tooling is needed.

| System | File | How to run |
|---|---|---|
| macOS (Apple Silicon) | `CandleWatch-<version>-mac-arm64.dmg` | Open the dmg, drag the app to Applications |
| macOS (Intel) | `CandleWatch-<version>-mac-x64.dmg` | Same as above |
| Windows | `CandleWatch-Setup-<version>-x64.exe` | Run the installer |
| Windows (no install) | `CandleWatch-<version>-win-portable-x64.exe` | Double click, nothing is installed |
| Linux | `CandleWatch-<version>-linux-x86_64.AppImage` | `chmod +x` it, then run it |

### macOS first launch

The app is not code signed, so macOS may say it is damaged or from an unidentified developer.
Either right click the app, choose **Open**, then **Open** again, or run:

```sh
xattr -cr "/Applications/Candle Watch.app"
```

### Windows first launch

SmartScreen may warn about an unknown publisher. Click **More info**, then **Run anyway**.

## Using it

**Chart**

- Pick a timeframe at the top: `1m`, `5m`, `15m`, `1h`, `1d`.
- Switch between **Candles** and **Line**.
- Zoom: mouse wheel (or trackpad pinch) zooms around the cursor. Buttons `-`, `+`, `Fit`,
  or keys `-`, `+`, `0`. Two-finger sideways swipe pans. Drag the chart to scroll.
- The status at the top right shows `Live (streaming)` for crypto or `Live (polling)` for stocks,
  with the time of the last update.

**Watchlist**

- Click a symbol to chart it.
- Type a symbol in the box at the top of the sidebar and press Enter to add it.
  Examples: `AAPL`, `SPY`, `BTCUSDT`, `BTC-USD`, `^VIX`, `EURUSD=X`, `ES=F`.
- Hover a row and click `x` to remove it.
- Your list, selected symbol and timeframe are saved between launches.

**Import your TradingView watchlist**

1. Click **Connect TradingView watchlist**.
2. Sign in on the TradingView page that opens. Your password goes to TradingView, not to this app.
   Use email and password, Google sign-in may be blocked in an embedded window.
3. Pick one of your lists in the dropdown. **Sync** re-pulls it, and it re-syncs on every launch.
4. **Sign out** forgets the session.

Symbols are converted to what the free data sources understand. Stocks, ETFs, crypto pairs, forex,
gold and silver, `1!` futures and common indices work. Anything else (spreads, foreign exchanges)
is skipped, and the panel tells you how many.

## Data sources

| What | Source | Notes |
|---|---|---|
| Crypto pairs ending in `USDT`, `USDC`, `BUSD` | Binance public market data (REST and WebSocket) | Real-time stream, no key |
| Everything else | Yahoo Finance chart endpoint | Unofficial, can be delayed, rate limited or change without notice |
| Watchlist import | Your TradingView session | Reads your lists from `tradingview.com/api/v1/symbols_list/all/` |

The app does not use TradingView's market data feed, which is licensed and not meant for use
outside TradingView. This is not financial advice and the data may be wrong or delayed.

## Run from source

Needs Node.js 20 or newer.

```sh
git clone https://github.com/sasharevzin/candle-watch.git
cd candle-watch
npm install
npm start
```

If `npm install` skips Electron's download step, run `node node_modules/electron/install.js`.

## Build the binaries yourself

```sh
npm run dist:mac     # dmg and zip, on macOS
npm run dist:win     # installer and portable exe
npm run dist:linux   # AppImage
```

Output goes to `dist/`. Each build target must be run on its own OS, or use the CI workflow below.

## Releasing

`.github/workflows/release.yml` builds macOS (arm64 and x64), Windows and Linux on GitHub Actions
and attaches them to a **draft** release. To cut a release:

```sh
npm version patch      # or minor / major, this also tags vX.Y.Z
git push --follow-tags
```

When the workflow finishes, review the draft under **Releases** and publish it.

## Project layout

```
src/main.js         Electron main process, IPC, saved state
src/providers.js    Binance and Yahoo candle and quote fetching
src/live.js         Binance WebSocket live feed
src/tradingview.js  TradingView sign-in and watchlist import
src/preload.js      Safe bridge between main and renderer
src/renderer.js     Chart, zoom, watchlist UI
```

State is stored in `state.json` inside the app's user data folder
(`~/Library/Application Support/candle-watch` on macOS).
