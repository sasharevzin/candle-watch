// Chart studies. Plain functions so the renderer (a <script>) and the Node tests share them.
// `time` maps a bar's unix time to the chart's time axis.

function sma(bars, n, time = (t) => t) {
  const out = [];
  let sum = 0;
  bars.forEach((b, i) => {
    sum += b.close;
    if (i >= n) sum -= bars[i - n].close;
    if (i >= n - 1) out.push({ time: time(b.time), value: sum / n });
  });
  return out;
}

// Session VWAP, reset at each local day.
function vwap(bars, time = (t) => t) {
  const localDay = (t) => new Date(t * 1000).toDateString();
  const out = [];
  let day = null;
  let pv = 0;
  let vol = 0;
  for (const b of bars) {
    if (localDay(b.time) !== day) {
      day = localDay(b.time);
      pv = vol = 0;
      // the chart joins points across gaps; a line segment takes its start point's color
      if (out.length) out[out.length - 1].color = "transparent";
    }
    pv += ((b.high + b.low + b.close) / 3) * b.volume;
    vol += b.volume;
    if (vol > 0) out.push({ time: time(b.time), value: pv / vol });
  }
  return out;
}

if (typeof module !== "undefined") module.exports = { sma, vwap };
