import { AnnaAppRuntime } from "/static/anna-apps/_sdk/latest/index.js";
import * as A from "./analytics.js";
import { lineChart, legend, rangeBar, css, PALETTE } from "./charts.js";

const ids = window.__ANNA_TOOL_IDS__ || {};
const TOOL_ID = ids["equity-research"] || "tool-dev-equity-research";
const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ formatting
const num = (v, d = 2) => (v == null || !isFinite(v) ? "—" : Number(v).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d }));
const pct = (v, d = 1) => (v == null || !isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${num(v, d)}%`);
const fpct = (f, d = 1) => (f == null ? "—" : pct(f * 100, d)); // fraction -> signed %
const upct = (f, d = 1) => (f == null || !isFinite(f) ? "—" : `${num(f * 100, d)}%`); // fraction -> unsigned %
const big = (v) => {
  if (v == null) return "—";
  for (const [div, s] of [[1e12, "T"], [1e9, "B"], [1e6, "M"]]) if (Math.abs(v) >= div) return `${num(v / div)}${s}`;
  return num(v, 0);
};
const cls = (v) => (v == null ? "" : v > 0 ? "pos" : v < 0 ? "neg" : "");
const today = () => new Date().toISOString().slice(0, 10);
const ago = (t) => {
  if (!t) return "never";
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "class") e.className = v;
    else if (k in e && (typeof v !== "string" || k === "value")) e[k] = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c instanceof Node ? c : String(c));
  return e;
}
const status = (t) => { $("status").textContent = t || ""; };

// ------------------------------------------------------------------ storage (Anna storage, falls back to localStorage)
let anna = null;
const mem = {};
const parse = (v) => { try { return JSON.parse(v); } catch { return v; } }; // v0.1 stored raw strings
const store = {
  async get(key, dflt) {
    try {
      if (anna) {
        const r = await anna.storage.get({ key });
        const v = r && typeof r === "object" && "value" in r ? r.value : r;
        if (v == null) return dflt;
        return typeof v === "string" ? parse(v) : v;
      }
      const v = localStorage.getItem("eqw:" + key);
      return v == null ? (key in mem ? mem[key] : dflt) : parse(v);
    } catch { return key in mem ? mem[key] : dflt; }
  },
  async set(key, value) {
    mem[key] = value;
    try {
      if (anna) await anna.storage.set({ key, value: JSON.stringify(value) });
      else localStorage.setItem("eqw:" + key, JSON.stringify(value));
    } catch (e) { console.warn("storage", e); }
  },
};

// ------------------------------------------------------------------ data access (the Python tool only fetches; analysis is local)
async function call(method, args) {
  if (!anna) throw new Error("Open this app inside Anna to fetch new data. Saved data and all tools still work.");
  const out = await anna.tools.invoke({ tool_id: TOOL_ID, method, args });
  const res = out && out.data !== undefined ? out : out?.result ?? out;
  if (res && res.success === false) throw new Error(res.error || `${method} failed`);
  return res.data ?? res;
}

const DEFAULT_SETTINGS = { days: 7, period: "2y", benchmark: "SPY", rf: 4 };
const S = {
  settings: { ...DEFAULT_SETTINGS },
  watchlist: [],
  cache: {},      // ticker -> {market, marketAt, news, newsAt, prices, pricesAt, fund, fundAt}
  notes: {},      // ticker -> {...}
  overrides: {},  // ticker -> {headlineKey: tone}
  view: { name: "list", ticker: null, tab: "overview" },
  ui: { sort: { key: "ticker", dir: 1 }, perfRange: "6M", range: "1Y", sma: { 20: false, 50: true, 200: true }, showBench: true, volWin: 20,
        newsTopic: null, newsTone: "All", newsQ: "", newsSort: "new" },
};

async function loadTicker(t) {
  if (!(t in S.cache)) S.cache[t] = await store.get(`cache:${t}`, {});
  if (!(t in S.notes)) S.notes[t] = await store.get(`notes:${t}`, {});
  if (!(t in S.overrides)) S.overrides[t] = await store.get(`overrides:${t}`, {});
}
const saveCache = (t) => store.set(`cache:${t}`, S.cache[t]);
const saveNotes = (t) => store.set(`notes:${t}`, S.notes[t]);
const saveOverrides = (t) => store.set(`overrides:${t}`, S.overrides[t]);
const saveWatchlist = () => store.set("watchlist", S.watchlist);

async function fetchMarket(t) {
  const d = await call("market_metrics", { ticker: t });
  Object.assign(S.cache[t], { market: d.market, marketAt: Date.now() });
}
async function fetchPrices(t) {
  const d = await call("price_history", { ticker: t, period: S.settings.period, benchmark: S.settings.benchmark });
  const strip = (x) => (x ? { ticker: x.ticker, dates: x.dates, close: x.close } : null);
  Object.assign(S.cache[t], { prices: { ...strip(d), period: d.period, benchmark: strip(d.benchmark) }, pricesAt: Date.now() });
}
async function fetchNews(t) {
  const company = S.cache[t].market?.name || "";
  const d = await call("news_signals", { ticker: t, days: S.settings.days, company });
  Object.assign(S.cache[t], { news: { headlines: d.headlines || [], actions: d.analyst_actions_in_news || [], days: d.days }, newsAt: Date.now() });
}
async function fetchFund(t) {
  const d = await call("fundamentals", { ticker: t });
  Object.assign(S.cache[t], { fund: { quarters: d.quarters || [], ratings: d.ratings || [] }, fundAt: Date.now() });
}

async function refreshTicker(t, parts = ["market", "prices", "news", "fund"]) {
  await loadTicker(t);
  const fns = { market: fetchMarket, prices: fetchPrices, news: fetchNews, fund: fetchFund };
  const errors = [];
  // market first (news search uses the company name), the rest in parallel
  if (parts.includes("market")) await fetchMarket(t).catch((e) => errors.push(`market: ${e.message}`));
  await Promise.all(parts.filter((p) => p !== "market").map((p) => fns[p](t).catch((e) => errors.push(`${p}: ${e.message}`))));
  await saveCache(t);
  return errors;
}

// ------------------------------------------------------------------ derived, locally computed metrics
function priceWindow(t, range) {
  const p = S.cache[t]?.prices;
  if (!p?.dates?.length) return null;
  const start = A.indexFrom(p.dates, A.rangeStart(p.dates[p.dates.length - 1], range));
  const bench = p.benchmark?.dates?.length ? A.alignByDate(p.dates, p.benchmark.dates, p.benchmark.close) : null;
  return { p, start, bench };
}

function statsFor(t, range) {
  const w = priceWindow(t, range);
  if (!w) return null;
  const { p, start, bench } = w;
  return A.riskStats(p.dates.slice(start), p.close.slice(start), bench ? bench.slice(start) : null, S.settings.rf / 100);
}

function newsFor(t) {
  const n = S.cache[t]?.news;
  if (!n) return { list: [], sum: null };
  const list = A.applyOverrides(n.headlines, S.overrides[t]);
  return { list, sum: A.newsSummary(list) };
}

function rowFor(t) {
  const c = S.cache[t] || {}, m = c.market || {};
  const st = statsFor(t, "1Y");
  const ns = newsFor(t).sum;
  const my = Number(S.notes[t]?.myTarget);
  return {
    ticker: t, name: m.name, price: m.price, change: m.change_pct, cap: m.market_cap, fpe: m.forward_pe, peg: m.peg,
    upside: m.target_upside_pct, fromHigh: m.drawdown_from_high_pct, growth: m.revenue_growth_pct, gm: m.gross_margin_pct,
    ret1y: st ? st.total * 100 : null, vol: st ? st.vol * 100 : null, beta: st?.beta ?? null,
    tone: ns ? ns.weighted : null,
    myUpside: my && m.price ? (my / m.price - 1) * 100 : null,
    status: S.notes[t]?.status || "",
    at: Math.max(c.marketAt || 0, c.pricesAt || 0) || null,
  };
}

const COLS = [
  ["ticker", "Ticker"], ["price", "Price"], ["change", "Day"], ["cap", "Mkt cap"], ["fpe", "Fwd P/E"], ["peg", "PEG"],
  ["upside", "Street upside"], ["myUpside", "My upside"], ["fromHigh", "From 52w hi"], ["growth", "Rev growth"], ["gm", "Gross mgn"],
  ["ret1y", "1Y return"], ["vol", "1Y vol"], ["beta", "Beta"], ["tone", "News tone"], ["status", "Status"],
];
const cell = {
  ticker: (r) => h("td", null, h("b", null, r.ticker), r.name ? h("div", { class: "meta" }, r.name) : null),
  price: (r) => h("td", { class: "num" }, num(r.price)),
  change: (r) => h("td", { class: `num ${cls(r.change)}` }, pct(r.change, 2)),
  cap: (r) => h("td", { class: "num" }, big(r.cap)),
  fpe: (r) => h("td", { class: "num" }, num(r.fpe, 1)),
  peg: (r) => h("td", { class: "num" }, num(r.peg, 2)),
  upside: (r) => h("td", { class: `num ${cls(r.upside)}` }, pct(r.upside)),
  myUpside: (r) => h("td", { class: `num ${cls(r.myUpside)}` }, pct(r.myUpside)),
  fromHigh: (r) => h("td", { class: "num" }, pct(r.fromHigh)),
  growth: (r) => h("td", { class: `num ${cls(r.growth)}` }, pct(r.growth)),
  gm: (r) => h("td", { class: "num" }, r.gm == null ? "—" : `${num(r.gm, 1)}%`),
  ret1y: (r) => h("td", { class: `num ${cls(r.ret1y)}` }, pct(r.ret1y)),
  vol: (r) => h("td", { class: "num" }, r.vol == null ? "—" : `${num(r.vol, 1)}%`),
  beta: (r) => h("td", { class: "num" }, num(r.beta, 2)),
  tone: (r) => h("td", { class: `num ${r.tone > 0.05 ? "pos" : r.tone < -0.05 ? "neg" : ""}` }, r.tone == null ? "—" : `${num(r.tone)} ${A.toneLabel(r.tone)}`),
  status: (r) => h("td", { class: "num" }, r.status || "—"),
};

// ------------------------------------------------------------------ views
function setHeader() {
  const v = S.view;
  $("back").hidden = v.name === "list";
  $("title").textContent = v.name === "list" ? "Watchlist" : v.ticker;
}

async function addTicker(raw) {
  const t = raw.trim().toUpperCase().replace(/[^A-Z0-9.\-^=]/g, "");
  if (!t) return;
  if (!S.watchlist.includes(t)) { S.watchlist.push(t); await saveWatchlist(); }
  await loadTicker(t);
  openTicker(t);
  if (!S.cache[t].marketAt && anna) refreshAndRender(t);
}

const busy = new Set();
async function refreshAndRender(t) {
  if (busy.has(t)) return;
  busy.add(t);
  if (S.view.name === "ticker" && S.view.ticker === t) render();
  status(`Fetching ${t}: quote, price history, news and financials… (usually 20–40 seconds)`);
  let errs;
  try { errs = await refreshTicker(t); } finally { busy.delete(t); }
  status(errs.length ? `${t} updated with gaps (${errs.join("; ")})` : `${t} updated.`);
  render();
}

let refreshing = false;
async function refreshAll() {
  if (refreshing) return;
  refreshing = true;
  const total = S.watchlist.length, list = [...S.watchlist], active = new Set();
  let done = 0;
  const failed = [];
  const show = () => status(`Refreshing watchlist… ${done}/${total} done${active.size ? ` · fetching ${[...active].join(", ")}` : ""}`);
  show();
  if (S.view.name === "list") render();
  const worker = async () => {
    while (list.length) {
      const t = list.shift();
      active.add(t); show();
      const errs = await refreshTicker(t, ["market", "prices"]);
      active.delete(t);
      if (errs.length) failed.push(t);
      done++;
      if (S.view.name === "list") render();
      show();
    }
  };
  try { await Promise.all([worker(), worker()]); }
  finally { refreshing = false; }
  status(failed.length ? `Refreshed, with errors for ${failed.join(", ")}.` : "Watchlist refreshed.");
  render();
}

function renderList() {
  const root = $("view");
  const add = h("form", { class: "row", onsubmit: (e) => { e.preventDefault(); addTicker(inp.value); inp.value = ""; } });
  const inp = h("input", { placeholder: "Add ticker, e.g. NVDA, TSM, 2330.TW", autocomplete: "off", style: "flex:1;min-width:160px;text-transform:uppercase" });
  add.append(inp, h("button", { type: "submit" }, "Add"),
    h("button", { type: "button", class: "ghost", disabled: !S.watchlist.length || !anna || refreshing, onclick: refreshAll }, refreshing ? "Refreshing…" : "Refresh all"));
  root.replaceChildren(add);

  if (!S.watchlist.length) {
    root.append(h("div", { class: "card empty", style: "margin-top:14px" },
      h("p", null, h("b", null, "Build a watchlist to compare stocks side by side.")),
      h("p", { class: "muted small" }, "Each ticker gets a price chart with risk statistics, a news workbench where you can correct sentiment, and a research notebook. Everything you add is saved locally and stays usable offline."),
      h("div", { class: "row", style: "justify-content:center" }, ...["NVDA", "TSM", "AAPL", "MSFT", "AMD"].map((t) => h("button", { class: "chip", onclick: () => addTicker(t) }, t)))));
    return;
  }

  const rows = S.watchlist.map(rowFor);
  const { key, dir } = S.ui.sort;
  rows.sort((a, b) => {
    const x = a[key], y = b[key];
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    return (typeof x === "string" ? x.localeCompare(y) : x - y) * dir;
  });
  const head = h("tr", null, ...COLS.map(([k, label]) => h("th", {
    onclick: () => { S.ui.sort = { key: k, dir: S.ui.sort.key === k ? -S.ui.sort.dir : k === "ticker" ? 1 : -1 }; render(); },
  }, label + (key === k ? (dir > 0 ? " ▲" : " ▼") : ""))));
  const body = h("tbody", null, ...rows.map((r) => h("tr", { onclick: () => openTicker(r.ticker) }, ...COLS.map(([k]) => cell[k](r)))));
  root.append(h("h2", null, `Compare · ${rows.length} tickers`),
    h("div", { class: "tablewrap" }, h("table", null, h("thead", null, head), body)),
    h("p", { class: "meta" }, "Click a column to sort, a row to open it. 1Y return, volatility, beta and news tone are computed in this window from saved data."));

  // relative performance
  const withPrices = S.watchlist.filter((t) => S.cache[t]?.prices?.dates?.length);
  root.append(h("h2", null, "Relative performance (rebased to 100)"));
  if (!withPrices.length) { root.append(h("p", { class: "muted small" }, "Refresh the watchlist to load price history.")); return; }
  const seg = h("div", { class: "seg" }, ...["1M", "3M", "6M", "YTD", "1Y", "2Y"].map((r) =>
    h("button", { class: S.ui.perfRange === r ? "on" : "", onclick: () => { S.ui.perfRange = r; render(); } }, r)));
  const host = h("div");
  root.append(seg, host);
  const longest = withPrices.map((t) => S.cache[t].prices).sort((a, b) => b.dates.length - a.dates.length)[0];
  const from = A.rangeStart(longest.dates[longest.dates.length - 1], S.ui.perfRange);
  const dates = longest.dates.slice(A.indexFrom(longest.dates, from));
  const series = withPrices.map((t, i) => {
    const p = S.cache[t].prices;
    const al = A.alignByDate(dates, p.dates, p.close);
    const base = al.find((v) => v != null);
    return { name: t, values: al.map((v) => (v == null || !base ? null : (v / base) * 100)), color: css(PALETTE[i % PALETTE.length]) };
  });
  requestAnimationFrame(() => {
    lineChart(host, { dates, series, height: 220, yFmt: (v) => v.toFixed(0), tipFmt: (v) => v.toFixed(1) });
    host.after(legend(series.map((s) => ({ name: s.name, color: s.color }))));
  });
}

function openTicker(t) {
  S.view = { name: "ticker", ticker: t, tab: S.view.ticker === t ? S.view.tab : "overview" };
  loadTicker(t).then(render);
}

function renderTicker() {
  const t = S.view.ticker, c = S.cache[t] || {}, m = c.market || {};
  const root = $("view");
  const top = h("div", { class: "row" },
    h("div", { class: "grow" }, h("h1", null, m.name ? `${m.name}` : t),
      h("div", { class: "meta" }, m.price != null ? h("span", null, h("b", { style: "font-size:15px;color:var(--fg)" }, num(m.price)), " ", h("span", { class: cls(m.change_pct) }, pct(m.change_pct, 2)), " · ") : null,
        `Quote ${ago(c.marketAt)} · prices ${ago(c.pricesAt)} · news ${ago(c.newsAt)}`)),
    h("button", { disabled: !anna || busy.has(t), onclick: () => refreshAndRender(t) }, busy.has(t) ? "Fetching…" : "Refresh"),
    h("button", { class: "ghost", onclick: async () => {
      if (!confirm(`Remove ${t} from the watchlist? Its saved data and notes are deleted.`)) return;
      S.watchlist = S.watchlist.filter((x) => x !== t); await saveWatchlist();
      S.cache[t] = {}; S.notes[t] = {}; S.overrides[t] = {};
      await Promise.all([saveCache(t), saveNotes(t), saveOverrides(t)]);
      S.view = { name: "list" }; render();
    } }, "Remove"));
  const tabs = h("div", { class: "tabs" }, ...[["overview", "Overview"], ["chart", "Chart & risk"], ["news", "News"], ["notes", "Notes"]].map(([k, l]) =>
    h("button", { class: S.view.tab === k ? "on" : "", onclick: () => { S.view.tab = k; render(); } }, l)));
  const body = h("div");
  root.replaceChildren(top, tabs, body);
  if (!c.marketAt && !c.pricesAt && !c.newsAt) {
    body.append(h("p", { class: "muted" }, anna ? "No data saved yet. Press Refresh to fetch it." : "No data saved for this ticker yet. Open the app inside Anna to fetch it."));
  }
  ({ overview: tabOverview, chart: tabChart, news: tabNews, notes: tabNotes })[S.view.tab](t, body);
  body.append(h("p", { class: "disc" }, "Research aid built from public news feeds and market data. Sentiment is keyword-based. Not investment advice."));
}

function kpi(label, value, sub, subCls) {
  return h("div", { class: "k" }, h("span", null, label), h("b", null, value), sub ? h("span", { class: subCls || "" }, sub) : null);
}

function tabOverview(t, body) {
  const c = S.cache[t], m = c.market || {}, st = statsFor(t, "1Y"), ns = newsFor(t).sum;
  if (c.market) {
    body.append(h("div", { class: "kpis" },
      kpi("Market cap", big(m.market_cap)),
      kpi("Forward P/E", num(m.forward_pe, 1), `trailing ${num(m.trailing_pe, 1)}`),
      kpi("PEG", num(m.peg, 2), `P/S ${num(m.price_to_sales, 1)}`),
      kpi("EV / EBITDA", num(m.ev_to_ebitda, 1)),
      kpi("Revenue growth", pct(m.revenue_growth_pct), null),
      kpi("Margins", m.gross_margin_pct == null ? "—" : `${num(m.gross_margin_pct, 1)}%`, `operating ${m.operating_margin_pct == null ? "—" : num(m.operating_margin_pct, 1) + "%"}`),
      kpi("Free cash flow", big(m.free_cash_flow)),
      kpi("Consensus", (m.recommendation || "—").replace("_", " "), m.analyst_count ? `${m.analyst_count} analysts` : null),
      kpi("1Y return", st ? fpct(st.total) : "—", st ? `vol ${upct(st.vol)}` : null, st ? cls(st.total) : ""),
      kpi("Max drawdown 1Y", st ? fpct(st.maxDD) : "—", m.drawdown_from_high_pct != null ? `now ${pct(m.drawdown_from_high_pct)} from high` : null),
      kpi("News tone", ns ? num(ns.weighted) : "—", ns ? `${A.toneLabel(ns.weighted)}${ns.edited ? ` · ${ns.edited} edited` : ""}` : null, ns ? cls(ns.weighted > 0.05 ? 1 : ns.weighted < -0.05 ? -1 : 0) : ""),
      kpi("Short interest", m.short_pct_float == null ? "—" : `${num(m.short_pct_float, 1)}%`, m.dividend_yield_pct ? `div yield ${num(m.dividend_yield_pct, 2)}%` : null)));

    const my = Number(S.notes[t]?.myTarget) || null;
    if (m.target_low != null || my) {
      body.append(h("h2", null, "Price vs targets"));
      const host = h("div", { class: "rangebar" });
      body.append(host);
      requestAnimationFrame(() => rangeBar(host, { low: m.target_low, high: m.target_high, marks: [
        { value: m.target_low, label: `low ${num(m.target_low, 0)}`, color: css("--line"), below: true },
        { value: m.target_high, label: `high ${num(m.target_high, 0)}`, color: css("--line"), below: true },
        { value: m.target_mean, label: `street ${num(m.target_mean, 0)}`, color: css("--c2") },
        { value: m.price, label: `price ${num(m.price, 0)}`, color: css("--fg"), below: true },
        { value: my, label: `mine ${num(my, 0)}`, color: css("--accent") },
      ] }));
    }
  }

  const f = c.fund;
  if (f?.quarters?.length) {
    body.append(h("h2", null, "Quarterly results"));
    const q = f.quarters.slice(-8);
    const keys = [["Total Revenue", "Revenue", big], ["Gross Profit", "Gross profit", big], ["Net Income", "Net income", big],
      ["Diluted EPS", "EPS", (v) => num(v)], ["Gross Margin %", "Gross margin", (v) => (v == null ? "—" : `${num(v, 1)}%`)], ["Revenue YoY %", "Revenue YoY", (v) => pct(v)]];
    body.append(h("div", { class: "tablewrap" }, h("table", null,
      h("thead", null, h("tr", null, h("th", null, ""), ...q.map((r) => h("th", null, r.quarter.slice(0, 7))))),
      h("tbody", null, ...keys.filter(([k]) => q.some((r) => r[k] != null)).map(([k, label, fmt]) =>
        h("tr", { style: "cursor:default" }, h("td", null, label), ...q.map((r) => h("td", { class: "num" }, fmt(r[k])))))))));
    const host = h("div");
    body.append(h("h2", null, "Quarterly revenue"), host);
    requestAnimationFrame(() => {
      lineChart(host, { dates: q.map((r) => r.quarter.slice(0, 7)), series: [{ name: "Revenue", values: q.map((r) => r["Total Revenue"] ?? null), color: css("--c2") }], height: 140, yFmt: big, bars: true, zero: true });
    });
  }
  if (f?.ratings?.length) {
    body.append(h("h2", null, "Analyst ratings (count by month)"));
    const labels = { "0m": "this month", "-1m": "1 mo ago", "-2m": "2 mo ago", "-3m": "3 mo ago" };
    body.append(h("div", { class: "tablewrap" }, h("table", null,
      h("thead", null, h("tr", null, ...["Period", "Strong buy", "Buy", "Hold", "Sell", "Strong sell", "Bull share"].map((x) => h("th", null, x)))),
      h("tbody", null, ...f.ratings.map((r) => {
        const tot = ["strongBuy", "buy", "hold", "sell", "strongSell"].reduce((s, k) => s + (r[k] || 0), 0);
        return h("tr", { style: "cursor:default" }, h("td", null, labels[r.period] || r.period),
          ...["strongBuy", "buy", "hold", "sell", "strongSell"].map((k) => h("td", { class: "num" }, r[k] ?? "—")),
          h("td", { class: "num" }, tot ? `${num(((r.strongBuy || 0) + (r.buy || 0)) / tot * 100, 0)}%` : "—"));
      })))));
  }
}

function tabChart(t, body) {
  const w = priceWindow(t, S.ui.range);
  if (!w) { body.append(h("p", { class: "muted" }, "No price history saved yet.")); return; }
  const { p, start, bench } = w;
  const ui = S.ui;
  const controls = h("div", { class: "row", style: "justify-content:space-between" },
    h("div", { class: "seg" }, ...["1M", "3M", "6M", "YTD", "1Y", "2Y", "5Y"].map((r) => h("button", { class: ui.range === r ? "on" : "", onclick: () => { ui.range = r; render(); } }, r))),
    h("div", { class: "seg" }, ...[20, 50, 200].map((n) => h("button", { class: ui.sma[n] ? "on" : "", onclick: () => { ui.sma[n] = !ui.sma[n]; render(); } }, `SMA ${n}`)),
      bench ? h("button", { class: ui.showBench ? "on" : "", onclick: () => { ui.showBench = !ui.showBench; render(); } }, p.benchmark.ticker) : null));
  const dates = p.dates.slice(start), close = p.close.slice(start);
  const series = [{ name: t, values: close, color: css("--fg"), width: 1.8 }];
  const lg = [{ name: t, color: css("--fg") }];
  const smaColors = { 20: "--c5", 50: "--c2", 200: "--accent" };
  for (const n of [20, 50, 200]) if (ui.sma[n]) {
    series.push({ name: `SMA${n}`, values: A.sma(p.close, n).slice(start), color: css(smaColors[n]), width: 1.2 });
    lg.push({ name: `SMA ${n}`, color: css(smaColors[n]) });
  }
  if (bench && ui.showBench) {
    const b = bench.slice(start), b0 = b.find((x) => x != null);
    series.push({ name: p.benchmark.ticker, values: b.map((x) => (x == null || !b0 ? null : (x / b0) * close[0])), color: css("--c6"), dash: "4 3", width: 1.2 });
    lg.push({ name: `${p.benchmark.ticker} (rebased)`, color: css("--c6") });
  }
  const main = h("div"), ddHost = h("div"), volHost = h("div");
  body.append(controls, main, legend(lg));
  const st = A.riskStats(dates, close, bench ? bench.slice(start) : null, S.settings.rf / 100);
  const stat = (label, v, sub) => h("div", null, h("span", null, label), h("b", null, v, sub ? h("small", null, sub) : null));
  body.append(h("h2", null, `Return & risk · ${dates[0]} to ${dates[dates.length - 1]}`),
    st ? h("div", { class: "stats" },
      stat("Total return", fpct(st.total)), stat("Annualized (CAGR)", fpct(st.cagr)),
      stat(`vs ${p.benchmark?.ticker || "benchmark"}`, fpct(st.excess)), stat("Volatility (ann.)", upct(st.vol)),
      stat(`Sharpe (rf ${S.settings.rf}%)`, num(st.sharpe)), stat("Sortino", num(st.sortino)),
      stat("Max drawdown", fpct(st.maxDD), st.ddFrom ? `${st.ddFrom} → ${st.ddTo}` : null),
      stat("1-day VaR 95%", upct(st.var95)), stat("1-day CVaR 95%", upct(st.cvar95)),
      stat(`Beta vs ${p.benchmark?.ticker || "—"}`, num(st.beta)), stat("Correlation", num(st.corr)),
      stat("Best day", fpct(st.best), st.bestDate), stat("Worst day", fpct(st.worst), st.worstDate),
      stat("Up days", `${num(st.upDays * 100, 0)}%`), stat("RSI (14) now", num(A.rsi(p.close), 0))) : h("p", { class: "muted" }, "Range too short."),
    h("p", { class: "meta" }, "Historical VaR/CVaR from daily returns in the selected range. Change the risk-free rate in Settings."),
    h("h2", null, "Drawdown from peak"), ddHost,
    h("div", { class: "row", style: "justify-content:space-between;margin-top:22px" }, h("h2", { style: "margin:0" }, "Rolling volatility (annualized)"),
      h("div", { class: "seg" }, ...[20, 60, 120].map((n) => h("button", { class: ui.volWin === n ? "on" : "", onclick: () => { ui.volWin = n; render(); } }, `${n}d`)))),
    volHost);
  requestAnimationFrame(() => {
    lineChart(main, { dates, series, height: 240, yFmt: (v) => num(v, v >= 1000 ? 0 : 2) });
    lineChart(ddHost, { dates, series: [{ name: "DD", values: A.drawdownSeries(close).map((x) => x * 100), color: css("--neg"), area: true }], height: 110, zero: true, yFmt: (v) => `${v.toFixed(0)}%`, tipFmt: (v) => `${v.toFixed(1)}%` });
    lineChart(volHost, { dates, series: [{ name: "vol", values: A.rollingVol(p.close, ui.volWin).slice(start).map((x) => (x == null ? null : x * 100)), color: css("--c3") }], height: 110, yFmt: (v) => `${v.toFixed(0)}%`, tipFmt: (v) => `${v.toFixed(1)}%` });
  });
}

function tabNews(t, body) {
  const n = S.cache[t]?.news;
  if (!n) { body.append(h("p", { class: "muted" }, "No headlines saved yet.")); return; }
  const { list, sum } = newsFor(t);
  const ui = S.ui;
  if (sum) {
    body.append(h("div", { class: "kpis" },
      kpi("Weighted tone", num(sum.weighted), `${A.toneLabel(sum.weighted)} · 3-day half-life`, sum.weighted > 0.05 ? "pos" : sum.weighted < -0.05 ? "neg" : ""),
      kpi("Headlines", String(sum.n), `last ${n.days || S.settings.days} days`),
      kpi("Positive / negative", `${num(sum.pos * 100, 0)}% / ${num(sum.neg * 100, 0)}%`),
      kpi("Your corrections", String(sum.edited), sum.edited ? h("button", { class: "link", onclick: async () => { S.overrides[t] = {}; await saveOverrides(t); render(); } }, "reset all") : "click a tone tag to fix it")));
    const host = h("div");
    body.append(h("h2", null, "Daily average tone"), host);
    requestAnimationFrame(() => lineChart(host, { dates: sum.daily.map((d) => d.date), series: [{ name: "tone", values: sum.daily.map((d) => d.avg), colorFn: (v) => (v >= 0 ? css("--pos") : css("--neg")) }], height: 110, bars: true, zero: true, yFmt: (v) => v.toFixed(2) }));
  }

  // filters
  body.append(h("h2", null, "Headlines"),
    h("div", { class: "row" },
      h("input", { placeholder: "Search headlines", value: ui.newsQ, style: "flex:1;min-width:140px", oninput: (e) => { ui.newsQ = e.target.value; drawList(); } }),
      h("select", { onchange: (e) => { ui.newsTone = e.target.value; drawList(); } }, ...["All", "Positive", "Neutral", "Negative"].map((x) => h("option", { value: x, selected: ui.newsTone === x }, x === "All" ? "All tones" : x))),
      h("select", { onchange: (e) => { ui.newsSort = e.target.value; drawList(); } }, ...[["new", "Newest"], ["pos", "Most positive"], ["neg", "Most negative"]].map(([v, l]) => h("option", { value: v, selected: ui.newsSort === v }, l)))),
    h("div", { class: "row", style: "margin-top:8px" }, ...(sum?.topics || []).map(([topic, k]) =>
      h("button", { class: `chip ${ui.newsTopic === topic ? "on" : ""}`, onclick: () => { ui.newsTopic = ui.newsTopic === topic ? null : topic; render(); } }, `${topic} ${k}`))));
  const ul = h("ul", { class: "news" });
  const count = h("p", { class: "meta" });
  body.append(count, ul);

  function drawList() {
    let rows = list.filter((x) => (!ui.newsTopic || x.topic === ui.newsTopic) && (ui.newsTone === "All" || x.tone === ui.newsTone)
      && (!ui.newsQ || x.title.toLowerCase().includes(ui.newsQ.toLowerCase())));
    if (ui.newsSort === "pos") rows = [...rows].sort((a, b) => b.sentiment - a.sentiment);
    if (ui.newsSort === "neg") rows = [...rows].sort((a, b) => a.sentiment - b.sentiment);
    count.textContent = `${rows.length} of ${list.length} headlines`;
    ul.replaceChildren(...rows.map((x) => {
      const a = h("a", null, x.title);
      if (/^https?:\/\//.test(x.url || "")) Object.assign(a, { href: x.url, target: "_blank", rel: "noopener" });
      const next = { Positive: "Neutral", Neutral: "Negative", Negative: "Positive" }[x.tone];
      const tag = h("button", { class: `tone ${x.tone} ${x.edited ? "edited" : ""}`, title: x.edited ? `Model said ${x.origTone}. Click to change.` : `Model score ${num(x.sentiment)}. Click to correct.`,
        onclick: async () => {
          const k = A.headlineKey(x.title);
          if (next === x.origTone) delete S.overrides[t][k]; else S.overrides[t][k] = next;
          await saveOverrides(t); render();
        } }, x.edited ? `${x.tone} (edited)` : x.tone);
      return h("li", null, a, h("div", { class: "meta row", style: "gap:6px" }, `${x.date} · ${x.source} · ${x.topic}`, tag));
    }));
  }
  drawList();

  if (n.actions?.length) {
    body.append(h("h2", null, "Analyst actions found in headlines"),
      h("div", { class: "tablewrap" }, h("table", null,
        h("thead", null, h("tr", null, ...["Date", "Broker", "Action", "Target", "Prior"].map((x) => h("th", null, x)))),
        h("tbody", null, ...n.actions.map((a) => h("tr", { style: "cursor:default", title: a.headline },
          h("td", null, a.date), h("td", { class: "num" }, a.broker || "—"), h("td", { class: "num" }, a.action || "—"),
          h("td", { class: "num" }, num(a.price_target, 0)), h("td", { class: "num" }, num(a.prior_target, 0))))))));
  }
}

let noteTimer = null;
function tabNotes(t, body) {
  const N = (S.notes[t] ||= {});
  const m = S.cache[t]?.market || {};
  const save = () => { N.updated = Date.now(); clearTimeout(noteTimer); noteTimer = setTimeout(() => { saveNotes(t); saved.textContent = "Saved"; }, 400); saved.textContent = "Saving…"; };
  const saved = h("span", { class: "meta" }, N.updated ? `Saved · ${ago(N.updated)}` : "");
  const area = (k, label, ph) => [h("label", { class: "f" }, label), h("textarea", { placeholder: ph, value: N[k] || "", oninput: (e) => { N[k] = e.target.value; save(); } })];
  const my = Number(N.myTarget) || null;
  const upside = h("div", { class: "meta" }, my && m.price ? `${pct((my / m.price - 1) * 100)} vs current price${m.target_mean ? ` · street mean ${num(m.target_mean)}` : ""}` : "Set a target to track your own upside in the watchlist.");
  body.append(
    h("div", { class: "grid2" },
      h("div", null, h("label", { class: "f" }, "My price target"),
        h("input", { type: "number", step: "0.01", value: N.myTarget || "", style: "width:100%", oninput: (e) => { N.myTarget = e.target.value; save();
          const v = Number(e.target.value); upside.textContent = v && m.price ? `${pct((v / m.price - 1) * 100)} vs current price` : ""; } }), upside),
      h("div", null, h("label", { class: "f" }, "Status"),
        h("select", { style: "width:100%", onchange: (e) => { N.status = e.target.value; save(); } }, ...["", "Watching", "Researching", "Own", "Passed"].map((x) => h("option", { value: x, selected: (N.status || "") === x }, x || "—"))),
        h("label", { class: "f" }, "Conviction"),
        h("select", { style: "width:100%", onchange: (e) => { N.conviction = e.target.value; save(); } }, ...["", "1", "2", "3", "4", "5"].map((x) => h("option", { value: x, selected: (N.conviction || "") === x }, x ? `${x} / 5` : "—"))))),
    ...area("thesis", "Thesis", "Why this could work. What has to be true?"),
    ...area("catalysts", "Catalysts", "Earnings dates, product launches, policy decisions…"),
    ...area("risks", "Risks and what would change my mind", "Valuation, competition, export controls…"),
    h("div", { class: "row", style: "margin-top:6px" }, saved));

  const entry = h("input", { placeholder: "Add a dated journal entry (the current price is stamped on it)", style: "flex:1;min-width:160px" });
  const addEntry = async () => {
    if (!entry.value.trim()) return;
    (N.journal ||= []).unshift({ date: today(), price: m.price ?? null, text: entry.value.trim() });
    entry.value = ""; N.updated = Date.now(); await saveNotes(t); render();
  };
  body.append(h("h2", null, "Journal"),
    h("form", { class: "row", onsubmit: (e) => { e.preventDefault(); addEntry(); } }, entry, h("button", { type: "submit" }, "Add")),
    h("ul", { class: "journal" }, ...(N.journal || []).map((j, i) => h("li", null,
      h("div", { class: "meta" }, `${j.date}${j.price != null ? ` · price ${num(j.price)}` : ""}${j.price && m.price ? ` · since then ${pct((m.price / j.price - 1) * 100)}` : ""} · `,
        h("button", { class: "link", onclick: async () => { N.journal.splice(i, 1); await saveNotes(t); render(); } }, "delete")),
      j.text))));
}

// ------------------------------------------------------------------ export / import (local, no network)
function csv(rows) {
  const q = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return rows.map((r) => r.map(q).join(",")).join("\n");
}

function reportMd(t) {
  const c = S.cache[t] || {}, m = c.market || {}, N = S.notes[t] || {};
  const st = statsFor(t, S.ui.range), { list, sum } = newsFor(t);
  const L = [`# ${m.name || t} (${t}) research note`, `_${today()} · Equity Research Workbench_`, ""];
  L.push("## Snapshot",
    `- Price ${num(m.price)} (${pct(m.change_pct, 2)} on the day), market cap ${big(m.market_cap)}`,
    `- Forward P/E ${num(m.forward_pe, 1)}, PEG ${num(m.peg)}, EV/EBITDA ${num(m.ev_to_ebitda, 1)}`,
    `- Revenue growth ${pct(m.revenue_growth_pct)}, gross margin ${num(m.gross_margin_pct, 1)}%`,
    `- Street mean target ${num(m.target_mean)} (${pct(m.target_upside_pct)}), ${m.analyst_count ?? "—"} analysts, consensus ${m.recommendation || "—"}`,
    N.myTarget ? `- My target ${num(Number(N.myTarget))} (${m.price ? pct((N.myTarget / m.price - 1) * 100) : "—"}), conviction ${N.conviction || "—"}/5, status ${N.status || "—"}` : "", "");
  if (st) L.push(`## Return & risk (${S.ui.range})`,
    `- Total return ${fpct(st.total)}, CAGR ${fpct(st.cagr)}, excess vs benchmark ${fpct(st.excess)}`,
    `- Volatility ${upct(st.vol)}, Sharpe ${num(st.sharpe)}, Sortino ${num(st.sortino)}`,
    `- Max drawdown ${fpct(st.maxDD)} (${st.ddFrom} to ${st.ddTo}), 1-day VaR95 ${upct(st.var95)}, CVaR95 ${upct(st.cvar95)}`,
    `- Beta ${num(st.beta)}, correlation ${num(st.corr)}`, "");
  if (sum) {
    L.push("## News", `- ${sum.n} headlines, weighted tone ${num(sum.weighted)} (${A.toneLabel(sum.weighted)}), ${sum.edited} corrected by me`,
      `- Topics: ${sum.topics.map(([k, v]) => `${k} ${v}`).join(", ")}`, "");
    list.slice(0, 15).forEach((x) => L.push(`- ${x.date} [${x.tone}${x.edited ? "*" : ""}] [${x.title}](${x.url}) (${x.source})`));
    L.push("");
  }
  for (const [k, label] of [["thesis", "Thesis"], ["catalysts", "Catalysts"], ["risks", "Risks"]]) if (N[k]) L.push(`## ${label}`, N[k], "");
  if (N.journal?.length) { L.push("## Journal"); N.journal.forEach((j) => L.push(`- ${j.date}${j.price != null ? ` @ ${num(j.price)}` : ""}: ${j.text}`)); L.push(""); }
  L.push("_Research aid, not investment advice._");
  return L.filter((x) => x !== undefined).join("\n");
}

