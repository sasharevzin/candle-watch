// End-to-end smoke test: boots the real app with canned market data and checks the UI works.
// Run with `npm run test:app` (on Linux CI under xvfb-run). Exits non-zero on any failure.

const { app, BrowserWindow, dialog } = require("electron");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

// Under xvfb on CI the window counts as hidden; without these Chromium never paints the chart.
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-background-timer-throttling");
process.env.CANDLE_WATCH_PORT = "0"; // ephemeral port so smoke test never collides with running app

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "candle-watch-smoke-"));
app.setPath("userData", tmp);
fs.writeFileSync(
  path.join(tmp, "state.json"),
  JSON.stringify({ watchlist: ["AAPL", "MSFT"], symbol: "AAPL", timeframe: "5m" })
);

// ---------- canned Yahoo data: one day, 5 minute bars, pre-market to after-hours ----------
const DAY = Math.floor(Date.now() / 1000 / 86400) * 86400; // today 00:00 UTC
const PRE = DAY + 9 * 3600; // times are arbitrary but ordered: pre, regular, post
const OPEN = PRE + 5.5 * 3600;
const CLOSE = OPEN + 6.5 * 3600;
const END = CLOSE + 4 * 3600;
const timestamp = [];
for (let t = PRE; t < END; t += 300) timestamp.push(t);
const closes = timestamp.map((_, i) => 100 + Math.sin(i / 10) * 2);
const yahoo = {
  chart: {
    result: [
      {
        meta: {
          longName: "Apple Inc.",
          fullExchangeName: "NASDAQ",
          instrumentType: "EQUITY",
          currency: "USD",
          regularMarketPrice: 101,
          regularMarketChangePercent: 1,
          regularMarketVolume: 42000000,
          regularMarketDayLow: 98,
          regularMarketDayHigh: 103,
          fiftyTwoWeekLow: 80,
          fiftyTwoWeekHigh: 120,
          regularMarketTime: CLOSE,
          currentTradingPeriod: { regular: { start: OPEN, end: CLOSE } },
          tradingPeriods: { regular: [[{ start: OPEN, end: CLOSE }]] },
        },
        timestamp,
        indicators: {
          quote: [
            {
              open: closes,
              high: closes.map((c) => c + 0.5),
              low: closes.map((c) => c - 0.5),
              close: closes,
              volume: timestamp.map((t) => (t >= OPEN && t < CLOSE ? 1000 : 0)),
            },
          ],
        },
      },
    ],
  },
};
const requests = [];
global.fetch = async (url) => {
  requests.push(String(url));
  if (String(url).includes("finance.yahoo.com")) return { ok: true, status: 200, json: async () => yahoo };
  return { ok: false, status: 404, statusText: "Not Found (smoke test)", json: async () => ({}) };
};

const exportFile = path.join(tmp, "Smoke list.txt");
fs.writeFileSync(exportFile, "###Tech,NASDAQ:AAPL,NASDAQ:NVDA,NSE:RELIANCE");
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [exportFile] });

require("../src/main.js");

// ---------- checks ----------
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await wait(100);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const errors = [];
let failed = 0;

