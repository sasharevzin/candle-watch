// Self-updater for the packaged macOS app.
//
// electron-updater cannot update an unsigned Mac app (Squirrel.Mac checks the code signature),
// so this does it by hand: ask GitHub for the latest published release, offer it, download the
// dmg for this CPU, then a small shell script swaps the app bundle once we have quit and relaunches it.

const electron = () => require("electron");
const { execFile, spawn } = require("child_process");
const { pipeline } = require("stream/promises");
const { Readable, Transform } = require("stream");
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = "sasharevzin/candle-watch";
const RELEASES = `https://github.com/${REPO}/releases/latest`;
const CHECK_EVERY_MS = 6 * 3600 * 1000;

// "1.0.10" > "1.0.9"
function isNewer(latest, current) {
  const a = latest.split(".").map(Number);
  const b = current.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return false;
}

const run = (cmd, args) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, (err, stdout) => (err ? reject(err) : resolve(stdout)))
  );

const win = () => electron().BrowserWindow.getAllWindows()[0];

let busy = false;

// manual = picked from the menu: then say what happened, even when there is nothing to do.
async function check(manual = false) {
  const { app, dialog } = electron();
  const tell = (message, detail) => manual && dialog.showMessageBox(win(), { type: "info", message, detail });
  if (busy) return;
  if (!app.isPackaged || process.platform !== "darwin") {
    return tell("Updates work only in the installed Mac app", "Download releases from GitHub instead.");
  }
  busy = true;
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "candle-watch" },
    });
    // 404 until a release is published, or rate limited: try next time
    if (!res.ok) return tell("Could not check for updates", `GitHub answered ${res.status}. Try again later.`);
    const release = await res.json();
    const latest = String(release.tag_name).replace(/^v/, "");
    if (!isNewer(latest, app.getVersion())) {
      return tell("You're up to date", `Candle Watch ${app.getVersion()} is the latest version.`);
    }
    const asset = release.assets.find((a) => a.name.endsWith(`-mac-${process.arch}.dmg`));
    if (!asset) return tell(`Candle Watch ${latest} is still being published`, "Try again in a few minutes."); // still uploading

    const { response } = await dialog.showMessageBox(win(), {
      type: "info",
      buttons: ["Update", "Later"],
      defaultId: 0,
      cancelId: 1,
      message: `Candle Watch ${latest} is available`,
      detail: `You have ${app.getVersion()}. Update now? The app downloads it and restarts.`,
    });
    if (response === 0) await install(asset, latest);
  } catch (e) {
    console.error("update check failed", e);
    tell("Could not check for updates", e.message);
  } finally {
    busy = false;
  }
}

// Runs after we quit: copy next to the old bundle first, so a failed copy leaves the old app in place.
const SWAP_SCRIPT = `
  while kill -0 "$PID" 2>/dev/null; do sleep 0.2; done
  rm -rf "$DEST.new"
  if ditto "$SRC" "$DEST.new"; then
    xattr -cr "$DEST.new"
    rm -rf "$DEST" && mv "$DEST.new" "$DEST"
  fi
  hdiutil detach "$MNT" -quiet
  rm -rf "$DIR"
  open "$DEST"
`;

async function install(asset, version) {
  const { app, dialog, shell } = electron();
  const bundle = path.resolve(process.execPath, "../../.."); // .../Candle Watch.app
  try {
    // A translocated or read-only copy (run straight from the dmg or Downloads) cannot replace itself
    fs.accessSync(path.dirname(bundle), fs.constants.W_OK);
    if (!bundle.endsWith(".app")) throw new Error(`Unexpected app location ${bundle}`);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "candle-watch-update-"));
    const dmg = path.join(dir, asset.name);
    await download(asset.browser_download_url, dmg, asset.size);

    const mount = path.join(dir, "mnt");
    await run("hdiutil", ["attach", "-nobrowse", "-noautoopen", "-readonly", "-mountpoint", mount, dmg]);
    const appName = fs.readdirSync(mount).find((f) => f.endsWith(".app"));
    if (!appName) throw new Error("No app found in the downloaded dmg");

    spawn("/bin/sh", ["-c", SWAP_SCRIPT], {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, PID: String(process.pid), SRC: path.join(mount, appName), DEST: bundle, MNT: mount, DIR: dir },
    }).unref();
    app.quit();
  } catch (e) {
    win()?.setProgressBar(-1);
    const { response } = await dialog.showMessageBox(win(), {
      type: "error",
      buttons: ["Open download page", "Close"],
      defaultId: 0,
      cancelId: 1,
      message: `Could not install Candle Watch ${version}`,
      detail: `${e.message}\n\nDownload it from GitHub and drag it to Applications instead.`,
    });
    if (response === 0) shell.openExternal(RELEASES);
  }
}

// Streams to disk with progress on the Dock icon.
async function download(url, file, size) {
  const res = await fetch(url, { headers: { "User-Agent": "candle-watch" } });
  if (!res.ok) throw new Error(`Download failed: ${res.status} ${res.statusText}`);
  let done = 0;
  const progress = new Transform({
    transform(chunk, _enc, cb) {
      done += chunk.length;
      if (size) win()?.setProgressBar(done / size);
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body), progress, fs.createWriteStream(file));
  win()?.setProgressBar(-1);
}

function start() {
  setTimeout(check, 5000);
  setInterval(check, CHECK_EVERY_MS);
}

module.exports = { start, check, isNewer, SWAP_SCRIPT };
