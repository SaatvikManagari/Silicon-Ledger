/* Business & Markets supplement — self-contained on purpose.
   Reads ONLY data/business/{sources,feed,markets}.json. Shares nothing with the main paper's data. */

const $ = (s, r = document) => r.querySelector(s);
const KEYS = { theme: 'sl.theme', chart: 'slb.chart', review: 'slb.review' };
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => { try { const x = new URL(u, location.href); return /^https?:$/.test(x.protocol) ? x.href : '#'; } catch { return '#'; } };
const ext = (u) => `href="${esc(safeUrl(u))}" target="_blank" rel="noopener noreferrer"`;
const MINUS = '−';
const pct = (x, dp = 1) => (x == null || !isFinite(x) ? '—' : `${x >= 0 ? '+' : MINUS}${Math.abs(x * 100).toFixed(dp)}%`);
const glyph = (x) => (x == null || !isFinite(x) ? '' : x >= 0 ? '<span class="up-glyph" aria-hidden="true">▲</span> ' : '<span class="dn-glyph" aria-hidden="true">▼</span> ');
const dayToDate = (d) => new Date(d * 864e5);
const fmtDay = (d, opts = { month: 'short', day: 'numeric' }) => dayToDate(d).toLocaleDateString(undefined, { timeZone: 'UTC', ...opts });
function ago(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 172800) return 'Yesterday';
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
function money(v, cur) {
  if (v == null) return '—';
  const big = v >= 10000;
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur || 'USD', maximumFractionDigits: big ? 0 : 2, minimumFractionDigits: big ? 0 : 2 }).format(v); }
  catch { return v.toFixed(2); }
}
const num = (v) => (v == null ? '—' : v.toLocaleString(undefined, { maximumFractionDigits: v >= 1000 ? 0 : 2 }));

const state = {
  reg: null, feed: null, mk: null,
  range: '1Y',
  picked: store.get(KEYS.chart, null), // [{symbol, slot}]
  sort: { key: 'ytd', dir: -1 },
  review: store.get(KEYS.review, {}),
  newsCompany: '',
  expanded: new Set(),
};
const RANGES = { '1M': 30, '3M': 91, '6M': 182, 'YTD': 'ytd', '1Y': 366 };
const SLOTS = 6;

/* ---------- market math ---------- */
function rangeStart(lastDay) {
  const r = RANGES[state.range];
  if (r === 'ytd') { const y = dayToDate(lastDay).getUTCFullYear(); return Math.floor(Date.UTC(y, 0, 1) / 864e5); }
  return lastDay - r;
}
function idxAtOrAfter(d, day) { let lo = 0, hi = d.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (d[m] < day) lo = m + 1; else hi = m; } return lo; }
function idxAtOrBefore(d, day) { let lo = 0, hi = d.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (d[m] > day) hi = m - 1; else lo = m; } return lo; }
function ret(s, fromDay) {
  if (!s.c?.length) return null;
  const i = idxAtOrAfter(s.d, fromDay);
  const base = s.c[Math.min(i, s.c.length - 1)];
  return base ? s.c[s.c.length - 1] / base - 1 : null;
}
function stats(s, lastDay) {
  const n = s.c.length, last = s.c[n - 1];
  const ytdStart = Math.floor(Date.UTC(dayToDate(lastDay).getUTCFullYear(), 0, 1) / 864e5);
  return {
    last, d1: n > 1 ? last / s.c[n - 2] - 1 : null,
    m1: ret(s, lastDay - 30), ytd: ret(s, ytdStart), y1: s.c[0] ? last / s.c[0] - 1 : null,
    range: ret(s, rangeStart(lastDay)),
    lo: Math.min(...s.c), hi: Math.max(...s.c),
  };
}
const median = (a) => { const b = [...a].sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };

function niceTicks(min, max, count = 5) {
  const span = max - min || 1, raw = span / count, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) || 10 * mag;
  const out = []; for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

/* ---------- picked series (colour follows the entity) ---------- */
function ensurePicked() {
  const have = new Set(state.mk.companies.map((c) => c.symbol));
  if (!Array.isArray(state.picked)) state.picked = ['NVDA', 'AMD', 'INTC', 'TSM', 'ASML', 'MU'].filter((s) => have.has(s)).map((symbol, i) => ({ symbol, slot: i + 1 }));
  state.picked = state.picked.filter((p) => have.has(p.symbol)).slice(0, SLOTS);
}
const slotOf = (sym) => state.picked.find((p) => p.symbol === sym)?.slot;
function togglePick(sym) {
  const i = state.picked.findIndex((p) => p.symbol === sym);
  if (i >= 0) state.picked.splice(i, 1);
  else {
    if (state.picked.length >= SLOTS) { flash(`The chart shows up to ${SLOTS} companies. Untick one first.`); return false; }
    const used = new Set(state.picked.map((p) => p.slot));
    const slot = [1, 2, 3, 4, 5, 6].find((s) => !used.has(s));
    state.picked.push({ symbol: sym, slot });
  }
  store.set(KEYS.chart, state.picked);
  return true;
}
function flash(msg) { const t = $('#chartToast'); if (t) { t.textContent = msg; setTimeout(() => { if (t.textContent === msg) t.textContent = ''; }, 4000); } }