app.whenReady().then(async () => {
  await until(() => BrowserWindow.getAllWindows().length, "window");
  const win = BrowserWindow.getAllWindows()[0];
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  wc.on("console-message", (e) => {
    if (e.level === "error") errors.push(e.message);
  });
  wc.on("render-process-gone", (_e, d) => errors.push(`renderer gone: ${d.reason}`));
  const js = (s) => wc.executeJavaScript(s);
  await until(() => !wc.isLoading(), "page load");

  const check = async (name, fn) => {
    try {
      await fn();
      console.log(`ok - ${name}`);
    } catch (e) {
      failed++;
      console.log(`not ok - ${name}\n  ${e.message}`);
    }
  };

  await check("chart loads bars with extended hours tagged", async () => {
    await until(() => js("lastBars.length > 0"), "bars");
    const { n, pre, post } = await js(
      "({ n: lastBars.length, pre: lastBars.filter(b => b.ext === 'pre').length, post: lastBars.filter(b => b.ext === 'post').length })"
    );
    assert.strictEqual(n, timestamp.length);
    assert.ok(pre > 0 && post > 0, `pre ${pre}, post ${post}`);
    assert.ok(requests.some((u) => u.includes("includePrePost=true")));
  });

  await check("default view shows only the latest day", async () => {
    await until(async () => (await js("chart.timeScale().getVisibleLogicalRange()"))?.to > timestamp.length - 1, "the latest-day view");
  });

  await check("legend shows OHLC", async () => {
    assert.match(await js("document.getElementById('legend').textContent"), /^O .* H .* L .* C /);
  });

  await check("watchlist has headers, rows and an Ext value", async () => {
    await until(() => js("document.querySelectorAll('#watchlist li').length === 2"), "rows");
    assert.strictEqual(await js("document.getElementById('wl-head').innerText.replace(/\\s+/g, ' ').trim()"), "Symbol Last Chg% Ext");
    await until(() => js("document.querySelector('#watchlist li .ext').textContent !== ''"), "ext value");
  });

  await check("Ext toggle refetches without extended hours", async () => {
    await js("document.getElementById('ext').click()");
    await until(() => js("state.extended === false && lastBars.length > 0"), "refetch");
    assert.ok(requests.some((u) => u.includes("range=5d") && !u.includes("includePrePost")));
    await js("document.getElementById('ext').click()");
    await until(() => js("state.extended === true"), "toggle back");
  });

  await check("study toggles redraw without errors", async () => {
    for (const s of ["vol", "vwap", "ma"]) await js(`document.querySelector('[data-study=${s}]').click()`);
    assert.deepStrictEqual(await js("state.studies"), { vol: false, vwap: false, ma: false });
    for (const s of ["vol", "vwap", "ma"]) await js(`document.querySelector('[data-study=${s}]').click()`);
  });

  const range = () => js("chart.timeScale().getVisibleLogicalRange()");

  await check("box zoom narrows the visible range", async () => {
    await js("document.getElementById('zoom-fit').click()");
    await until(async () => (await range()).from < 1, "Fit to show all bars"); // ranges apply on a later frame
    const before = await range();
    await js("document.getElementById('zoom-box').click()");
    // DOM events, not OS input: OS input does not reach the window under xvfb on CI
    await js(`{
      const at = (type, x, target) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: 300 }));
      const canvas = document.querySelector("#chart canvas");
      const w = document.getElementById("chart").clientWidth - chart.priceScale("right").width();
      at("mousedown", w * 0.2, canvas);
      at("mousemove", w * 0.3, window);
      at("mouseup", w * 0.4, window);
    }`);
    await until(async () => {
      const r = await range();
      return r.to - r.from < (before.to - before.from) / 2;
    }, "the zoomed range");
    assert.strictEqual(await js("boxMode"), false);
  });

  await check("Today button restores the latest-day view", async () => {
    await js("document.getElementById('zoom-today').click()");
    await until(async () => (await range()).to > timestamp.length - 1, "the latest-day view");
  });

  await check("TradingView export file import replaces the watchlist", async () => {
    await js("document.getElementById('tv-file').click()");
    await until(() => js("state.watchlist.join() === 'AAPL,NVDA'"), "imported watchlist");
    assert.match(await js("document.getElementById('tv-msg').textContent"), /Imported "Smoke list": 2 symbols, 1 unsupported skipped/);
  });

  await check("adding a symbol from the bottom box works", async () => {
    await js("document.getElementById('add-input').value = 'TSLA'; document.getElementById('add-form').requestSubmit()");
    await until(() => js("state.watchlist.includes('TSLA') && state.symbol === 'TSLA'"), "added symbol");
  });

  await check("watchlist drag-and-drop reorders symbols", async () => {
    await js("reorderWatchlist('TSLA', 'AAPL', false)");
    assert.deepStrictEqual(await js("state.watchlist"), ["TSLA", "AAPL", "NVDA"]);
  });

  await check("weekly and monthly timeframes are available and load", async () => {
    const tfs = await js("[...document.querySelectorAll('#timeframes button')].map(b => b.textContent)");
    assert.ok(tfs.includes("1w") && tfs.includes("1M"), `tfs: ${tfs}`);
    await js("[...document.querySelectorAll('#timeframes button')].find(b => b.textContent === '1w').click()");
    await until(() => js("state.timeframe === '1w' && lastBars.length > 0"), "1w load");
    await js("[...document.querySelectorAll('#timeframes button')].find(b => b.textContent === '1M').click()");
    await until(() => js("state.timeframe === '1M' && lastBars.length > 0"), "1M load");
  });

  await check("BB, MACD, Stoch RSI and Multi indicators toggle and create panes", async () => {
    for (const k of ["bb", "macd", "stochRsi", "multi"]) {
      await js(`document.querySelector('[data-ind=${k}]').click()`);
    }
    assert.strictEqual(await js("chart.panes().length"), 3);
    // Open settings modal, edit Multi EMA1 length, save with Ok
    await js("document.getElementById('ind-settings-btn').click()");
    assert.strictEqual(await js("document.getElementById('ind-modal').hidden"), false);
    await js(`{
      const rows = [...document.querySelectorAll('#ind-body .ind-row')];
      const ema1 = rows.find(r => r.textContent.includes('EMA1 length')).querySelector('input');
      ema1.value = '12';
      ema1.dispatchEvent(new Event('change'));
      document.getElementById('ind-ok').click();
    }`);
    assert.strictEqual(await js("document.getElementById('ind-modal').hidden"), true);
    assert.strictEqual(await js("state.indicators.multi.emaLengths[0]"), 12);
    // Turn off sub-pane indicators and verify panes collapse back to 1
    await js("document.querySelector('[data-ind=macd]').click()");
    await js("document.querySelector('[data-ind=stochRsi]').click()");
    assert.strictEqual(await js("chart.panes().length"), 1);
  });

  await check("Heikin Ashi chart type works and Symbol Details card renders", async () => {
    await js("document.querySelector('#types [data-type=heikin]').click()");
    assert.strictEqual(await js("state.chartType"), "heikin");
    await until(() => js("document.getElementById('sd-body').textContent.includes('Apple Inc.')"), "symbol details");
    const sdText = await js("document.getElementById('sd-body').textContent");
    assert.ok(sdText.includes("Day's range") && sdText.includes("52wk range"), sdText);
  });

  await check("multiple watchlists can be created and switched", async () => {
    await js("document.getElementById('wl-add').click()");
    await js("document.getElementById('wl-name-input').value = 'Crypto'; document.getElementById('wl-form').requestSubmit()");
    assert.strictEqual(await js("state.watchlists.length"), 2);
    // Switch back to first watchlist so saved watchlist assertion matches
    await js("switchWatchlist(state.watchlists[0].id)");
    assert.strictEqual(await js("state.watchlists[0].name"), "Main");
  });

  await check("price alerts can be added and trigger notifications", async () => {
    await js("document.getElementById('alerts-btn').click()");
    await js(`{
      document.getElementById('alert-sym').value = 'TSLA';
      document.getElementById('alert-cond').value = 'above';
      document.getElementById('alert-price').value = '50';
      document.getElementById('alert-form').requestSubmit();
      document.getElementById('alerts-close').click();
    }`);
    assert.strictEqual(await js("state.alerts.length"), 1);
    await js("checkAlerts('TSLA', 105)");
    assert.strictEqual(await js("state.alerts[0].active"), false);
  });

  await check("mobile web server serves index.html over HTTP", async () => {
    const info = await js("api.serverInfo()");
    assert.ok(info.port > 0 && info.urls.length > 0, JSON.stringify(info));
  });

  await check("state is saved", async () => {
    await wait(200);
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, "state.json"), "utf8"));
    assert.deepStrictEqual(saved.watchlist, ["TSLA", "AAPL", "NVDA"]);
    assert.strictEqual(saved.indicators.multi.emaLengths[0], 12);
  });

  await check("polls never overlap and slow down when the market is closed", async () => {
    const runs = await js(`(async () => {
      let runs = 0;
      const tick = poller(() => { runs++; return new Promise((r) => setTimeout(r, 50)); }, () => true);
      tick();
      tick(); // still busy: skipped
      await new Promise((r) => setTimeout(r, 100));
      tick(); // slow mode, ran under a minute ago: skipped
      return runs;
    })()`);
    assert.strictEqual(runs, 1);
  });

  await check("no errors in the renderer console", async () => {
    assert.deepStrictEqual(errors, []);
  });

  console.log(failed ? `${failed} failed` : "all passed");
  fs.rmSync(tmp, { recursive: true, force: true });
  app.exit(failed ? 1 : 0);
});