function download(name, text, type) {
  try {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = h("a", { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch (e) { status(`Download blocked here: use Copy instead (${e.message}).`); }
}

function showExport(name, text, type) {
  const ta = h("textarea", { readOnly: true, value: text });
  modal(h("div", { class: "sheet" }, h("div", { class: "row" }, h("b", { class: "grow" }, name), h("button", { class: "ghost", onclick: closeModal }, "Close")),
    h("p", { class: "meta" }, "Generated in this window from your saved data."), ta,
    h("div", { class: "row", style: "margin-top:10px" },
      h("button", { onclick: () => download(name, text, type) }, "Download"),
      h("button", { class: "ghost", onclick: async () => { try { await navigator.clipboard.writeText(text); status("Copied."); } catch { ta.select(); document.execCommand("copy"); status("Copied."); } } }, "Copy"))));
}

function exportMenu() {
  const t = S.view.name === "ticker" ? S.view.ticker : null;
  const items = [];
  if (t) {
    items.push([`${t} research note (.md)`, () => showExport(`${t}-research-${today()}.md`, reportMd(t), "text/markdown")]);
    const { list } = newsFor(t);
    if (list.length) items.push([`${t} headlines (.csv)`, () => showExport(`${t}-headlines-${today()}.csv`,
      csv([["date", "source", "topic", "tone", "edited", "model_tone", "sentiment", "title", "url"], ...list.map((x) => [x.date, x.source, x.topic, x.tone, x.edited, x.origTone, x.sentiment, x.title, x.url])]), "text/csv")]);
    const p = S.cache[t]?.prices;
    if (p?.dates?.length) items.push([`${t} prices with SMA and drawdown (.csv)`, () => {
      const s50 = A.sma(p.close, 50), s200 = A.sma(p.close, 200), dd = A.drawdownSeries(p.close);
      const b = p.benchmark ? A.alignByDate(p.dates, p.benchmark.dates, p.benchmark.close) : [];
      showExport(`${t}-prices-${today()}.csv`, csv([["date", "close", "sma50", "sma200", "drawdown", p.benchmark?.ticker || "benchmark"],
        ...p.dates.map((d, i) => [d, p.close[i], s50[i]?.toFixed(4), s200[i]?.toFixed(4), dd[i].toFixed(5), b[i] ?? ""])]), "text/csv");
    }]);
  }
  items.push(["Watchlist comparison (.csv)", () => {
    const rows = S.watchlist.map(rowFor);
    showExport(`watchlist-${today()}.csv`, csv([COLS.map((c) => c[1]), ...rows.map((r) => COLS.map(([k]) => (typeof r[k] === "number" ? +r[k].toFixed(4) : r[k] ?? "")))]), "text/csv");
  }]);
  items.push(["Back up everything (.json)", async () => {
    for (const x of S.watchlist) await loadTicker(x);
    const data = { app: "equity-research-workbench", version: 2, exported: new Date().toISOString(), settings: S.settings, watchlist: S.watchlist,
      tickers: Object.fromEntries(S.watchlist.map((x) => [x, { notes: S.notes[x], overrides: S.overrides[x], cache: S.cache[x] }])) };
    showExport(`equity-workbench-backup-${today()}.json`, JSON.stringify(data), "application/json");
  }]);
  items.push(["Restore from backup…", () => {
    const f = h("input", { type: "file", accept: ".json,application/json", onchange: async () => {
      try {
        const d = JSON.parse(await f.files[0].text());
        if (d.app !== "equity-research-workbench") throw new Error("not a Workbench backup");
        S.settings = { ...DEFAULT_SETTINGS, ...d.settings }; await store.set("settings", S.settings);
        for (const x of d.watchlist || []) {
          if (!S.watchlist.includes(x)) S.watchlist.push(x);
          const v = d.tickers?.[x] || {};
          S.notes[x] = v.notes || {}; S.overrides[x] = v.overrides || {}; S.cache[x] = v.cache || {};
          await Promise.all([saveNotes(x), saveOverrides(x), saveCache(x)]);
        }
        await saveWatchlist(); closeModal(); status(`Restored ${d.watchlist?.length || 0} tickers.`); render();
      } catch (e) { status(`Restore failed: ${e.message}`); }
    } });
    f.click();
  }]);
  modal(h("div", { class: "sheet menu" }, h("div", { class: "row" }, h("b", { class: "grow" }, "Export"), h("button", { class: "ghost", onclick: closeModal }, "Close")),
    ...items.map(([l, fn]) => h("button", { class: "ghost", onclick: fn }, l))));
}

function settingsSheet() {
  const s = { ...S.settings };
  const field = (label, input) => [h("label", { class: "f" }, label), input];
  modal(h("form", { class: "sheet", onsubmit: async (e) => {
    e.preventDefault();
    const periodChanged = s.period !== S.settings.period || s.benchmark !== S.settings.benchmark;
    S.settings = s; await store.set("settings", s); closeModal();
    status(periodChanged ? "Saved. Refresh a ticker to fetch history with the new period or benchmark." : "Settings saved.");
    render();
  } },
    h("div", { class: "row" }, h("b", { class: "grow" }, "Settings"), h("button", { type: "button", class: "ghost", onclick: closeModal }, "Close")),
    ...field("News lookback", h("select", { onchange: (e) => (s.days = +e.target.value) }, ...[3, 7, 14, 30].map((d) => h("option", { value: d, selected: s.days === d }, `${d} days`)))),
    ...field("Price history to fetch", h("select", { onchange: (e) => (s.period = e.target.value) }, ...["6mo", "1y", "2y", "5y"].map((d) => h("option", { value: d, selected: s.period === d }, d)))),
    ...field("Benchmark for beta and relative return", h("input", { value: s.benchmark, oninput: (e) => (s.benchmark = e.target.value.toUpperCase().trim()) })),
    ...field("Risk-free rate for Sharpe / Sortino (%)", h("input", { type: "number", step: "0.1", value: s.rf, oninput: (e) => (s.rf = Number(e.target.value) || 0) })),
    h("div", { class: "row", style: "margin-top:14px" }, h("button", { type: "submit" }, "Save"))));
}

function modal(content) { const m = $("modal"); m.replaceChildren(content); m.hidden = false; }
function closeModal() { $("modal").hidden = true; $("modal").replaceChildren(); }

// ------------------------------------------------------------------ boot
let lastView = "";
function render() {
  const key = `${S.view.name}:${S.view.ticker || ""}`;
  if (key !== lastView && lastView) status("");
  lastView = key;
  setHeader();
  if (S.view.name === "ticker") renderTicker(); else renderList();
}

async function main() {
  try {
    anna = await AnnaAppRuntime.connect();
    await anna.window.set_title({ title: "Equity Research Workbench" });
  } catch {
    anna = null;
    status("Preview mode: saved data and all tools work; fetching new data needs Anna.");
  }
  $("view").replaceChildren(h("p", { class: "muted small" }, "Loading your watchlist…"));
  S.settings = { ...DEFAULT_SETTINGS, ...(await store.get("settings", {})) };
  S.watchlist = await store.get("watchlist", []);
  // migrate v0.1 single-ticker state
  const last = await store.get("last_ticker", null);
  if (!S.watchlist.length && typeof last === "string" && last) { S.watchlist = [last]; await saveWatchlist(); }
  await Promise.all(S.watchlist.map(loadTicker));

  $("back").onclick = () => { S.view = { name: "list" }; render(); };
  $("exportBtn").onclick = exportMenu;
  $("settingsBtn").onclick = settingsSheet;
  $("modal").addEventListener("click", (e) => { if (e.target.id === "modal") closeModal(); });
  let rt; window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(render, 150); });
  render();
}

main();