/* ---------- tooltip ---------- */
const tip = () => $('#tip');
function showTip(html, x, y) {
  const t = tip(); t.innerHTML = html; t.hidden = false;
  const w = t.offsetWidth, h = t.offsetHeight;
  let left = x + 16, top = y + 14;
  if (left + w > innerWidth - 8) left = x - w - 16;
  if (top + h > innerHeight - 8) top = y - h - 14;
  t.style.left = `${Math.max(8, left)}px`; t.style.top = `${Math.max(8, top)}px`;
}
const hideTip = () => { tip().hidden = true; };

/* ---------- chart: indexed performance ---------- */
function drawLines() {
  const host = $('#lineChart'); if (!host) return;
  const W = Math.max(320, host.clientWidth), H = W < 600 ? 260 : 340;
  const M = { l: 40, r: W < 600 ? 48 : 118, t: 12, b: 26 };
  const all = [...state.mk.companies, ...state.mk.benchmarks];
  const lastDay = Math.max(...all.map((s) => s.d[s.d.length - 1]));
  const from = rangeStart(lastDay);
  const bench = state.mk.benchmarks.find((b) => b.symbol === '^SOX') || state.mk.benchmarks[0];
  const series = [
    ...(bench ? [{ s: bench, name: 'SOX index', bench: true, color: 'var(--bench)' }] : []),
    ...state.picked.map((p) => ({ s: state.mk.companies.find((c) => c.symbol === p.symbol), color: `var(--s${p.slot})` }))
      .filter((x) => x.s).map((x) => ({ ...x, name: shortName(x.s) })),
  ].map((x) => {
    const i0 = idxAtOrAfter(x.s.d, from), base = x.s.c[i0];
    const pts = []; for (let i = i0; i < x.s.d.length; i++) pts.push([x.s.d[i], (x.s.c[i] / base) * 100]);
    return { ...x, pts };
  }).filter((x) => x.pts.length > 1);

  const vals = series.flatMap((x) => x.pts.map((p) => p[1]));
  let lo = Math.min(100, ...vals), hi = Math.max(100, ...vals); const pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
  const x0 = from, x1 = lastDay;
  const X = (d) => M.l + ((d - x0) / (x1 - x0)) * (W - M.l - M.r);
  const Y = (v) => M.t + (1 - (v - lo) / (hi - lo)) * (H - M.t - M.b);
  const yt = niceTicks(lo, hi, 5);
  // month ticks
  const xt = []; const d0 = dayToDate(x0);
  for (let m = new Date(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() + 1, 1)); m <= dayToDate(x1); m.setUTCMonth(m.getUTCMonth() + 1)) xt.push(Math.floor(m / 864e5));
  const step = Math.ceil(xt.length / (W < 600 ? 4 : 8));

  let svg = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Indexed share price performance, ${state.range}. Values in the table below.">
    <g class="grid">${yt.map((v) => `<line x1="${M.l}" x2="${W - M.r}" y1="${Y(v)}" y2="${Y(v)}"/>`).join('')}</g>
    ${yt.map((v) => `<text x="${M.l - 8}" y="${Y(v) + 3.5}" text-anchor="end">${v}</text>`).join('')}
    ${xt.filter((_, i) => i % step === 0).map((d) => `<text x="${X(d)}" y="${H - 8}" text-anchor="middle">${fmtDay(d, { month: 'short', ...(dayToDate(d).getUTCMonth() === 0 ? { year: '2-digit' } : {}) })}</text>`).join('')}
    <line class="base100" x1="${M.l}" x2="${W - M.r}" y1="${Y(100)}" y2="${Y(100)}"/>`;
  for (const x of series) {
    const d = x.pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
    svg += `<path class="series${x.bench ? ' bench' : ''}" d="${d}" style="stroke:${x.color}"/>`;
  }
  // direct end labels with collision avoidance
  const labs = series.map((x) => ({ x, y: Y(x.pts[x.pts.length - 1][1]), v: x.pts[x.pts.length - 1][1] })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < labs.length; i++) if (labs[i].y - labs[i - 1].y < 13) labs[i].y = labs[i - 1].y + 13;
  const overflow = labs.length ? labs[labs.length - 1].y - (H - M.b) : 0;
  if (overflow > 0) labs.forEach((l) => { l.y -= overflow; });
  const narrow = W < 600;
  svg += labs.map((l) => `<text class="endlab" x="${W - M.r + 6}" y="${l.y + 3.5}">${narrow ? '' : `${esc(l.x.name)} `}<tspan class="v">${pct(l.v / 100 - 1, 0)}</tspan></text>`).join('');
  svg += `<g id="hover" style="display:none"><line class="cross" y1="${M.t}" y2="${H - M.b}"/>${series.map((x, i) => `<circle class="dot" r="4" data-i="${i}" style="fill:${x.color}"/>`).join('')}</g>
    <rect x="${M.l}" y="${M.t}" width="${W - M.l - M.r}" height="${H - M.t - M.b}" fill="transparent" id="hit"/></svg>`;
  host.innerHTML = svg;
  $('#lineLegend').innerHTML = series.map((x) => `<span><i class="${x.bench ? 'dash' : ''}" style="background:${x.color}"></i>${esc(x.name)}</span>`).join('');

  const hit = $('#hit', host), hov = $('#hover', host);
  const move = (ev) => {
    const r = host.getBoundingClientRect(), sx = ((ev.clientX - r.left) / r.width) * W;
    const day = Math.round(x0 + ((sx - M.l) / (W - M.l - M.r)) * (x1 - x0));
    hov.style.display = '';
    $('line', hov).setAttribute('x1', X(day)); $('line', hov).setAttribute('x2', X(day));
    const rows = series.map((x, i) => {
      const j = idxAtOrBefore(x.pts.map((p) => p[0]), day); const p = x.pts[j];
      const c = hov.querySelector(`circle[data-i="${i}"]`); c.setAttribute('cx', X(p[0])); c.setAttribute('cy', Y(p[1]));
      return { x, v: p[1] };
    }).sort((a, b) => b.v - a.v);
    showTip(`<div class="t-h">${fmtDay(day, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</div>` +
      rows.map((r) => `<div class="t-r"><i style="background:${r.x.color}"></i><span>${esc(r.x.name)}</span><b>${r.v.toFixed(1)} · ${pct(r.v / 100 - 1)}</b></div>`).join(''), ev.clientX, ev.clientY);
  };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerleave', () => { hov.style.display = 'none'; hideTip(); });
}
const shortName = (c) => c.name.replace(/ \(ADR\)$/, '').replace(/ Electronics$/, '').replace(/ Holdings$/, '');

/* ---------- chart: segment returns (diverging bars) ---------- */
function drawSegments() {
  const host = $('#segChart'); if (!host) return;
  const lastDay = Math.max(...state.mk.companies.map((s) => s.d[s.d.length - 1]));
  const from = rangeStart(lastDay);
  const groups = {};
  state.mk.companies.forEach((c) => { const r = ret(c, from); if (r == null) return; (groups[c.segment] ||= []).push({ c, r }); });
  const rows = Object.entries(groups).map(([seg, m]) => ({ seg, v: median(m.map((x) => x.r)), m: m.sort((a, b) => b.r - a.r) })).sort((a, b) => b.v - a.v);
  const W = Math.max(280, host.clientWidth), rowH = 30, M = { l: 118, r: 56, t: 8, b: 8 };
  const H = M.t + M.b + rows.length * rowH;
  const ext = Math.max(0.05, ...rows.map((r) => Math.abs(r.v)));
  const X = (v) => M.l + ((v + ext) / (2 * ext)) * (W - M.l - M.r);
  const bh = 14, rad = 3;
  const bar = (x0, x1, y) => { // rounded outer end only, anchored at zero
    const l = Math.min(x0, x1), r = Math.max(x0, x1), w = r - l; if (w < 1) return '';
    const rr = Math.min(rad, w);
    return x1 >= x0
      ? `M${l},${y} H${r - rr} Q${r},${y} ${r},${y + rr} V${y + bh - rr} Q${r},${y + bh} ${r - rr},${y + bh} H${l} Z`
      : `M${r},${y} H${l + rr} Q${l},${y} ${l},${y + rr} V${y + bh - rr} Q${l},${y + bh} ${l + rr},${y + bh} H${r} Z`;
  };
  let svg = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Median share-price return by segment, ${state.range}.">`;
  rows.forEach((r, i) => {
    const y = M.t + i * rowH + (rowH - bh) / 2, x0 = X(0), x1 = X(r.v);
    svg += `<text class="seglab" x="0" y="${y + bh - 2}">${esc(r.seg)}</text>
      <path class="bar" d="${bar(x0, x1, y)}" style="fill:${r.v >= 0 ? 'var(--pos)' : 'var(--neg)'}"/>
      <text class="segval" x="${r.v >= 0 ? x1 + 6 : x0 + 6}" y="${y + bh - 3}">${pct(r.v, 0)}</text>
      <rect class="bar-hit" data-i="${i}" x="0" y="${M.t + i * rowH}" width="${W}" height="${rowH}"/>`;
  });
  svg += `<line class="zero" x1="${X(0)}" x2="${X(0)}" y1="${M.t - 4}" y2="${H - M.b + 4}"/></svg>`;
  host.innerHTML = svg;
  host.querySelectorAll('.bar-hit').forEach((el) => {
    el.addEventListener('pointermove', (ev) => {
      const r = rows[+el.dataset.i];
      showTip(`<div class="t-h">${esc(r.seg)} · median ${pct(r.v)}</div>` + r.m.map((x) => `<div class="t-r"><i></i><span>${esc(shortName(x.c))}</span><b>${pct(x.r)}</b></div>`).join(''), ev.clientX, ev.clientY);
    });
    el.addEventListener('pointerleave', hideTip);
  });
}

/* ---------- table ---------- */
function spark(s, from) {
  const i0 = idxAtOrAfter(s.d, from), c = s.c.slice(i0);
  if (c.length < 2) return '';
  const lo = Math.min(...c), hi = Math.max(...c), W = 92, H = 24;
  const X = (i) => 1 + (i / (c.length - 1)) * (W - 4), Y = (v) => 2 + (1 - (v - lo) / (hi - lo || 1)) * (H - 4);
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" aria-hidden="true"><path d="${c.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('')}"/><circle r="2" cx="${X(c.length - 1)}" cy="${Y(c[c.length - 1])}"/></svg>`;
}
function tableHTML() {
  const lastDay = Math.max(...state.mk.companies.map((s) => s.d[s.d.length - 1]));
  const from = rangeStart(lastDay);
  const rows = state.mk.companies.map((c) => ({ c, st: stats(c, lastDay) }));
  const k = state.sort.key, dir = state.sort.dir;
  const val = (r) => ({ name: r.c.name, segment: r.c.segment, country: r.c.country, d1: r.st.d1, m1: r.st.m1, ytd: r.st.ytd, y1: r.st.y1, range: r.st.range }[k]);
  rows.sort((a, b) => { const x = val(a), y = val(b); if (typeof x === 'string') return x.localeCompare(y) * dir; return ((x ?? -Infinity) - (y ?? -Infinity)) * dir; });
  const th = (key, label, cls = '') => `<th class="${cls}" ${state.sort.key === key ? `aria-sort="${state.sort.dir < 0 ? 'descending' : 'ascending'}"` : ''}><button type="button" data-sort="${key}">${label}</button></th>`;
  return `<div class="table-scroll"><table class="mkt">
    <caption class="sr-only">Semiconductor share prices and returns</caption>
    <thead><tr><th class="l">Chart</th>${th('name', 'Company', 'l')}${th('segment', 'Segment', 'l')}${th('country', 'Country', 'l')}<th>Price</th>
      ${th('d1', '1D')}${th('m1', '1M')}${th('ytd', 'YTD')}${th('y1', '1Y')}<th>52-wk range</th><th>${esc(state.range)} trend</th></tr></thead>
    <tbody>${rows.map(({ c, st }) => {
      const slot = slotOf(c.symbol);
      const pos = st.hi > st.lo ? ((st.last - st.lo) / (st.hi - st.lo)) * 100 : 50;
      return `<tr>
        <td class="l"><label class="pick" title="Show on chart"><input type="checkbox" data-pick="${esc(c.symbol)}" ${slot ? 'checked' : ''}><span class="sw" style="${slot ? `background:var(--s${slot})` : ''}"></span><span class="sr-only">Show ${esc(c.name)} on chart</span></label></td>
        <td class="l name">${esc(c.name)}<span class="tk">${esc(c.symbol)}</span></td>
        <td class="l segc">${esc(c.segment)}</td><td class="l segc">${esc(c.country)}</td>
        <td class="num">${money(st.last, c.currency)}</td>
        <td class="num">${glyph(st.d1)}${pct(st.d1)}</td><td class="num">${glyph(st.m1)}${pct(st.m1)}</td>
        <td class="num">${glyph(st.ytd)}${pct(st.ytd)}</td><td class="num">${glyph(st.y1)}${pct(st.y1)}</td>
        <td><span class="range52" title="Low ${money(st.lo, c.currency)} · High ${money(st.hi, c.currency)}"><i style="left:calc(${pos.toFixed(0)}% - 1px)"></i></span></td>
        <td>${spark(c, from)}</td></tr>`;
    }).join('')}</tbody></table></div>`;
}

/* ---------- news ---------- */
const srcOf = (id) => state.reg.sources.find((s) => s.id === id);
function storyHTML(it) {
  const s = srcOf(it.source);
  return `<li class="story">
    <div class="kicker"><span class="src">${esc(it.via || s?.name || '')}</span>${it.published ? `<time datetime="${esc(it.published)}">${esc(ago(it.published))}</time>` : ''}</div>
    <h3><a ${ext(it.url)}>${esc(it.title)}</a></h3>
    ${it.companies?.length ? `<div class="tags">${it.companies.slice(0, 3).map((c) => `<button type="button" class="chip small" data-newsco="${esc(c)}" aria-pressed="${state.newsCompany === c}">${esc(c)}</button>`).join('')}</div>` : ''}
  </li>`;
}
function sectionNews(sec, n, cls = '') {
  let items = state.feed.items.filter((i) => i.section === sec && (!state.newsCompany || i.companies?.includes(state.newsCompany)));
  const total = items.length, open = state.expanded.has(sec);
  items = open ? items : items.slice(0, n);
  return (items.length ? `<ol class="stories ${cls}">${items.map(storyHTML).join('')}</ol>` : `<p class="empty">No stories${state.newsCompany ? ` about ${esc(state.newsCompany)}` : ''} in this section yet.</p>`)
    + (total > n ? `<button class="btn secondary show-all" type="button" data-expand="${sec}">${open ? 'Show fewer' : `Show all ${total}`}</button>` : '');
}
function newsBlock(sec, span, n, cls) {
  const m = state.reg.sections[sec];
  return `<section class="module ${span} biz-block" id="${sec === 'markets' ? 'wire' : sec}" aria-labelledby="h-${sec}">
    <div class="module-head"><span class="blk-label">${esc(m.block)}</span><h2 id="h-${sec}">${esc(m.label)}</h2></div>
    <div style="padding:0 16px" data-news="${sec}" data-n="${n}" data-cls="${cls}">${sectionNews(sec, n, cls)}</div></section>`;
}
function renderNews() {
  document.querySelectorAll('[data-news]').forEach((el) => { el.innerHTML = sectionNews(el.dataset.news, +el.dataset.n, el.dataset.cls); });
  const f = $('#newsFilter'); if (f) f.innerHTML = newsFilterHTML();
}
function newsFilterHTML() {
  const counts = {};
  state.feed.items.forEach((i) => (i.companies || []).forEach((c) => { counts[c] = (counts[c] || 0) + 1; }));
  const cos = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 14);
  return `<span class="mono" style="font-size:10px;letter-spacing:.14em;color:var(--muted);text-transform:uppercase;margin-right:4px">Company</span>`
    + cos.map(([c, n]) => `<button type="button" class="chip" data-newsco="${esc(c)}" aria-pressed="${state.newsCompany === c}">${esc(c)} <span style="opacity:.6">${n}</span></button>`).join('')
    + (state.newsCompany ? `<button type="button" class="clear-filters" data-newsco="">Clear</button>` : '');
}

