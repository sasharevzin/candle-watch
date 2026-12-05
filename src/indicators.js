// Chart studies. Plain functions so the renderer (a <script>) and the Node tests share them.
// `time` maps a bar's unix time to the chart's time axis.

function sourceValue(b, source = "close") {
  switch (source) {
    case "open": return b.open;
    case "high": return b.high;
    case "low": return b.low;
    case "hl2": return (b.high + b.low) / 2;
    case "hlc3": return (b.high + b.low + b.close) / 3;
    case "ohlc4": return (b.open + b.high + b.low + b.close) / 4;
    default: return b.close;
  }
}

function smaValues(vals, n) {
  const out = new Array(vals.length).fill(null);
  if (n < 1 || vals.length < n) return out;
  let sum = 0;
  for (let i = 0; i < vals.length; i++) {
    sum += vals[i];
    if (i >= n) sum -= vals[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

function emaValues(vals, n) {
  const out = new Array(vals.length).fill(null);
  if (n < 1 || vals.length < n) return out;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += vals[i];
  let prev = sum / n;
  out[n - 1] = prev;
  const k = 2 / (n + 1);
  for (let i = n; i < vals.length; i++) {
    prev = vals[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function wmaValues(vals, n) {
  const out = new Array(vals.length).fill(null);
  if (n < 1 || vals.length < n) return out;
  const denom = (n * (n + 1)) / 2;
  for (let i = n - 1; i < vals.length; i++) {
    let sum = 0;
    for (let j = 0; j < n; j++) sum += vals[i - n + 1 + j] * (j + 1);
    out[i] = sum / denom;
  }
  return out;
}

function rmaValues(vals, n) {
  const out = new Array(vals.length).fill(null);
  if (n < 1 || vals.length < n) return out;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += vals[i];
  let prev = sum / n;
  out[n - 1] = prev;
  for (let i = n; i < vals.length; i++) {
    prev = (prev * (n - 1) + vals[i]) / n;
    out[i] = prev;
  }
  return out;
}

function almaValues(vals, n, offset = 0.85, sigma = 6) {
  const out = new Array(vals.length).fill(null);
  if (n < 1 || vals.length < n) return out;
  const m = offset * (n - 1);
  const s = n / (sigma || 6);
  const weights = new Array(n);
  let norm = 0;
  for (let j = 0; j < n; j++) {
    const w = Math.exp(-((j - m) * (j - m)) / (2 * s * s));
    weights[j] = w;
    norm += w;
  }
  for (let i = n - 1; i < vals.length; i++) {
    let sum = 0;
    for (let j = 0; j < n; j++) sum += vals[i - n + 1 + j] * weights[j];
    out[i] = sum / norm;
  }
  return out;
}

function linregValues(vals, n, offset = 0) {
  const out = new Array(vals.length).fill(null);
  if (n < 1 || vals.length < n) return out;
  if (n === 1) {
    for (let i = 0; i < vals.length; i++) out[i] = vals[i];
    return out;
  }
  const sumX = (n * (n - 1)) / 2;
  const sumX2 = ((n - 1) * n * (2 * n - 1)) / 6;
  const denom = n * sumX2 - sumX * sumX;
  for (let i = n - 1; i < vals.length; i++) {
    let sumY = 0;
    let sumXY = 0;
    for (let j = 0; j < n; j++) {
      const y = vals[i - n + 1 + j];
      sumY += y;
      sumXY += j * y;
    }
    const slope = (n * sumXY - sumX * sumY) / denom;
    const intercept = (sumY - slope * sumX) / n;
    out[i] = intercept + slope * (n - 1 - offset);
  }
  return out;
}

function toSeriesPoints(bars, values, time = (t) => t) {
  const out = [];
  for (let i = 0; i < bars.length; i++) {
    if (values[i] != null && !Number.isNaN(values[i])) {
      out.push({ time: time(bars[i].time), value: values[i] });
    }
  }
  return out;
}

function sma(bars, n, time = (t) => t, source = "close") {
  const vals = bars.map((b) => sourceValue(b, source));
  return toSeriesPoints(bars, smaValues(vals, n), time);
}

function ema(bars, n, time = (t) => t, source = "close") {
  const vals = bars.map((b) => sourceValue(b, source));
  return toSeriesPoints(bars, emaValues(vals, n), time);
}

function wma(bars, n, time = (t) => t, source = "close") {
  const vals = bars.map((b) => sourceValue(b, source));
  return toSeriesPoints(bars, wmaValues(vals, n), time);
}

function rma(bars, n, time = (t) => t, source = "close") {
  const vals = bars.map((b) => sourceValue(b, source));
  return toSeriesPoints(bars, rmaValues(vals, n), time);
}

function alma(bars, n, offset = 0.85, sigma = 6, time = (t) => t, source = "close") {
  const vals = bars.map((b) => sourceValue(b, source));
  return toSeriesPoints(bars, almaValues(vals, n, offset, sigma), time);
}

function linreg(bars, n, offset = 0, time = (t) => t, source = "close") {
  const vals = bars.map((b) => sourceValue(b, source));
  return toSeriesPoints(bars, linregValues(vals, n, offset), time);
}

function maByType(bars, type, n, opts = {}, time = (t) => t) {
  const len = Math.floor(Number(n));
  if (!len || len < 1) return [];
  const src = opts.source || "close";
  switch (type) {
    case "ema": return ema(bars, len, time, src);
    case "wma": return wma(bars, len, time, src);
    case "rma": return rma(bars, len, time, src);
    case "alma": return alma(bars, len, opts.almaOffset ?? 0.85, opts.almaSigma ?? 6, time, src);
    case "linreg": return linreg(bars, len, opts.linregOffset ?? 0, time, src);
    case "sma":
    default: return sma(bars, len, time, src);
  }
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

function bollingerBands(bars, length = 20, mult = 2, time = (t) => t, source = "close") {
  const n = Math.floor(Number(length));
  const upper = [];
  const middle = [];
  const lower = [];
  if (!n || n < 1 || bars.length < n) return { upper, middle, lower };
  const vals = bars.map((b) => sourceValue(b, source));
  const means = smaValues(vals, n);
  for (let i = n - 1; i < bars.length; i++) {
    const mean = means[i];
    let sq = 0;
    for (let j = i - n + 1; j <= i; j++) {
      const d = vals[j] - mean;
      sq += d * d;
    }
    const sd = Math.sqrt(sq / n);
    const t = time(bars[i].time);
    middle.push({ time: t, value: mean });
    upper.push({ time: t, value: mean + mult * sd });
    lower.push({ time: t, value: mean - mult * sd });
  }
  return { upper, middle, lower };
}

function macd(bars, fast = 12, slow = 26, signal = 9, time = (t) => t, source = "close") {
  const f = Math.floor(Number(fast));
  const s = Math.floor(Number(slow));
  const sig = Math.floor(Number(signal));
  const macdOut = [];
  const signalOut = [];
  const histogram = [];
  if (f < 1 || s < 1 || sig < 1 || bars.length < Math.max(f, s)) {
    return { macd: macdOut, signal: signalOut, histogram };
  }
  const vals = bars.map((b) => sourceValue(b, source));
  const fastEma = emaValues(vals, f);
  const slowEma = emaValues(vals, s);
  const macdIndices = [];
  const macdVals = [];
  for (let i = 0; i < bars.length; i++) {
    if (fastEma[i] != null && slowEma[i] != null) {
      const m = fastEma[i] - slowEma[i];
      macdIndices.push(i);
      macdVals.push(m);
      macdOut.push({ time: time(bars[i].time), value: m });
    }
  }
  const sigVals = emaValues(macdVals, sig);
  let prevHist = null;
  for (let k = 0; k < macdIndices.length; k++) {
    if (sigVals[k] == null) continue;
    const barIdx = macdIndices[k];
    const t = time(bars[barIdx].time);
    const h = macdVals[k] - sigVals[k];
    signalOut.push({ time: t, value: sigVals[k] });
    let color;
    if (h >= 0) color = prevHist != null && h < prevHist ? "rgba(38,166,154,0.45)" : "#26a69a";
    else color = prevHist != null && h > prevHist ? "rgba(239,83,80,0.45)" : "#ef5350";
    histogram.push({ time: t, value: h, color });
    prevHist = h;
  }
  return { macd: macdOut, signal: signalOut, histogram };
}

function stochRsi(bars, rsiLen = 14, stochLen = 14, kSmooth = 3, dSmooth = 3, time = (t) => t, source = "close") {
  const rLen = Math.floor(Number(rsiLen));
  const sLen = Math.floor(Number(stochLen));
  const kLen = Math.floor(Number(kSmooth));
  const dLen = Math.floor(Number(dSmooth));
  if (rLen < 1 || sLen < 1 || kLen < 1 || dLen < 1 || bars.length <= rLen) {
    return { k: [], d: [] };
  }
  const vals = bars.map((b) => sourceValue(b, source));
  const gains = [];
  const losses = [];
  for (let i = 1; i < vals.length; i++) {
    const diff = vals[i] - vals[i - 1];
    gains.push(diff > 0 ? diff : 0);
    losses.push(diff < 0 ? -diff : 0);
  }
  const avgGains = rmaValues(gains, rLen);
  const avgLosses = rmaValues(losses, rLen);
  const rsiIndices = [];
  const rsiVals = [];
  for (let i = 0; i < avgGains.length; i++) {
    if (avgGains[i] == null || avgLosses[i] == null) continue;
    const ag = avgGains[i];
    const al = avgLosses[i];
    const rsi = al === 0 ? (ag === 0 ? 50 : 100) : 100 - 100 / (1 + ag / al);
    rsiIndices.push(i + 1); // offset by 1 since gains starts at bar 1
    rsiVals.push(rsi);
  }

  const rawKIndices = [];
  const rawKVals = [];
  for (let i = sLen - 1; i < rsiVals.length; i++) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let j = i - sLen + 1; j <= i; j++) {
      if (rsiVals[j] < lo) lo = rsiVals[j];
      if (rsiVals[j] > hi) hi = rsiVals[j];
    }
    const rawK = hi === lo ? 0 : ((rsiVals[i] - lo) / (hi - lo)) * 100;
    rawKIndices.push(rsiIndices[i]);
    rawKVals.push(rawK);
  }

  const clamp100 = (v) => Math.max(0, Math.min(100, v));
  const kVals = smaValues(rawKVals, kLen);
  const kOut = [];
  const kValidIndices = [];
  const kValidVals = [];
  for (let i = 0; i < kVals.length; i++) {
    if (kVals[i] == null) continue;
    const v = clamp100(kVals[i]);
    kValidIndices.push(rawKIndices[i]);
    kValidVals.push(v);
    kOut.push({ time: time(bars[rawKIndices[i]].time), value: v });
  }

  const dVals = smaValues(kValidVals, dLen);
  const dOut = [];
  for (let i = 0; i < dVals.length; i++) {
    if (dVals[i] == null) continue;
    dOut.push({ time: time(bars[kValidIndices[i]].time), value: clamp100(dVals[i]) });
  }
  return { k: kOut, d: dOut };
}

const DEFAULT_MULTI_CFG = {
  source: "close",
  emaType: "ema",
  emaLengths: [10, 20, 50, 100, 200],
  emaColors: ["#2962ff", "#00bcd4", "#26a69a", "#ff9800", "#e91e63"],
  emaVisible: [true, true, true, true, true],
  smaType: "sma",
  smaLengths: [20, 50, 100, 150, 200],
  smaColors: ["#f7c948", "#ab47bc", "#ff7043", "#66bb6a", "#ef5350"],
  smaVisible: [true, true, true, true, true],
  bbLength: 20,
  bbStdDev: 2,
  bbColor: "#78909c",
  showEmas: true,
  showSmas: true,
  showBb: true,
  almaOffset: 0.85,
  almaSigma: 6,
  linregOffset: 0,
};

function multiSmaEmaBb(bars, cfg = DEFAULT_MULTI_CFG, time = (t) => t) {
  const c = { ...DEFAULT_MULTI_CFG, ...cfg };
  const opts = { source: c.source, almaOffset: c.almaOffset, almaSigma: c.almaSigma, linregOffset: c.linregOffset };
  const emas = (c.emaLengths || []).map((len, i) =>
    c.showEmas && (c.emaVisible?.[i] ?? true) ? maByType(bars, c.emaType, len, opts, time) : []
  );
  const smas = (c.smaLengths || []).map((len, i) =>
    c.showSmas && (c.smaVisible?.[i] ?? true) ? maByType(bars, c.smaType, len, opts, time) : []
  );
  const bb = c.showBb
    ? bollingerBands(bars, c.bbLength, c.bbStdDev, time, c.source)
    : { upper: [], middle: [], lower: [] };
  return { emas, smas, bb };
}

function heikinAshi(bars) {
  const out = [];
  let prevOpen = null;
  let prevClose = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const haClose = (b.open + b.high + b.low + b.close) / 4;
    const haOpen = i === 0 ? (b.open + b.close) / 2 : (prevOpen + prevClose) / 2;
    const haHigh = Math.max(b.high, haOpen, haClose);
    const haLow = Math.min(b.low, haOpen, haClose);
    out.push({
      ...b,
      open: haOpen,
      high: haHigh,
      low: haLow,
      close: haClose,
    });
    prevOpen = haOpen;
    prevClose = haClose;
  }
  return out;
}

if (typeof module !== "undefined") {
  module.exports = {
    sourceValue,
    sma,
    ema,
    wma,
    rma,
    alma,
    linreg,
    maByType,
    vwap,
    bollingerBands,
    macd,
    stochRsi,
    DEFAULT_MULTI_CFG,
    multiSmaEmaBb,
    heikinAshi,
  };
}
