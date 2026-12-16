// Pure, local analytics. No network, no AI: everything here runs in the app window.

export const TRADING_DAYS = 252;

export function returns(close) {
  const r = [];
  for (let i = 1; i < close.length; i++) r.push(close[i] / close[i - 1] - 1);
  return r;
}

export const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);

export function std(a) {
  if (a.length < 2) return NaN;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}

export function quantile(a, q) {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const pos = (s.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/** Simple moving average; null until the window is full. */
export function sma(values, w) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= w) sum -= values[i - w];
    if (i >= w - 1) out[i] = sum / w;
  }
  return out;
}

/** Annualized rolling volatility of daily returns, aligned to prices (index i uses returns ending at i). */
export function rollingVol(close, w) {
  const r = returns(close);
  const out = new Array(close.length).fill(null);
  for (let i = w; i < close.length; i++) out[i] = std(r.slice(i - w, i)) * Math.sqrt(TRADING_DAYS);
  return out;
}

/** Drawdown from running peak, as a fraction (0 to -1). */
export function drawdownSeries(close) {
  let peak = -Infinity;
  return close.map((c) => { peak = Math.max(peak, c); return c / peak - 1; });
}

export function maxDrawdown(close, dates) {
  let peak = close[0], peakI = 0, best = 0, from = 0, to = 0;
  for (let i = 1; i < close.length; i++) {
    if (close[i] > peak) { peak = close[i]; peakI = i; }
    const dd = close[i] / peak - 1;
    if (dd < best) { best = dd; from = peakI; to = i; }
  }
  return { value: best, from: dates?.[from], to: dates?.[to] };
}

/** Wilder RSI at the last point. */
export function rsi(close, n = 14) {
  if (close.length <= n) return null;
  let g = 0, l = 0;
  for (let i = 1; i <= n; i++) { const d = close[i] - close[i - 1]; if (d > 0) g += d; else l -= d; }
  g /= n; l /= n;
  for (let i = n + 1; i < close.length; i++) {
    const d = close[i] - close[i - 1];
    g = (g * (n - 1) + Math.max(d, 0)) / n;
    l = (l * (n - 1) + Math.max(-d, 0)) / n;
  }
  return l === 0 ? 100 : 100 - 100 / (1 + g / l);
}

/** Align a benchmark series to the stock's dates (exact date match). */
export function alignByDate(dates, bDates, bClose) {
  const m = new Map(bDates.map((d, i) => [d, bClose[i]]));
  return dates.map((d) => (m.has(d) ? m.get(d) : null));
}

/** Pairwise daily returns where both sides have consecutive prices. */
function pairedReturns(a, b) {
  const ra = [], rb = [];
  for (let i = 1; i < a.length; i++) {
    if (a[i] != null && a[i - 1] != null && b[i] != null && b[i - 1] != null) {
      ra.push(a[i] / a[i - 1] - 1); rb.push(b[i] / b[i - 1] - 1);
    }
  }
  return [ra, rb];
}

export function betaCorr(close, benchAligned) {
  const [ra, rb] = pairedReturns(close, benchAligned);
  if (ra.length < 20) return { beta: null, corr: null };
  const ma = mean(ra), mb = mean(rb);
  let cov = 0, va = 0, vb = 0;
  for (let i = 0; i < ra.length; i++) {
    cov += (ra[i] - ma) * (rb[i] - mb); va += (ra[i] - ma) ** 2; vb += (rb[i] - mb) ** 2;
  }
  return { beta: cov / vb, corr: cov / Math.sqrt(va * vb) };
}

/**
 * Return/risk statistics for a price window.
 * rf = annual risk-free rate as a fraction (0.04 = 4%).
 */