/* ---------- sources ---------- */
function statusBadge(s) {
  if (s.type === 'link') return s.status === 'blocked' ? '<span class="badge warn">Link · feed blocked</span>' : '<span class="badge off">Link only</span>';
  if (!s.enabled) return '<span class="badge off">Off · optional</span>';
  const st = state.feed.status?.[s.id];
  if (!st) return '<span class="badge off">Not run yet</span>';
  if (!st.ok) return `<span class="badge warn" title="${esc(st.error || '')}">Error</span>`;
  return `<span class="badge ok">Live · ${st.count}</span>${s.status === 'aggregator' ? ' <span class="badge off">Aggregator</span>' : ''}`;
}
function sourcesHTML() {
  const srcs = state.reg.sources;
  return `<div class="table-scroll"><table class="reg"><thead><tr><th>Source</th><th>Feeds</th><th>Status</th><th>Your review</th></tr></thead><tbody>
    ${srcs.map((s) => `<tr><td class="name"><a ${ext(s.url)}>${esc(s.name)}</a>${s.note ? `<span class="note">${esc(s.note)}</span>` : ''}</td>
      <td>${s.section === 'reference' ? '<span class="badge off">Reference</span>' : s.section ? `<span class="badge off">${esc(state.reg.sections[s.section]?.short || s.section)}</span>` : '<span class="badge off">Auto-sorted</span>'}${s.filter ? ' <span class="badge off">Filtered</span>' : ''}</td>
      <td>${statusBadge(s)}</td>
      <td><span class="seg" role="group" aria-label="Review ${esc(s.name)}">
        <button type="button" class="keep" data-review="keep" data-id="${esc(s.id)}" aria-pressed="${state.review[s.id] === 'keep'}">Keep</button>
        <button type="button" class="drop" data-review="drop" data-id="${esc(s.id)}" aria-pressed="${state.review[s.id] === 'drop'}">Drop</button></span></td></tr>`).join('')}
  </tbody></table></div>
  <div class="actions" style="display:flex;gap:8px;margin-top:12px;align-items:center"><button class="btn" type="button" data-action="copy-review">Copy business review</button><span class="toast" id="reviewToast" role="status"></span></div>
  <p class="module-sub" style="margin-top:10px">Companies tracked on the market board: ${state.reg.markets.companies.map((c) => esc(c.name)).join(', ')}. ${esc(state.reg.markets.providerNote)}</p>`;
}
function reviewText() {
  const s = state.reg.sources, k = s.filter((x) => state.review[x.id] === 'keep'), d = s.filter((x) => state.review[x.id] === 'drop');
  return ['## Business sources review', `Keep (${k.length}):`, ...k.map((x) => `- ${x.name} (${x.id})`), '', `Drop (${d.length}):`, ...d.map((x) => `- ${x.name} (${x.id})`), '',
    `Not reviewed: ${s.filter((x) => !state.review[x.id]).map((x) => x.name).join(', ')}`].join('\n');
}

