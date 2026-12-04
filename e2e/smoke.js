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
          regularMarketPrice: 101,
          regularMarketChangePercent: 1,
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
    const r = await js("chart.timeScale().getVisibleLogicalRange()");
    assert.ok(r && r.to > timestamp.length - 1, JSON.stringify(r));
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

  await check("box zoom narrows the visible range", async () => {
    await js("document.getElementById('zoom-fit').click()");
    await wait(200);
    const before = await js("chart.timeScale().getVisibleLogicalRange()");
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
    await wait(300);
    const after = await js("chart.timeScale().getVisibleLogicalRange()");
    const sizes = await js(
      "(async () => JSON.stringify({ vis: document.visibilityState, raf: await Promise.race([new Promise(r => requestAnimationFrame(() => r(true))), new Promise(r => setTimeout(() => r(false), 500))]), canvases: [...document.querySelectorAll('#chart canvas')].map(c => c.width + 'x' + c.height).join(' '), win: [innerWidth, innerHeight], chart: [document.getElementById('chart').clientWidth, document.getElementById('chart').clientHeight], axis: chart.priceScale('right').width(), rect: document.getElementById('zoom-rect').style.cssText }))()"
    );
    assert.ok(after.to - after.from < (before.to - before.from) / 2, `${JSON.stringify(before)} -> ${JSON.stringify(after)} ${sizes}`);
    assert.strictEqual(await js("boxMode"), false);
  });

  await check("Today button restores the latest-day view", async () => {
    await js("document.getElementById('zoom-today').click()");
    await wait(200); // the chart applies a new range on its next frame
    const r = await js("chart.timeScale().getVisibleLogicalRange()");
    assert.ok(r.to > timestamp.length - 1, JSON.stringify(r));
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

  await check("state is saved", async () => {
    await wait(200);
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, "state.json"), "utf8"));
    assert.deepStrictEqual(saved.watchlist, ["AAPL", "NVDA", "TSLA"]);
  });

  await check("no errors in the renderer console", async () => {
    assert.deepStrictEqual(errors, []);
  });

  console.log(failed ? `${failed} failed` : "all passed");
  fs.rmSync(tmp, { recursive: true, force: true });
  app.exit(failed ? 1 : 0);
});
