// Saved app state (state.json). Writes are atomic and a broken file is kept, never overwritten.

const fs = require("fs");

function load(file, defaults) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return defaults; // first launch: no file yet
  }
  try {
    return JSON.parse(text);
  } catch {
    // Keep the broken file so the watchlist can be recovered by hand, then start fresh
    fs.renameSync(file, `${file}.broken-${Date.now()}`);
    return defaults;
  }
}

// Write a temp file, then rename it over the old one: a crash mid-write leaves the old file whole.
function save(file, state) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, file);
}

module.exports = { load, save };