/* ---------- page ---------- */
function kpiHTML() {
  const lastDay = Math.max(...state.mk.companies.map((s) => s.d[s.d.length - 1]));
  const b = (sym) => state.mk.benchmarks.find((x) => x.symbol === sym);
  const tile = (s, label) => { if (!s) return ''; const st = stats(s, lastDay); return `<div class="kpi"><div class="k-label">${esc(label)}</div><div class="k-val">${num(st.last)}</div><div class="k-sub"><span>${glyph(st.d1)}${pct(st.d1)} day</span><span>${glyph(st.ytd)}${pct(st.ytd)} YTD</span></div></div>`; };
  const day = state.mk.companies.map((c) => ({ c, d1: stats(c, lastDay).d1 })).filter((x) => x.d1 != null).sort((a, b) => b.d1 - a.d1);
  const up = day.filter((x) => x.d1 > 0).length;
  return `<div class="kpis">
    ${tile(b('^SOX'), 'PHLX Semiconductor Index')}${tile(b('SMH'), 'Semiconductor ETF (SMH)')}${tile(b('^GSPC'), 'S&P 500')}
    <div class="kpi"><div class="k-label">Breadth, last session</div><div class="k-val">${up}<span style="font-size:.5em;font-weight:700"> up</span> · ${day.length - up}<span style="font-size:.5em;font-weight:700"> down</span></div>
      <div class="k-sub"><span>Best: ${esc(shortName(day[0].c))} ${pct(day[0].d1)}</span><span>Worst: ${esc(shortName(day[day.length - 1].c))} ${pct(day[day.length - 1].d1)}</span></div></div>
  </div>`;
}
function renderMarkets() {
  $('#kpis').innerHTML = kpiHTML();
  $('#rangeCtl').innerHTML = Object.keys(RANGES).map((r) => `<button type="button" class="chip" data-range="${r}" aria-pressed="${state.range === r}">${r}</button>`).join('');
  $('#rangeLabel').textContent = state.range;
  $('#rangeLabel2').textContent = state.range;
  $('#mktTable').innerHTML = tableHTML();
  drawLines(); drawSegments();
}
function render() {
  const asOf = state.mk.companies.map((c) => c.asOf).sort().pop();
  $('#main').innerHTML = `
    <section class="biz-block" id="markets" aria-labelledby="h-markets">
      <div class="biz-h"><h2 id="h-markets">Markets</h2><p>Prices as of ${esc(asOf ? new Date(asOf).toLocaleString() : '')} · ${state.mk.companies.length} companies</p></div>
      <div id="kpis"></div>
      <div class="controls">
        <div class="filter-group"><span class="label">Range</span><span id="rangeCtl" style="display:inline-flex;gap:6px"></span></div>
        <span class="hint">Tick companies in the table to compare them, up to ${SLOTS}.</span>
        <span class="toast" id="chartToast" role="status"></span>
      </div>
      <div class="biz-grid">
        <div class="chart-card" style="grid-column: span 8">
          <h3>Share-price performance, indexed</h3>
          <p class="sub">Start of range = 100 · <span id="rangeLabel"></span> · dashed line is the SOX index</p>
          <div class="chart" id="lineChart"></div>
          <div class="legend" id="lineLegend"></div>
        </div>
        <div class="chart-card" style="grid-column: span 4">
          <h3>Returns by segment</h3>
          <p class="sub">Median company return · <span id="rangeLabel2"></span></p>
          <div class="chart" id="segChart"></div>
        </div>
        <div style="grid-column: span 12" id="mktTable"></div>
      </div>
    </section>

    <div class="biz-h"><h2>Business News</h2><p>${state.feed.items.length} stories · last 30 days</p></div>
    <div class="news-filter" id="newsFilter">${newsFilterHTML()}</div>
    <div class="grid">
      ${newsBlock('deals', 'span-6', 8, '')}
      ${newsBlock('funding', 'span-6', 8, '')}
      ${newsBlock('earnings', 'span-6', 8, '')}
      ${newsBlock('investment', 'span-6', 8, '')}
      ${newsBlock('markets', 'span-12', 12, 'two-col')}
    </div>

    <section class="biz-block" id="biz-sources" aria-labelledby="h-src">
      <div class="biz-h"><h2 id="h-src">Business Sources</h2><p>Kept separate from the main paper's sources</p></div>
      ${sourcesHTML()}
    </section>`;
  renderMarkets();
}

