# Candle Watch

A small desktop app with a candlestick chart on the left and your watchlist on the right.
Live prices for crypto (streaming) and stocks (fast polling), and optional import of your
TradingView watchlist.

Built with Electron and TradingView's open-source
[lightweight-charts](https://github.com/tradingview/lightweight-charts).

> **Personal use only.** This app is meant for personal, non-commercial use. Do not sell it,
> bundle it into a paid product or service, or use it for any commercial purpose. The free
> market data it reads (Binance, Yahoo Finance, company logos) has its own terms, which also
> restrict commercial use.

## Download

Grab the dmg for your Mac from the
[latest release](https://github.com/sasharevzin/candle-watch/releases/latest). No Node.js or
any other tooling is needed. Releases are built for macOS only; Windows and Linux users can
build it themselves (see below).

| System | File | How to run |
|---|---|---|
| macOS (Apple Silicon) | `CandleWatch-<version>-mac-arm64.dmg` | Open the dmg, drag the app to Applications |
| macOS (Intel) | `CandleWatch-<version>-mac-x64.dmg` | Same as above |

### Updates

The app checks GitHub for a newer release at launch and every 6 hours. When there is one it asks
**Update** or **Later**; **Update** downloads it, replaces the app and restarts it. This needs the
app in a folder you can write to, such as `/Applications`. Run from the dmg or Downloads, it opens
the download page instead. To check right away, pick **Candle Watch > Check for Updates...** in the
menu bar.

### macOS first launch

The app is not code signed, so macOS may say it is damaged or from an unidentified developer.
Either right click the app, choose **Open**, then **Open** again, or run:

```sh
xattr -cr "/Applications/Candle Watch.app"
```

## Using it

**Chart**

- Pick a timeframe at the top: `1m`, `5m`, `15m`, `1h`, `1d`, `1w`, `1M`.
- On launch (and when you switch symbol or timeframe) intraday charts show only the latest day.
  **Today** (key `T`) goes back to that view, **Fit** (key `0`) shows all loaded history.
- Switch between **Candles**, **Heikin Ashi** and **Line**.
- Zoom: mouse wheel (or trackpad pinch) zooms around the cursor. Buttons `-`, `+`, or keys
  `-`, `+`. Two-finger sideways swipe pans. Drag the chart to scroll.
- Box zoom: click **Box** (key `Z`), then drag across the chart to zoom into that time span.
  Holding Shift while dragging does the same without the button. `Esc` cancels.
- **Ext** shows pre-market and after-hours bars for stocks (on by default). They are drawn faded,
  and the legend tags them.
- **Vol** volume bars, **VWAP** (intraday, resets each day), **MA** simple moving averages
  20 (yellow) and 50 (purple). A dashed **Prev close** line marks the previous session close for stocks.
- Indicators: **BB** Bollinger Bands, **MACD** and **Stoch** (Stochastic RSI) in their own panes
  below the chart, and **Multi**, a set of SMA, EMA and Bollinger Band lines. Right-click a button,
  or click the gear, to change lengths, sources and colors.
- The legend at the top left shows open, high, low, close, change and volume of the bar under
  the cursor, or of the latest bar.
- The status at the top right shows `Live` and the time of the last update. Hover it to see
  whether the symbol is streaming (crypto) or polling (stocks).

**Watchlist**

- Columns: **Symbol** (with its logo), **Last** regular-session price, **Chg%** change from the
  previous close, **Ext** pre-market or after-hours change from the regular close (stocks only,
  shown outside regular hours). Hover an Ext value to see the extended-hours price.
- Click a symbol to chart it. Drag rows to reorder them.
- Type a symbol in the box at the bottom of the sidebar and press Enter to add it.
  Examples: `AAPL`, `SPY`, `BTCUSDT`, `BTC-USD`, `^VIX`, `EURUSD=X`, `ES=F`.
- Hover a row and click `x` to remove it.
- Below the list, **Symbol Details** shows the name, exchange, price, market status, volume
  against its 30-day average, and the day and 52-week ranges. The arrow collapses it.
- Your list, selected symbol, timeframe and chart settings are saved between launches.
- Stock prices refresh every 2 to 5 seconds while the market is open (pre-market to after hours),
  and once a minute when it is closed or the window is hidden.

**Import your TradingView watchlist**

From a file, no sign-in: in TradingView open the watchlist menu, choose **Export list**, then click
**Import** (bottom of the sidebar) and pick the downloaded `.txt`. It replaces your watchlist.

Or connect your account:

1. Click **TradingView** at the bottom of the sidebar.
2. Sign in on the TradingView page that opens. Your password goes to TradingView, not to this app.
   Use email and password, Google sign-in may be blocked in an embedded window.
3. Pick one of your lists in the dropdown that appears above it. **Sync** re-pulls it, and it re-syncs on every launch.
4. **Sign out** forgets the session.

Symbols are converted to what the free data sources understand. Stocks, ETFs, crypto pairs, forex,
gold and silver, `1!` futures and common indices work. Anything else (spreads, foreign exchanges)
is skipped, and the panel tells you how many.

## Data sources

| What | Source | Notes |
|---|---|---|
| Crypto pairs ending in `USDT`, `USDC`, `BUSD` | Binance public market data (REST and WebSocket) | Real-time stream, no key |
| Everything else | Yahoo Finance chart endpoint | Unofficial, can be delayed, rate limited or change without notice |
| Symbol logos | `financialmodelingprep.com/image-stock/` | Public images, no key; a letter badge when missing |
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

## Tests

```sh
npm test            # unit tests: data parsing, extended hours, indicators, symbol mapping,
                    # saved state, updater
npm run test:app    # boots the real app with canned market data and clicks through the UI
```

GitHub Actions runs both on every push to `main` and on pull requests
(`.github/workflows/test.yml`). A release only builds when they pass.

## Build the binaries yourself

```sh
npm run dist:mac     # dmg, on macOS
npm run dist:win     # installer and portable exe
npm run dist:linux   # AppImage
```

Output goes to `dist/`. Each build target must be run on its own OS.

## Releasing

Every push to `main` that changes the app releases it: `.github/workflows/release.yml` runs the
tests, bumps the patch version from the last `v*` tag, builds the arm64 and x64 dmgs on a macOS
runner and publishes them as the latest release. Installed apps then offer the update. Pushes that
only touch docs or tests do not release. The version in `package.json` is not bumped in the repo;
the tags are the source of truth.

Release notes come from [RELEASE.md](RELEASE.md): each change that ships adds a line under the
next version (the last tag plus 1), and the workflow uses that section as the GitHub release
notes. Without one it lists the commits instead.

## Project layout

```
src/main.js         Electron main process, IPC, app menu
src/store.js        Saved state: atomic writes, a broken file is kept aside
src/providers.js    Binance and Yahoo candle and quote fetching
src/live.js         Binance WebSocket live feed
src/tradingview.js  TradingView sign-in, watchlist import and Export list file parsing
src/preload.js      Safe bridge between main and renderer
src/renderer.js     Chart, zoom, watchlist UI
src/updater.js      Checks GitHub releases and installs updates (macOS)
src/indicators.js   VWAP, moving averages, BB, MACD, Stoch RSI, Heikin Ashi (chart and tests)
test/               Unit tests (node --test)
e2e/smoke.js        App smoke test (Electron)
```

State is stored in `state.json` inside the app's user data folder
(`~/Library/Application Support/candle-watch` on macOS). If it is ever unreadable, the app starts
with the default watchlist and keeps the old file next to it as `state.json.broken-<time>`.

## License

Personal, non-commercial use only. No commercial use of any kind is permitted.
