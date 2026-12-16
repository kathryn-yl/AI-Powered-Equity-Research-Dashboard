// Tiny dependency-free SVG charts with hover readout.

const NS = "http://www.w3.org/2000/svg";
export const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
export const PALETTE = ["--accent", "--c2", "--c3", "--c4", "--c5", "--c6"];

function s(tag, attrs = {}) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

function niceTicks(min, max, n = 4) {
  if (!(isFinite(min) && isFinite(max))) return [];
  if (min === max) { min -= 1; max += 1; }
  const step0 = (max - min) / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((x) => x >= step0);
  const out = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

/**
 * lineChart(host, {dates, series:[{name, values, color, width, dash, area}], height, yFmt, zero, tipFmt})
 * values may contain nulls (gaps).
 */
export function lineChart(host, opt) {
  const { dates, series, height = 200, yFmt = (v) => v.toFixed(2), zero = false, bars = false } = opt;
  host.replaceChildren();
  host.classList.add("chart");
  const W = Math.max(host.clientWidth || 520, 280), H = height;
  const pad = { l: 8, r: 52, t: 8, b: 20 };
  const all = series.flatMap((x) => x.values.filter((v) => v != null && isFinite(v)));
  if (!all.length || dates.length < (bars ? 1 : 2)) {
    host.append(Object.assign(document.createElement("p"), { className: "muted small", textContent: "Not enough data to chart." }));
    return;
  }
  let lo = Math.min(...all), hi = Math.max(...all);
  if (zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  const span = hi - lo || Math.abs(hi) || 1;
  lo -= span * 0.05; hi += span * 0.05;
  const n = dates.length;
  const band = (W - pad.l - pad.r) / n;
  const x = bars ? (i) => pad.l + (i + 0.5) * band : (i) => pad.l + (i / (n - 1)) * (W - pad.l - pad.r);
  const y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);

  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, height: H, role: "img" });
  const line = css("--line"), muted = css("--muted");
  for (const t of niceTicks(lo, hi)) {
    svg.append(s("line", { x1: pad.l, x2: W - pad.r, y1: y(t), y2: y(t), stroke: line, "stroke-width": 1 }));
    const lab = s("text", { x: W - pad.r + 6, y: y(t) + 4, fill: muted, "font-size": 10 });
    lab.textContent = yFmt(t);
    svg.append(lab);
  }
  // x labels: first, middle, last
  for (const i of [0, Math.floor((n - 1) / 2), n - 1]) {
    const lab = s("text", { x: x(i), y: H - 4, fill: muted, "font-size": 10, "text-anchor": i === 0 ? "start" : i === n - 1 ? "end" : "middle" });
    lab.textContent = dates[i];
    svg.append(lab);
  }
  if (zero && lo < 0 && hi > 0) svg.append(s("line", { x1: pad.l, x2: W - pad.r, y1: y(0), y2: y(0), stroke: muted, "stroke-width": 1 }));

  series.forEach((ser, si) => {
    const color = ser.color || css(PALETTE[si % PALETTE.length]);
    if (bars) {
      const bw = Math.max(1, Math.min(band * 0.7, 48));
      ser.values.forEach((v, i) => {
        if (v == null) return;
        const c = ser.colorFn ? ser.colorFn(v) : color;
        svg.append(s("rect", { x: x(i) - bw / 2, y: Math.min(y(v), y(0)), width: bw, height: Math.max(1, Math.abs(y(v) - y(0))), fill: c, rx: 1 }));
      });
      return;
    }
    let d = "", open = false;
    ser.values.forEach((v, i) => {
      if (v == null || !isFinite(v)) { open = false; return; }
      d += `${open ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      open = true;
    });
    if (ser.area) {
      const base = y(Math.max(lo, Math.min(0, hi)));
      const first = ser.values.findIndex((v) => v != null), last = ser.values.length - 1;
      svg.append(s("path", { d: `${d}L${x(last)},${base}L${x(first)},${base}Z`, fill: color, opacity: 0.15 }));
    }
    svg.append(s("path", { d, fill: "none", stroke: color, "stroke-width": ser.width || 1.6, "stroke-dasharray": ser.dash || "", "stroke-linejoin": "round" }));
  });

  // hover
  const guide = s("line", { y1: pad.t, y2: H - pad.b, stroke: muted, "stroke-width": 1, visibility: "hidden" });
  svg.append(guide);
  const tip = document.createElement("div");
  tip.className = "tip"; tip.hidden = true;
  host.append(svg, tip);
  const fmt = opt.tipFmt || yFmt;
  svg.addEventListener("mousemove", (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    const f = (px - pad.l) / (W - pad.l - pad.r);
    const i = Math.max(0, Math.min(n - 1, bars ? Math.floor(f * n) : Math.round(f * (n - 1))));
    guide.setAttribute("x1", x(i)); guide.setAttribute("x2", x(i)); guide.setAttribute("visibility", "visible");
    const parts = series.map((ser) => (ser.values[i] == null ? null : `${ser.name ? ser.name + " " : ""}${fmt(ser.values[i])}`)).filter(Boolean);
    tip.textContent = `${dates[i]}  ${parts.join(" · ")}`;
    const frac = x(i) / W;
    tip.style.left = `${frac * 100}%`;
    tip.style.transform = `translate(${frac < 0.25 ? "0" : frac > 0.75 ? "-100%" : "-50%"}, 0)`;
    tip.hidden = false;
  });
  svg.addEventListener("mouseleave", () => { tip.hidden = true; guide.setAttribute("visibility", "hidden"); });
}

export function legend(items) {
  const d = document.createElement("div");
  d.className = "legend";
  items.forEach(({ name, color }) => {
    const sp = document.createElement("span");
    const i = document.createElement("i");
    i.style.background = color;
    sp.append(i, name);
    d.append(sp);
  });
  return d;
}

/** Horizontal low–high range with markers (analyst targets vs price). */
export function rangeBar(host, { low, high, marks }) {
  host.replaceChildren();
  const W = Math.max(host.clientWidth || 400, 240), H = 40;
  const vals = [low, high, ...marks.map((m) => m.value)].filter((v) => v != null);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const P = 40;
  const x = (v) => P + ((v - lo) / (hi - lo || 1)) * (W - 2 * P);
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, height: H });
  if (low != null && high != null) svg.append(s("rect", { x: x(low), y: 14, width: Math.max(2, x(high) - x(low)), height: 6, rx: 3, fill: css("--line") }));
  marks.forEach((m) => {
    if (m.value == null) return;
    svg.append(s("circle", { cx: x(m.value), cy: 17, r: 5, fill: m.color }));
    const t = s("text", { x: x(m.value), y: m.below ? 36 : 9, "font-size": 10, fill: css("--muted"), "text-anchor": "middle" });
    if (m.below && m.value !== low && m.value !== high) t.setAttribute("y", 36);
    t.textContent = m.label;
    svg.append(t);
  });
  host.append(svg);
}