function renderChrome() {
  $('#dateline').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  showUpdated();
  const lastDay = Math.max(...state.mk.companies.map((s) => s.d[s.d.length - 1]));
  const one = state.mk.companies.map((c) => { const st = stats(c, lastDay); return `<span class="q"><b>${esc(c.symbol)}</b>${money(st.last, c.currency)} ${glyph(st.d1)}${pct(st.d1)}</span>`; }).join('<span class="sep">◆</span>');
  $('#quoteTicker').innerHTML = one + '<span class="sep">◆</span>' + one;
  $('#quoteTicker').style.setProperty('--ticker-dur', `${state.mk.companies.length * 5}s`);
  renderNotice();
  updateThemeLabel();
}
function updateThemeLabel() { $('#themeName').textContent = document.documentElement.dataset.theme === 'litho' ? 'Paper' : 'Litho'; }
$('#themeToggle').addEventListener('click', () => {
  const t = document.documentElement.dataset.theme === 'litho' ? 'paper' : 'litho';
  document.documentElement.dataset.theme = t; store.set(KEYS.theme, t); updateThemeLabel();
});

/* ---------- events ---------- */
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button'); if (!t) return;
  if (t.dataset.range) { state.range = t.dataset.range; renderMarkets(); return; }
  if (t.dataset.sort) {
    const k = t.dataset.sort; state.sort = { key: k, dir: state.sort.key === k ? -state.sort.dir : (['name', 'segment', 'country'].includes(k) ? 1 : -1) };
    $('#mktTable').innerHTML = tableHTML(); return;
  }
  if (t.dataset.newsco !== undefined) { state.newsCompany = state.newsCompany === t.dataset.newsco ? '' : t.dataset.newsco; renderNews(); return; }
  if (t.dataset.expand) { const s = t.dataset.expand; state.expanded.has(s) ? state.expanded.delete(s) : state.expanded.add(s); renderNews(); return; }
  if (t.dataset.review) {
    const id = t.dataset.id; state.review[id] === t.dataset.review ? delete state.review[id] : (state.review[id] = t.dataset.review);
    store.set(KEYS.review, state.review);
    document.querySelectorAll(`[data-review][data-id="${CSS.escape(id)}"]`).forEach((b) => b.setAttribute('aria-pressed', state.review[id] === b.dataset.review));
    return;
  }
  if (t.dataset.action === 'copy-review') {
    try { await navigator.clipboard.writeText(reviewText()); $('#reviewToast').textContent = 'Copied. Paste it into the chat.'; }
    catch { $('#reviewToast').textContent = 'Clipboard unavailable in this browser.'; }
  }
});
document.addEventListener('change', (e) => {
  const sym = e.target.dataset?.pick; if (!sym) return;
  if (!togglePick(sym)) { e.target.checked = false; return; }
  renderMarkets();
});
let rz; window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (state.mk) { drawLines(); drawSegments(); } }, 150); });

