const test = require("node:test");
const assert = require("node:assert");
const { isNewer } = require("../src/updater");

test("compares versions numerically", () => {
  assert.strictEqual(isNewer("1.0.10", "1.0.9"), true);
  assert.strictEqual(isNewer("1.1.0", "1.0.99"), true);
  assert.strictEqual(isNewer("1.0.2", "1.0.2"), false);
  assert.strictEqual(isNewer("1.0.1", "1.0.2"), false);
  assert.strictEqual(isNewer("2.0", "1.9.9"), true);
});
