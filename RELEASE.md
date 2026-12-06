# Releases

Newest first. Each push to main that changes the app publishes the next patch version, and its
section here becomes the GitHub release notes.

## 1.0.9

- Collapsible vertical watchlist sections: create, rename, reorder sections and drag tickers between lists.
- Live symbol search & autocomplete by ticker or company name (no `^` needed for indices).
- Price, MACD crossover and MA crossover alerts with eye toggle for chart lines, chime, toast and desktop/browser notifications.
- Symbol Details panel expanded with Performance (1W–1Y), Income statement chart and multi-year Seasonals chart (scrollable).
- Chart preserves your zoom resolution on latest candles when switching symbols or timeframes.
- Built-in mobile web access (PWA): open Candle Watch from your phone on the same Wi-Fi.

## 1.0.8

- Candle Watch > Check for Updates... in the menu bar checks for a new version right away.
- Your watchlist is saved safely: a crash while saving can no longer wipe it.
- Fewer data requests: stock prices refresh once a minute when the market is closed or the window
  is hidden, and slow replies no longer overlap.

## 1.0.7

- Release workflow runs on Node 24 actions (no more Node 20 warnings).

## 1.0.6

- Every push to main tests, builds and publishes a release automatically.
- Releases move back to this repo; the old releases repo points here.

## 1.0.5

- Watchlist drag-and-drop to reorder symbols.
- 1w and 1M timeframes.
- Bollinger Bands, MACD, Stochastic RSI and a multi SMA/EMA/BB indicator, with a settings window.
- Heikin Ashi chart type.
- Symbol Details card: name, exchange, day and 52-week ranges, volume.

## 1.0.4

- Unit tests and an app smoke test run on GitHub Actions.
- Releases published to a public repo so the updater can reach them.

## 1.0.3

- In-app updater: offers new releases, downloads, replaces the app and restarts.

## 1.0.2

- TradingView connect and import buttons sit next to the add symbol box.

## 1.0.1

- Extended hours (pre-market and after hours), today-only default view and drag-to-zoom.
- Volume, VWAP, moving averages, previous close line and OHLC legend.
- Watchlist columns (Symbol, Last, Chg%, Ext) with logos.
- Import a TradingView Export list file.

## 1.0.0

- First release: candles chart, watchlist, live crypto stream, TradingView watchlist import.