export function riskStats(dates, close, benchAligned, rf = 0.04) {
  if (!close || close.length < 3) return null;
  const r = returns(close);
  const years = r.length / TRADING_DAYS;
  const total = close[close.length - 1] / close[0] - 1;
  const annRet = mean(r) * TRADING_DAYS;
  const vol = std(r) * Math.sqrt(TRADING_DAYS);
  const rfd = rf / TRADING_DAYS;
  const down = Math.sqrt(mean(r.map((x) => Math.min(x - rfd, 0) ** 2))) * Math.sqrt(TRADING_DAYS);
  const q05 = quantile(r, 0.05);
  const tail = r.filter((x) => x <= q05);
  let bi = 0, wi = 0;
  r.forEach((x, i) => { if (x > r[bi]) bi = i; if (x < r[wi]) wi = i; });
  const dd = maxDrawdown(close, dates);
  const bc = benchAligned ? betaCorr(close, benchAligned) : { beta: null, corr: null };
  let benchTotal = null;
  if (benchAligned) {
    const first = benchAligned.find((x) => x != null), last = [...benchAligned].reverse().find((x) => x != null);
    if (first && last) benchTotal = last / first - 1;
  }
  return {
    days: r.length,
    total,
    cagr: years >= 0.25 ? (1 + total) ** (1 / years) - 1 : null,
    vol,
    sharpe: vol ? (annRet - rf) / vol : null,
    sortino: down ? (annRet - rf) / down : null,
    maxDD: dd.value, ddFrom: dd.from, ddTo: dd.to,
    var95: -q05,
    cvar95: tail.length ? -mean(tail) : null,
    best: r[bi], bestDate: dates[bi + 1],
    worst: r[wi], worstDate: dates[wi + 1],
    upDays: r.filter((x) => x > 0).length / r.length,
    beta: bc.beta, corr: bc.corr,
    benchTotal,
    excess: benchTotal == null ? null : total - benchTotal,
  };
}

/** First index whose date is on or after `from` (YYYY-MM-DD). */
export function indexFrom(dates, from) {
  const i = dates.findIndex((d) => d >= from);
  return i < 0 ? dates.length - 1 : i;
}

export function rangeStart(lastDate, range) {
  const d = new Date(lastDate + "T00:00:00Z");
  const m = { "1M": 1, "3M": 3, "6M": 6, "1Y": 12, "2Y": 24, "5Y": 60 }[range];
  if (range === "YTD") return `${d.getUTCFullYear()}-01-01`;
  if (!m) return "0000-00-00";
  d.setUTCMonth(d.getUTCMonth() - m);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- news

export const TONE_SCORE = { Positive: 0.5, Neutral: 0, Negative: -0.5 };

export function headlineKey(title) {
  return (title || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 80);
}

/** Apply the user's tone overrides; an overridden headline scores +0.5 / 0 / -0.5. */
export function applyOverrides(headlines, overrides = {}) {
  return headlines.map((h) => {
    const o = overrides[headlineKey(h.title)];
    if (!o || o === h.tone) return { ...h, edited: false, origTone: h.tone };
    return { ...h, tone: o, sentiment: TONE_SCORE[o], edited: true, origTone: h.tone };
  });
}

/** Same aggregation as the Python tool (3-day half-life), recomputed locally after overrides. */
export function newsSummary(headlines, now = Date.now()) {
  if (!headlines.length) return null;
  let ws = 0, w = 0;
  const topics = {}, days = {};
  for (const h of headlines) {
    const age = (now - Date.parse(h.date + "T12:00:00Z")) / 86400000;
    const wt = 0.5 ** (Math.max(age, 0) / 3);
    ws += h.sentiment * wt; w += wt;
    topics[h.topic] = (topics[h.topic] || 0) + 1;
    (days[h.date] ||= []).push(h.sentiment);
  }
  const n = headlines.length;
  return {
    n,
    weighted: ws / w,
    avg: mean(headlines.map((h) => h.sentiment)),
    pos: headlines.filter((h) => h.tone === "Positive").length / n,
    neg: headlines.filter((h) => h.tone === "Negative").length / n,
    edited: headlines.filter((h) => h.edited).length,
    topics: Object.entries(topics).sort((a, b) => b[1] - a[1]),
    daily: Object.keys(days).sort().map((d) => ({ date: d, avg: mean(days[d]), n: days[d].length })),
  };
}

export const toneLabel = (s) => (s == null ? "—" : s > 0.05 ? "bullish" : s < -0.05 ? "bearish" : "neutral");
