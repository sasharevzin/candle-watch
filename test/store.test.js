const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const store = require("../src/store");

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "candle-watch-store-"));
const DEFAULTS = { watchlist: ["SPY"] };

test("saves and loads state, leaving no temp file", () => {
  const dir = tmpDir();
  const file = path.join(dir, "state.json");
  store.save(file, { watchlist: ["AAPL", "MSFT"] });
  assert.deepStrictEqual(store.load(file, DEFAULTS), { watchlist: ["AAPL", "MSFT"] });
  assert.deepStrictEqual(fs.readdirSync(dir), ["state.json"]);
});

test("missing file gives the defaults", () => {
  assert.deepStrictEqual(store.load(path.join(tmpDir(), "state.json"), DEFAULTS), DEFAULTS);
});

test("a broken file is kept aside, not overwritten by the defaults", () => {
  const dir = tmpDir();
  const file = path.join(dir, "state.json");
  fs.writeFileSync(file, '{"watchlist": ["AAPL", "MS');
  assert.deepStrictEqual(store.load(file, DEFAULTS), DEFAULTS);
  const kept = fs.readdirSync(dir).filter((f) => f.startsWith("state.json.broken-"));
  assert.strictEqual(kept.length, 1);
  assert.strictEqual(fs.readFileSync(path.join(dir, kept[0]), "utf8"), '{"watchlist": ["AAPL", "MS');
});