/* ---------- refresh ----------
   Same behaviour as the main paper, but self-contained: it only reads this page's own data files.
   ↻ Refresh loads the latest published edition; "Collect now ↗" opens the GitHub Actions workflow and
   then watches for the new edition; every 5 minutes the page checks for a newer edition by itself. */
const CHECK_EVERY = 5 * 60e3, WATCH_EVERY = 30e3, WATCH_FOR = 15 * 60e3;
let statusTimer, watchTimer;
const editionTime = (feed, mk) => [feed?.generated, mk?.generated].filter(Boolean).sort().pop() || null;

function showUpdated() {
  const el = $('#updated'), gen = editionTime(state.feed, state.mk);
  el.textContent = gen ? `${state.feed.snapshot ? 'Snapshot' : 'Updated'} ${ago(gen)}` : '';
  el.title = gen ? `Edition collected ${new Date(gen).toString()}` : '';
}
function flashStatus(msg, ms = 5000) {
  clearTimeout(statusTimer);
  $('#updated').textContent = msg;
  statusTimer = setTimeout(showUpdated, ms);
}
function renderNotice() {
  const n = $('#notice');
  if (state.pending) {
    n.hidden = false;
    n.innerHTML = `<b>New edition available</b> · collected ${esc(ago(editionTime(state.pending.feed, state.pending.mk)))}<button type="button" class="linkish" data-load-edition>Load it</button>`;
  } else if (state.feed.snapshot || state.mk.snapshot) {
    n.hidden = false;
    n.innerHTML = `<b>Preview edition</b> · one-time snapshot of news and prices · ${esc(state.reg.markets.providerNote)}`;
  } else n.hidden = true;
}
function repoSlug() {
  if (state.reg?.site?.repo) return state.reg.site.repo;
  const m = location.hostname.match(/^([\w-]+)\.github\.io$/i), seg = location.pathname.split('/').filter(Boolean)[0];
  return m && seg && !seg.includes('.') ? `${m[1]}/${seg}` : '';
}
async function fetchLatest() {
  const t = Date.now(); // query string bypasses the Pages CDN cache
  const [feed, mk] = await Promise.all([getJSON(`data/business/feed.json?t=${t}`, 'no-store'), getJSON(`data/business/markets.json?t=${t}`, 'no-store')]);
  return { feed, mk };
}
const isNewer = (x) => { const g = editionTime(x.feed, x.mk), cur = editionTime(state.feed, state.mk); return !!g && (!cur || new Date(g) > new Date(cur)); };
function applyEdition({ feed, mk }) {
  state.feed = feed; state.mk = mk; state.pending = null;
  mk.companies = mk.companies.filter((c) => c.c?.length > 1);
  mk.benchmarks = mk.benchmarks.filter((c) => c.c?.length > 1);
  const y = window.scrollY;
  ensurePicked(); renderChrome(); render();
  window.scrollTo({ top: y });
}
async function manualRefresh() {
  const btn = $('#refreshBtn');
  if (btn.disabled) return;
  btn.disabled = true; btn.dataset.busy = '';
  flashStatus('Checking…', 60e3);
  try {
    const x = await fetchLatest();
    if (isNewer(x)) { applyEdition(x); flashStatus('New edition loaded'); }
    else { state.pending = null; renderNotice(); flashStatus(`Up to date · ${ago(editionTime(state.feed, state.mk))}`); }
  } catch {
    flashStatus('Could not reach the site. Try again.');
  } finally {
    btn.disabled = false; delete btn.dataset.busy;
  }
}
async function backgroundCheck() {
  if (document.hidden || state.pending) return;
  try {
    const x = await fetchLatest();
    if (isNewer(x)) { state.pending = x; renderNotice(); } else showUpdated();
  } catch { /* offline: try later */ }
}
function watchForNewEdition(msg = 'Collecting… ready in ~3–5 min') {
  clearInterval(watchTimer);
  const started = Date.now(), link = $('#collectNow');
  link.dataset.busy = '';
  flashStatus(msg, WATCH_FOR);
  watchTimer = setInterval(async () => {
    try {
      const x = await fetchLatest();
      if (isNewer(x)) { clearInterval(watchTimer); delete link.dataset.busy; applyEdition(x); flashStatus('Fresh data loaded'); return; }
    } catch { /* keep waiting */ }
    if (Date.now() - started > WATCH_FOR) { clearInterval(watchTimer); delete link.dataset.busy; flashStatus('No new edition yet. Check the Actions run.', 8000); }
  }, WATCH_EVERY);
}
function setupRefresh() {
  $('#refreshBtn').addEventListener('click', manualRefresh);
  // Owner-only "⚡ Collect now": shown only in a browser that holds the owner's GitHub key (see owner.js).
  const repo = repoSlug();
  if (repo) {
    import(`./owner.js${new URL(import.meta.url).search}`).then(({ setupOwner, startCollection }) => {
      setupOwner({
        repo,
        onCollect: async () => {
          const b = $('#collectNow');
          if (b.dataset.busy !== undefined) return;
          b.dataset.busy = '';
          flashStatus('Starting collection…', 30e3);
          const res = await startCollection(repo);
          if (res.ok) watchForNewEdition(res.already ? 'Collection already running… waiting for it' : undefined);
          else { delete b.dataset.busy; flashStatus(res.short, 10e3); $('#updated').title = res.message; }
        },
      });
    }).catch(() => { /* owner controls are optional */ });
  }
  setInterval(backgroundCheck, CHECK_EVERY);
  setInterval(showUpdated, 60e3);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) backgroundCheck(); });
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-load-edition]') && state.pending) { applyEdition(state.pending); flashStatus('New edition loaded'); }
  });
}

/* ---------- boot ---------- */
async function getJSON(p, cache = 'no-cache') { const r = await fetch(p, { cache }); if (!r.ok) throw new Error(`${p}: ${r.status}`); return r.json(); }
(async () => {
  try {
    const [reg, feed, mk] = await Promise.all([getJSON('data/business/sources.json'), getJSON('data/business/feed.json'), getJSON('data/business/markets.json')]);
    state.reg = reg; state.feed = feed; state.mk = mk;
    mk.companies = mk.companies.filter((c) => c.c?.length > 1);
    mk.benchmarks = mk.benchmarks.filter((c) => c.c?.length > 1);
    ensurePicked(); renderChrome(); render();
    setupRefresh();
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  } catch (err) {
    $('#main').innerHTML = `<p class="loading">Could not load the business data (${esc(err.message)}). Serve the folder over HTTP: <code>python -m http.server</code>.</p>`;
  }
})();
