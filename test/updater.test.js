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

// Runs the real swap script with stub ditto, xattr, hdiutil and open (logged, not run).
function runSwap(dittoWorks) {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const { execFileSync, spawnSync } = require("child_process");
  const { SWAP_SCRIPT } = require("../src/updater");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "candle-watch-swap-"));
  const bin = path.join(root, "bin");
  const log = path.join(root, "calls.log");
  fs.mkdirSync(bin);
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n${body}\n`, { mode: 0o755 });
  stub("ditto", dittoWorks ? 'cp -R "$1" "$2"' : "exit 1");
  for (const name of ["xattr", "hdiutil", "open"]) stub(name, "true");

  const src = path.join(root, "mnt", "Candle Watch.app");
  const dest = path.join(root, "Applications", "Candle Watch.app");
  const dir = path.join(root, "download");
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, "version"), "new");
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, "version"), "old");
  fs.mkdirSync(dir);

  execFileSync("/bin/sh", ["-c", SWAP_SCRIPT], {
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      PID: String(spawnSync("true").pid), // already exited, so the script does not wait
      SRC: src,
      DEST: dest,
      MNT: path.join(root, "mnt"),
      DIR: dir,
    },
  });
  return {
    version: fs.readFileSync(path.join(dest, "version"), "utf8"),
    leftover: fs.existsSync(`${dest}.new`) || fs.existsSync(dir),
    calls: fs.readFileSync(log, "utf8"),
    dest,
  };
}

test("swap script replaces the app, cleans up and relaunches it", () => {
  const r = runSwap(true);
  assert.strictEqual(r.version, "new");
  assert.strictEqual(r.leftover, false);
  assert.match(r.calls, /hdiutil detach/);
  assert.ok(r.calls.includes(`open ${r.dest}`), r.calls);
});

test("swap script keeps the old app when the copy fails", () => {
  const r = runSwap(false);
  assert.strictEqual(r.version, "old");
  assert.ok(r.calls.includes(`open ${r.dest}`), r.calls);
});
