/* The Silicon Ledger — static front end (no build step, works on GitHub Pages).
   Data: data/sources.json (registry), data/feed.json (collected items), data/linkedin.json (pinned posts).
   Personal state (review marks, hidden sources, local additions, theme) lives in localStorage. */

const $ = (sel, root = document) => root.querySelector(sel);

/* ---------- storage ---------- */
const KEYS = { theme: 'sl.theme', hidden: 'sl.hidden', mine: 'sl.mySources', posts: 'sl.myPosts', review: 'sl.review' };
const store = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

/* ---------- state ---------- */
const state = {
  reg: null, feed: null, linkedin: { posts: [] },
  hidden: new Set(store.get(KEYS.hidden, [])),
  mine: store.get(KEYS.mine, []),
  myPosts: store.get(KEYS.posts, []),
  review: store.get(KEYS.review, {}),
  filters: { companies: new Set(), topics: new Set(), q: '', window: 'all' },
  sectionLimit: 60,
  route: { view: 'front' },
};

const TOPIC_LABELS = { semiconductors: 'Semiconductors', architecture: 'Architecture', electronics: 'Electronics', 'ai-hpc': 'AI & HPC', quantum: 'Quantum' };
const WINDOWS = { '24h': 864e5, '7d': 7 * 864e5, '30d': 30 * 864e5, all: Infinity };
const CAT_DESC = {
  newsroom: 'Engineering blogs and technical announcements straight from the chipmakers.',
  wire: 'Technical reporting on process technology, chips, systems and circuits. Market, policy and deal news is left out.',
  analysis: 'Long reads, teardown-grade analysis and independent newsletters.',
  startups: 'Architectures, tape-outs and prototypes from young chip companies around the world. Funding rounds are covered on the Business page.',
  papers: 'Fresh preprints from arXiv, plus the most-cited recent work indexed by OpenAlex.',
  journals: 'Latest tables of contents from IEEE, ACM, Nature and open-access journals.',
  linkedin: 'Company pages worth following, plus posts pinned by hand. LinkedIn offers no public feed.',
  reference: 'Conferences, archives and sites that do not offer a feed.',
};
const NAV_ORDER = ['newsroom', 'wire', 'analysis', 'startups', 'papers', 'journals', 'linkedin'];

/* ---------- helpers ---------- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function safeUrl(u) {
  try { const x = new URL(u, location.href); return /^https?:$/.test(x.protocol) ? x.href : '#'; } catch { return '#'; }
}
const isHttpUrl = (u) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };
const ext = (u) => `href="${esc(safeUrl(u))}" target="_blank" rel="noopener noreferrer"`;
const now = () => Date.now();

function ago(iso) {
  if (!iso) return '';
  const d = new Date(iso), s = (now() - d) / 1000;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 172800) return 'Yesterday';
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}
function dayLabel(iso) {
  if (!iso) return 'Undated';
  const d = new Date(iso), t = new Date();
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(t) - start(d)) / 864e5);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: d.getFullYear() === t.getFullYear() ? undefined : 'numeric' });
}
function roman(n) {
  const map = [[10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let out = ''; for (const [v, s] of map) while (n >= v) { out += s; n -= v; } return out;
}
function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40); }

/* seeded PRNG for generative art */
function rng(seed) {
  let h = 2166136261;
  for (const c of String(seed)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h += 0x6d2b79f5; let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- sources ---------- */
const allSources = () => [...state.reg.sources, ...state.mine.map((s) => ({ ...s, local: true }))];
let srcIndex = new Map();
const srcOf = (id) => srcIndex.get(id);
const categories = () => state.reg.categories;

function repoSlug() {
  if (state.reg.site?.repo) return state.reg.site.repo;
  const h = location.hostname;
  if (h.endsWith('.github.io')) {
    const owner = h.split('.')[0];
    const first = location.pathname.split('/').filter(Boolean)[0];
    return first ? `${owner}/${first}` : `${owner}/${h}`;
  }
  return '';
}

/* ---------- filtering ---------- */
function matches(it) {
  const f = state.filters;
  if (state.hidden.has(it.source)) return false;
  if (f.companies.size && !it.companies?.some((c) => f.companies.has(c))) return false;
  if (f.topics.size && !it.topics?.some((t) => f.topics.has(t))) return false;
  const win = WINDOWS[f.window];
  if (win !== Infinity && (!it.published || now() - new Date(it.published) > win)) return false;
  if (f.q) {
    const hay = `${it.title} ${it.summary || ''} ${srcOf(it.source)?.name || ''} ${it.via || ''} ${(it.companies || []).join(' ')}`.toLowerCase();
    if (!f.q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w))) return false;
  }
  return true;
}
const filtered = () => state.feed.items.filter(matches);
const anyFilter = () => { const f = state.filters; return f.companies.size || f.topics.size || f.q || f.window !== 'all'; };

function diversify(list, cap, n, exclude = new Set()) {
  const per = new Map(), out = [];
  for (const it of list) {
    if (exclude.has(it.id)) continue;
    const k = per.get(it.source) || 0;
    if (k >= cap) continue;
    per.set(it.source, k + 1); out.push(it);
    if (out.length >= n) break;
  }
  return out;
}

/* ---------- small renderers ---------- */
function storyHTML(it, o = {}) {
  const s = srcOf(it.source);
  const oa = it.openAccess || s?.openAccess;
  const kicker = [
    `<span class="src">${esc(s?.name || it.source)}</span>`,
    it.via ? `<span class="via">${esc(it.via)}</span>` : '',
    it.published ? `<time datetime="${esc(it.published)}">${esc(ago(it.published))}</time>` : '',
    it.citations != null ? `<span class="cites">${Number(it.citations)} citations</span>` : '',
    oa && (it.category === 'journals' || it.category === 'papers') ? '<span class="badge oa">Open access</span>' : '',
  ].join('');
  const tags = o.tags && it.companies?.length
    ? `<div class="tags">${it.companies.slice(0, 4).map((c) => `<button type="button" class="chip small" data-company="${esc(c)}" aria-pressed="${state.filters.companies.has(c)}">${esc(c)}</button>`).join('')}</div>`
    : '';
  const body = `
    <div class="kicker">${kicker}</div>
    <h3><a ${ext(it.url)}>${esc(it.title)}</a></h3>
    ${o.dek && it.summary ? `<p class="dek">${esc(it.summary)}</p>` : ''}
    ${tags}`;
  if (o.rank) return `<li class="story ranked${o.compact ? ' compact' : ''}"><span class="rank">${o.rank}</span><div>${body}</div></li>`;
  return `<li class="story${o.compact ? ' compact' : ''}">${body}</li>`;
}
const listHTML = (items, o = {}, cls = '') =>
  items.length ? `<ol class="stories ${cls}">${items.map((it, i) => storyHTML(it, { ...o, rank: o.ranked ? i + 1 : 0 })).join('')}</ol>`
    : `<p class="empty">${o.featured ? 'The matching stories from this section are featured at the top of the page.' : 'Nothing in this block matches your filters.'}</p>`;

function moduleHTML({ cat, title, block, span, more, sub, body }) {
  const c = cat ? categories()[cat] : null;
  const blk = block || c?.block || '';
  const hid = 'm-' + slug(blk || title || cat);
  return `<section class="module ${span}" aria-labelledby="${hid}">
    <div class="module-head">
      <span class="blk-label">${esc(blk)}</span>
      <h2 id="${hid}">${esc(title || c?.label)}</h2>
      ${more ? `<a class="more" href="${esc(more.href)}">${esc(more.text)} →</a>` : ''}
    </div>
    <div style="padding:0 16px">${sub ? `<p class="module-sub">${esc(sub)}</p>` : ''}${body}</div>
  </section>`;
}

/* Generative chip-floorplan illustration (decorative; not a real die) */
function dieArt(seed) {
  const r = rng(seed), W = 600, H = 420, P = 30, uid = 'h' + Math.floor(r() * 1e9).toString(36);
  let s = `<svg class="die" viewBox="0 0 ${W} ${H}" aria-hidden="true" focusable="false">
    <defs><pattern id="${uid}" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(${r() < 0.5 ? 45 : -45})" class="die-hatch"><line x1="0" y1="0" x2="0" y2="7"/></pattern></defs>
    <rect class="die-edge" x="1" y="1" width="${W - 2}" height="${H - 2}"/>`;
  for (let x = P + 4; x < W - P - 6; x += 15) s += `<rect class="die-pad" x="${x}" y="9" width="8" height="10"/><rect class="die-pad" x="${x}" y="${H - 19}" width="8" height="10"/>`;
  for (let y = P + 4; y < H - P - 6; y += 15) s += `<rect class="die-pad" x="9" y="${y}" width="10" height="8"/><rect class="die-pad" x="${W - 19}" y="${y}" width="10" height="8"/>`;
  const blocks = [], g = 7;
  (function split(b, d) {
    const stop = d >= 4 || (d >= 2 && r() < 0.28) || b.w < 90 || b.h < 64;
    if (stop) { blocks.push(b); return; }
    const vert = b.w / b.h > 1.25 ? true : b.h / b.w > 1.25 ? false : r() < 0.5;
    const t = 0.32 + r() * 0.36;
    if (vert) {
      const w1 = Math.round(b.w * t);
      split({ x: b.x, y: b.y, w: w1 - g / 2, h: b.h }, d + 1);
      split({ x: b.x + w1 + g / 2, y: b.y, w: b.w - w1 - g / 2, h: b.h }, d + 1);
    } else {
      const h1 = Math.round(b.h * t);
      split({ x: b.x, y: b.y, w: b.w, h: h1 - g / 2 }, d + 1);
      split({ x: b.x, y: b.y + h1 + g / 2, w: b.w, h: b.h - h1 - g / 2 }, d + 1);
    }
  })({ x: P, y: P, w: W - 2 * P, h: H - 2 * P }, 0);
  const labels = ['CORE', 'L2$', 'L3$', 'NoC', 'PHY', 'HBM', 'SRAM', 'NPU', 'I/O', 'PLL', 'SerDes', 'GPC', 'FPU', 'DMA', 'TMU', 'MC'];
  let accents = 0;
  blocks.forEach((b) => {
    const k = r();
    let kind = k < 0.4 ? 'sram' : k < 0.75 ? 'logic' : 'plain';
    if (accents < 2 && r() < 0.18) { kind = 'accent'; accents++; }
    const R = (x) => Math.round(x * 10) / 10;
    if (kind === 'accent') s += `<rect class="die-blk accent" x="${R(b.x)}" y="${R(b.y)}" width="${R(b.w)}" height="${R(b.h)}"/>`;
    else if (kind === 'logic') s += `<rect class="die-blk" x="${R(b.x)}" y="${R(b.y)}" width="${R(b.w)}" height="${R(b.h)}" fill="url(#${uid})"/>`;
    else s += `<rect class="die-blk" x="${R(b.x)}" y="${R(b.y)}" width="${R(b.w)}" height="${R(b.h)}"/>`;
    if (kind === 'sram') {
      const cs = 7, gap = 3;
      for (let y = b.y + 8; y + cs < b.y + b.h - 6; y += cs + gap)
        for (let x = b.x + 8; x + cs < b.x + b.w - 6; x += cs + gap) s += `<rect class="die-cell" x="${R(x)}" y="${R(y)}" width="${cs}" height="${cs}"/>`;
    }
    if (b.w > 54 && b.h > 28 && (kind !== 'sram' || r() < 0.4)) {
      s += `<text class="die-label${kind === 'accent' ? ' on-accent' : ''}" x="${R(b.x + 7)}" y="${R(b.y + 16)}">${labels[Math.floor(r() * labels.length)]}</text>`;
    }
  });
  return s + '</svg>';
}

function drawWafer() {
  const g = $('#waferDies'); if (!g) return;
  const r = rng(new Date().toDateString());
  const hot = Math.floor(r() * 40);
  let s = '', i = 0;
  for (let y = 9; y < 92; y += 10) for (let x = 9; x < 92; x += 10) {
    if ((x + 4 - 50) ** 2 + (y + 4 - 50) ** 2 < 41 ** 2) s += `<rect x="${x}" y="${y}" width="8" height="8" rx="1"${i++ === hot ? ' class="hot"' : ''}/>`;
  }
  g.innerHTML = s;
}

/* ---------- chrome ---------- */
function renderChrome() {
  const d = new Date();
  $('#dateline').textContent = d.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const doy = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 864e5);
  $('#edition').textContent = `Vol. ${roman(d.getFullYear() - 2019)} · No. ${doy}`;
  showUpdated();

  const counts = {};
  state.feed.items.forEach((i) => { counts[i.category] = (counts[i.category] || 0) + 1; });
  $('#sectionLinks').innerHTML = [
    `<a href="#/" data-nav="front">Front Page</a>`,
    ...NAV_ORDER.map((c) => `<a href="#/s/${c}" data-nav="${c}">${esc(categories()[c].short)}${counts[c] ? `<span class="count">${counts[c]}</span>` : ''}</a>`),
    `<a href="#/sources" data-nav="sources">Sources Desk</a>`,
    `<a href="business.html" class="nav-business" title="Separate Business &amp; Markets edition">Business ↗</a>`,
  ].join('');

  const tick = diversify(state.feed.items.filter((i) => ['newsroom', 'wire', 'analysis'].includes(i.category)), 2, 18);
  const one = tick.map((i) => `<a ${ext(i.url)}><span class="t-src">${esc(srcOf(i.source)?.name || '')}</span>${esc(i.title)}</a><span class="sep">◆</span>`).join('');
  $('#ticker').innerHTML = one + one;
  $('#ticker').style.setProperty('--ticker-dur', `${Math.max(60, tick.length * 9)}s`);

  renderNotice();
  updateThemeLabel();
}

function renderNavState() {
  const key = state.route.view === 'section' ? state.route.cat : state.route.view;
  document.querySelectorAll('[data-nav]').forEach((a) => {
    if (a.dataset.nav === key) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

function renderFilters() {
  const el = $('#filters');
  if (state.route.view === 'sources') { el.hidden = true; return; }
  el.hidden = false;
  const f = state.filters;
  const cos = Object.keys(state.reg.taxonomy.companies);
  el.innerHTML = `
    <div class="filter-group"><span class="label">Companies</span>
      ${cos.map((c) => `<button type="button" class="chip" data-company="${esc(c)}" aria-pressed="${f.companies.has(c)}">${esc(c)}</button>`).join('')}
    </div>
    <div class="filter-group"><span class="label">Topics</span>
      ${Object.entries(TOPIC_LABELS).map(([k, v]) => `<button type="button" class="chip" data-topic="${k}" aria-pressed="${f.topics.has(k)}">${esc(v)}</button>`).join('')}
    </div>
    <div class="filter-group"><span class="label">Window</span>
      ${Object.keys(WINDOWS).map((w) => `<button type="button" class="chip" data-window="${w}" aria-pressed="${f.window === w}">${w === 'all' ? 'All' : w}</button>`).join('')}
      ${anyFilter() ? `<button type="button" class="clear-filters" data-clear>Clear filters</button>` : ''}
    </div>`;
}

/* ---------- views ---------- */
function renderFront() {
  const items = filtered();
  const used = new Set();
  const editorial = items.filter((i) => ['newsroom', 'analysis', 'wire'].includes(i.category) && (i.summary || '').length > 100);
  // Prefer on-topic stories from first-party / specialist sources for the front.
  const core = (i) => i.topics?.some((t) => t === 'semiconductors' || t === 'architecture');
  const strong = editorial.filter((i) => core(i) && !srcOf(i.source)?.filter && srcOf(i.source)?.status !== 'aggregator');
  const lead = strong.find((i) => i.category !== 'wire') || strong[0] || editorial[0] || items[0];
  if (lead) used.add(lead.id);
  const subs = [];
  for (const i of [...strong, ...editorial]) {
    if (subs.length >= 2) break;
    if (used.has(i.id) || i.source === lead?.source || subs.some((s) => s.source === i.source)) continue;
    subs.push(i); used.add(i.id);
  }
  const latest = diversify(items.filter((i) => !['papers', 'journals'].includes(i.category)), 1, 10, used);
  const by = (c) => items.filter((i) => i.category === c);
  const count = (c) => by(c).length;

  const leadHTML = lead ? `
    <article class="lead">
      <div>
        <div class="kicker"><span class="src">${esc(srcOf(lead.source)?.name || '')}</span>${lead.via ? `<span class="via">${esc(lead.via)}</span>` : ''}<time datetime="${esc(lead.published || '')}">${esc(ago(lead.published))}</time></div>
        <h2><a ${ext(lead.url)}>${esc(lead.title)}</a></h2>
        ${lead.summary ? `<p class="dek">${esc(lead.summary.replace(/^[^\p{L}\p{N}"“]+/u, ''))}</p>` : ''}
        ${lead.companies?.length ? `<div class="tags" style="display:flex;gap:4px;flex-wrap:wrap">${lead.companies.map((c) => `<button type="button" class="chip small" data-company="${esc(c)}" aria-pressed="${state.filters.companies.has(c)}">${esc(c)}</button>`).join('')}</div>` : ''}
      </div>
      <figure class="die-fig">${dieArt(lead.id)}<figcaption>Fig. 1 · Floorplan drawn from this headline. Illustration only, not a real die.</figcaption></figure>
      ${subs.length ? `<ol class="stories subleads">${subs.map((s) => storyHTML(s, { dek: true })).join('')}</ol>` : ''}
    </article>` : `<p class="empty">No stories match your filters.</p>`;

  // company desk: 7-day counts (respecting non-company filters)
  const ref = state.feed.generated ? new Date(state.feed.generated).getTime() : now();
  const deskBase = state.feed.items.filter((i) => !state.hidden.has(i.source) && i.published && ref - new Date(i.published) <= 7 * 864e5);
  const cos = Object.keys(state.reg.taxonomy.companies).map((c) => [c, deskBase.filter((i) => i.companies?.includes(c)).length]);
  const max = Math.max(1, ...cos.map(([, n]) => n));
  const desk = `<div class="desk">${cos.map(([c, n]) => `
      <button type="button" data-company="${esc(c)}" aria-pressed="${state.filters.companies.has(c)}">
        <span class="co">${esc(c)}</span><span class="n">${n}</span>
        <span class="bar"><i style="width:${Math.round((n / max) * 100)}%"></i></span>
      </button>`).join('')}</div><p class="desk-note">Stories in the last 7 days · click to filter</p>`;

  const preprints = diversify(by('papers').filter((i) => i.source !== 'openalex-hw'), 3, 7, used);
  const cited = by('papers').filter((i) => i.source === 'openalex-hw').sort((a, b) => (b.citations || 0) - (a.citations || 0)).slice(0, 8);

  $('#main').innerHTML = `
    <div class="front-top">
      ${leadHTML}
      <aside class="latest-col" aria-labelledby="latest-h">
        <div class="module-head" style="padding:0"><span class="blk-label">IO</span><h2 id="latest-h" style="font-family:Fraunces,serif;margin:0;font-size:23px">Latest</h2></div>
        ${listHTML(latest, { compact: true })}
      </aside>
    </div>
    <div class="grid">
      ${moduleHTML({ cat: 'newsroom', span: 'span-8', more: { href: '#/s/newsroom', text: `All ${count('newsroom')}` }, body: listHTML(diversify(by('newsroom'), 2, 10, used), { featured: count('newsroom') > 0,  tags: true }, 'two-col') })}
      ${moduleHTML({ title: 'Company Desk', block: 'CTL', span: 'span-4', body: desk })}
      ${moduleHTML({ cat: 'startups', span: 'span-8', more: { href: '#/s/startups', text: `All ${count('startups')}` }, body: listHTML(diversify(by('startups'), 1, 10, used), { featured: count('startups') > 0, tags: false }, 'two-col') })}
      ${moduleHTML({ title: 'Startup Atlas', block: 'S7·DIR', span: 'span-4', more: { href: '#/s/startups', text: 'Directory' }, body: atlasHTML(false) })}
      ${moduleHTML({ cat: 'wire', span: 'span-4', more: { href: '#/s/wire', text: `All ${count('wire')}` }, body: listHTML(diversify(by('wire'), 1, 8, used), { featured: count('wire') > 0,  tags: true }) })}
      ${moduleHTML({ cat: 'analysis', span: 'span-4', more: { href: '#/s/analysis', text: `All ${count('analysis')}` }, body: listHTML(diversify(by('analysis'), 1, 6, used), { featured: count('analysis') > 0,  dek: true }) })}
      ${moduleHTML({ cat: 'papers', span: 'span-4', more: { href: '#/s/papers', text: `All ${count('papers')}` }, sub: 'New on arXiv', body: listHTML(preprints, { compact: true }) })}
      ${moduleHTML({ title: 'Most Cited, Last 120 Days', block: 'D3·R', span: 'span-6', sub: 'Hardware & architecture papers ranked by citations (OpenAlex)', body: listHTML(cited, { ranked: true, compact: true }) })}
      ${moduleHTML({ cat: 'journals', span: 'span-6', more: { href: '#/s/journals', text: `All ${count('journals')}` }, body: listHTML(diversify(by('journals'), 1, 8, used), { compact: true }) })}
      ${moduleHTML({ cat: 'linkedin', span: 'span-6', more: { href: '#/s/linkedin', text: 'Open' }, body: linkedinHTML(false) })}
      ${moduleHTML({ cat: 'reference', span: 'span-6', body: shelfHTML() })}
    </div>`;
}

function linkedinHTML(full) {
  const pages = allSources().filter((s) => s.category === 'linkedin' && s.type === 'link' && !state.hidden.has(s.id));
  const posts = [...state.myPosts.map((p) => ({ ...p, local: true })), ...(state.linkedin.posts || [])]
    .filter((p) => !state.filters.companies.size || state.filters.companies.has(p.company));
  const cos = Object.keys(state.reg.taxonomy.companies);
  return `
    <p class="module-sub">Follow the company pages, and pin posts worth keeping.</p>
    <div class="pill-row">${pages.map((p) => `<a class="pill" ${ext(p.url)}><b>in/</b>${esc(p.name)} ↗</a>`).join('')}</div>
    ${posts.length ? `<ol class="stories">${posts.slice(0, full ? 200 : 5).map((p) => `
      <li class="story compact">
        <div class="kicker"><span class="src">${esc(p.company || 'LinkedIn')}</span>${p.date ? `<time>${esc(p.date)}</time>` : ''}${p.local ? '<span>Pinned in this browser</span>' : ''}
          ${p.local ? `<button type="button" class="x" data-remove-post="${esc(p.url)}" aria-label="Remove pinned post">×</button>` : ''}</div>
        <h3><a ${ext(p.url)}>${esc(p.note || p.url)}</a></h3>
      </li>`).join('')}</ol>` : `<p class="empty">No pinned posts yet. Paste a LinkedIn post link below to pin it.</p>`}
    <form class="inline-form" data-form="pin">
      <label class="sr-only" for="pinUrl">LinkedIn post URL</label>
      <input id="pinUrl" name="url" type="url" required placeholder="https://www.linkedin.com/posts/…">
      <button class="btn" type="submit">Pin</button>
      <label class="sr-only" for="pinNote">Note</label>
      <input id="pinNote" name="note" type="text" placeholder="Headline or note (optional)">
      <select name="company" aria-label="Company"><option value="">Company…</option>${cos.map((c) => `<option>${esc(c)}</option>`).join('')}</select>
    </form>`;
}

const REGION = (c) => /US|Canada/.test(c) ? 'Americas' : /Israel/.test(c) ? 'Israel' : /Japan|Korea|China|India|Taiwan|Asia/.test(c) ? 'Asia' : 'Europe';
function atlasHTML(full) {
  const atlas = state.reg.startupAtlas || [];
  const regions = ['Americas', 'Europe', 'Israel', 'Asia'];
  if (!full) {
    return `<p class="module-sub">${atlas.length} startups tracked · ● has its own feed</p>
      <div class="atlas">${regions.map((r) => `<div><h4>${r}</h4><p>${atlas.filter((a) => REGION(a.country) === r)
        .map((a) => `<a ${ext(a.url)} title="${esc(a.country)} · ${esc(a.focus)}">${esc(a.name)}${a.feed ? '<i>●</i>' : ''}</a>`).join(', ')}</p></div>`).join('')}</div>`;
  }
  return `<section class="reg-group"><h3><span class="blk-label">S7·DIR</span>Startup Atlas <span class="mono" style="font-size:11px;color:var(--muted)">${atlas.length}</span></h3>
    <p class="module-sub">${esc(state.reg.startupAtlasNote || '')}</p>
    <div class="table-scroll"><table class="reg"><thead><tr><th>Startup</th><th>Country</th><th>Focus</th><th>Feed</th></tr></thead><tbody>
    ${[...atlas].sort((a, b) => REGION(a.country).localeCompare(REGION(b.country)) || a.name.localeCompare(b.name)).map((a) => `<tr>
      <td class="name"><a ${ext(a.url)}>${esc(a.name)}</a></td><td>${esc(a.country)}</td><td>${esc(a.focus)}</td>
      <td>${a.feed ? '<span class="badge ok">Own feed</span>' : '<span class="badge off">Via news search</span>'}</td></tr>`).join('')}
    </tbody></table></div></section>`;
}

function shelfHTML() {
  const refs = allSources().filter((s) => s.category === 'reference' && !state.hidden.has(s.id));
  return `<ul class="shelf">${refs.map((s) => `<li><a ${ext(s.url)}>${esc(s.name)}</a>${s.status === 'blocked' ? '<span class="badge warn" title="This site blocks automated readers">no feed</span>' : ''}</li>`).join('')}</ul>`;
}

function renderSection(cat) {
  const c = categories()[cat];
  if (!c) { location.hash = '#/'; return; }
  let body;
  if (cat === 'linkedin') body = `<div style="max-width:760px">${linkedinHTML(true)}</div>`;
  else if (cat === 'reference') body = shelfHTML();
  else {
    let items = filtered().filter((i) => i.category === cat);
    const total = items.length;
    items = items.slice(0, state.sectionLimit);
    const groups = new Map();
    items.forEach((i) => { const k = dayLabel(i.published); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
    body = total ? [...groups].map(([day, its]) => `
        <h3 class="day-head">${esc(day)} <span style="color:var(--muted)">· ${its.length}</span></h3>
        <ol class="stories section-list">${its.map((i) => storyHTML(i, { dek: cat !== 'journals', tags: true })).join('')}</ol>`).join('')
      + (total > items.length ? `<button class="btn secondary load-more" type="button" data-more>Show more (${total - items.length} left)</button>` : '')
      : `<p class="empty">Nothing in ${esc(c.label)} matches your filters.</p>`;
  }
  const srcs = allSources().filter((s) => s.category === cat && s.enabled !== false).map((s) => s.name);
  $('#main').innerHTML = `
    <header class="page-head">
      <div><span class="blk-label">${esc(c.block)} · SECTION</span><h2>${esc(c.label)}</h2></div>
      <p>${esc(CAT_DESC[cat] || '')}${srcs.length ? ` From ${esc(srcs.slice(0, 6).join(', '))}${srcs.length > 6 ? ` and ${srcs.length - 6} more` : ''}.` : ''}</p>
    </header>${body}${cat === 'startups' ? atlasHTML(true) : ''}`;
}

function statusBadge(s) {
  if (s.local) return '<span class="badge warn">Local · not collected yet</span>';
  if (s.type === 'link') {
    if (s.status === 'blocked') return '<span class="badge warn" title="The site refuses automated readers">Link · feed blocked</span>';
    if (s.status === 'unverified') return '<span class="badge off" title="Link not checked automatically (LinkedIn blocks bots)">Link · please check</span>';
    return '<span class="badge off">Link only</span>';
  }
  if (s.enabled === false) return '<span class="badge off">Off · optional</span>';
  const st = state.feed.status?.[s.id];
  if (!st) return '<span class="badge off">Not run yet</span>';
  if (!st.ok) return `<span class="badge warn" title="${esc(st.error || '')}">Error</span>`;
  return `<span class="badge ok">Live · ${st.count}</span>${s.status === 'aggregator' ? ' <span class="badge off" title="Google News search">Aggregator</span>' : ''}`;
}

function renderSources() {
  const srcs = allSources();
  const cats = categories();
  const live = srcs.filter((s) => state.feed.status?.[s.id]?.ok).length;
  const reviewed = srcs.filter((s) => state.review[s.id]).length;
  const groups = Object.keys(cats).map((c) => [c, srcs.filter((s) => s.category === c)]).filter(([, l]) => l.length);
  const opts = Object.entries(cats).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');

  $('#main').innerHTML = `
    <header class="page-head">
      <div><span class="blk-label">CTL · SOURCES DESK</span><h2>Sources Desk</h2></div>
      <p>Every source the Ledger reads. Mark each one <b>Keep</b> or <b>Drop</b>, add your own, then send the review back. Your marks are saved in this browser.</p>
    </header>
    <div class="stats">
      <div class="stat"><b>${srcs.length}</b><span>Sources</span></div>
      <div class="stat"><b>${live}</b><span>Live feeds</span></div>
      <div class="stat"><b>${state.feed.items.length}</b><span>Items this edition</span></div>
      <div class="stat"><b>${state.mine.length}</b><span>Your additions</span></div>
      <div class="stat"><b>${reviewed}/${srcs.length}</b><span>Reviewed</span></div>
    </div>
    <div class="desk-layout">
      <div>
        ${groups.map(([c, list]) => `
          <section class="reg-group">
            <h3><span class="blk-label">${esc(cats[c].block)}</span>${esc(cats[c].label)} <span class="mono" style="font-size:11px;color:var(--muted)">${list.length}</span></h3>
            <div class="table-scroll"><table class="reg">
              <thead><tr><th>Source</th><th>Covers</th><th>Status</th><th>Your review</th><th>Show</th></tr></thead>
              <tbody>${list.map((s) => `
                <tr class="${state.hidden.has(s.id) ? 'is-hidden' : ''}">
                  <td class="name"><a ${ext(s.url)}>${esc(s.name)}</a>
                    ${s.feed && s.type !== 'openalex' ? `<br><a class="feedlink" ${ext(s.feed)}>${esc(s.feed.replace(/^https?:\/\//, '').slice(0, 64))}</a>` : ''}
                    ${s.note ? `<span class="note">${esc(s.note)}</span>` : ''}
                    ${s.local ? `<button type="button" class="x" data-remove-source="${esc(s.id)}" title="Remove this local source">Remove ×</button>` : ''}</td>
                  <td>${(s.companies || []).map((x) => `<span class="badge off">${esc(x)}</span>`).join(' ')}${s.filter ? ' <span class="badge off" title="Only on-topic items are kept">Filtered</span>' : ''}${s.openAccess ? ' <span class="badge oa">OA</span>' : ''}</td>
                  <td>${statusBadge(s)}</td>
                  <td class="ctl"><span class="seg" role="group" aria-label="Review ${esc(s.name)}">
                    <button type="button" class="keep" data-review="keep" data-id="${esc(s.id)}" aria-pressed="${state.review[s.id] === 'keep'}">Keep</button>
                    <button type="button" class="drop" data-review="drop" data-id="${esc(s.id)}" aria-pressed="${state.review[s.id] === 'drop'}">Drop</button>
                  </span></td>
                  <td class="ctl"><label class="switch"><input type="checkbox" data-hide-id="${esc(s.id)}" ${state.hidden.has(s.id) ? '' : 'checked'}> on page</label></td>
                </tr>`).join('')}</tbody>
            </table></div>
          </section>`).join('')}
      </div>
      <aside>
        <div class="panel">
          <h3>Add a source</h3>
          <p>It appears here right away. Feeds are collected once the source is added to <code>data/sources.json</code> in the repository, which <b>Propose on GitHub</b> and <b>Download</b> help with.</p>
          <form data-form="add-source">
            <label class="field"><span>Name *</span><input type="text" name="name" required maxlength="80" placeholder="e.g. Cerebras Blog"></label>
            <label class="field"><span>Website URL *</span><input type="url" name="url" required placeholder="https://…"></label>
            <label class="field"><span>Feed URL (RSS / Atom, optional)</span><input type="url" name="feed" placeholder="https://…/feed"></label>
            <label class="field"><span>Section</span><select name="category">${opts}</select></label>
            <label class="field"><span>Companies (comma-separated)</span><input type="text" name="companies" placeholder="NVIDIA, TSMC"></label>
            <label class="field"><span>Note</span><input type="text" name="note" maxlength="200"></label>
            <div class="actions"><button class="btn" type="submit">Add source</button></div>
            <div class="toast" id="addToast" role="status"></div>
          </form>
        </div>
        <div class="panel">
          <h3>Send your review</h3>
          <p>${reviewed} of ${srcs.length} reviewed: ${srcs.filter((s) => state.review[s.id] === 'keep').length} keep, ${srcs.filter((s) => state.review[s.id] === 'drop').length} drop. Copy the summary and paste it into the chat, or file it as an issue on the repository.</p>
          <div class="actions">
            <button class="btn" type="button" data-action="copy-review">Copy review</button>
            <button class="btn secondary" type="button" data-action="propose">Propose on GitHub</button>
            <button class="btn secondary" type="button" data-action="download-sources">Download sources.json</button>
          </div>
          <div class="toast" id="reviewToast" role="status"></div>
        </div>
      </aside>
    </div>`;
}

/* ---------- review export ---------- */
function reviewText() {
  const srcs = allSources();
  const line = (s) => `- ${s.name} (${s.id})${s.feed ? ` — ${s.feed}` : s.url ? ` — ${s.url}` : ''}`;
  const keep = srcs.filter((s) => state.review[s.id] === 'keep');
  const drop = srcs.filter((s) => state.review[s.id] === 'drop');
  const none = srcs.filter((s) => !state.review[s.id] && !s.local);
  return [
    '## Silicon Ledger — source review',
    `Keep (${keep.length}):`, ...keep.map(line), '',
    `Drop (${drop.length}):`, ...drop.map(line), '',
    `Added by me (${state.mine.length}):`, ...state.mine.map((s) => `- ${s.name} | section: ${s.category} | site: ${s.url}${s.feed ? ` | feed: ${s.feed}` : ''}${s.companies?.length ? ` | companies: ${s.companies.join(', ')}` : ''}${s.note ? ` | note: ${s.note}` : ''}`), '',
    `Not reviewed (${none.length}):`, ...none.map((s) => `- ${s.name} (${s.id})`),
  ].join('\n');
}
function mergedRegistry() {
  const drop = new Set(Object.entries(state.review).filter(([, v]) => v === 'drop').map(([k]) => k));
  const sources = [...state.reg.sources.filter((s) => !drop.has(s.id)), ...state.mine.map(({ local, ...s }) => ({ ...s, status: s.feed ? 'unverified' : 'link-only' }))];
  return { ...state.reg, sources };
}
function toast(id, msg) { const t = $(id); if (t) { t.textContent = msg; setTimeout(() => { if (t.textContent === msg) t.textContent = ''; }, 6000); } }

/* ---------- routing ---------- */
function parseRoute() {
  const h = location.hash.replace(/^#\/?/, '');
  if (h.startsWith('s/')) return { view: 'section', cat: h.slice(2) };
  if (h === 'sources') return { view: 'sources' };
  return { view: 'front' };
}
function renderMain() {
  const r = state.route;
  if (r.view === 'section') renderSection(r.cat);
  else if (r.view === 'sources') renderSources();
  else renderFront();
}
function onRoute() {
  state.route = parseRoute();
  state.sectionLimit = 60;
  renderNavState(); renderFilters(); renderMain();
  window.scrollTo({ top: 0 });
}

/* ---------- theme ---------- */
function updateThemeLabel() {
  const t = document.documentElement.dataset.theme;
  $('#themeName').textContent = t === 'litho' ? 'Paper' : 'Litho';
}
$('#themeToggle').addEventListener('click', () => {
  const t = document.documentElement.dataset.theme === 'litho' ? 'paper' : 'litho';
  document.documentElement.dataset.theme = t; store.set(KEYS.theme, t); updateThemeLabel();
});

/* ---------- events ---------- */
function rerender() { renderFilters(); renderMain(); }

document.addEventListener('click', async (e) => {
  const t = e.target.closest('button, [data-company]');
  if (!t) return;
  const f = state.filters;
  if (t.dataset.company) {
    const c = t.dataset.company; f.companies.has(c) ? f.companies.delete(c) : f.companies.add(c); return rerender();
  }
  if (t.dataset.topic) { const k = t.dataset.topic; f.topics.has(k) ? f.topics.delete(k) : f.topics.add(k); return rerender(); }
  if (t.dataset.window) { f.window = t.dataset.window; return rerender(); }
  if (t.hasAttribute('data-clear')) {
    f.companies.clear(); f.topics.clear(); f.window = 'all'; f.q = ''; $('#q').value = ''; return rerender();
  }
  if (t.hasAttribute('data-more')) { state.sectionLimit += 60; return renderMain(); }
  if (t.dataset.review) {
    const id = t.dataset.id, v = t.dataset.review;
    if (state.review[id] === v) delete state.review[id]; else state.review[id] = v;
    store.set(KEYS.review, state.review); return renderMain();
  }
  if (t.dataset.removeSource) {
    state.mine = state.mine.filter((s) => s.id !== t.dataset.removeSource); store.set(KEYS.mine, state.mine);
    indexSources(); return renderMain();
  }
  if (t.dataset.removePost) {
    state.myPosts = state.myPosts.filter((p) => p.url !== t.dataset.removePost); store.set(KEYS.posts, state.myPosts); return renderMain();
  }
  const action = t.dataset.action;
  if (action === 'copy-review') {
    const text = reviewText();
    try { await navigator.clipboard.writeText(text); toast('#reviewToast', 'Review copied. Paste it into the chat.'); }
    catch { download('source-review.md', text, 'text/markdown'); toast('#reviewToast', 'Clipboard unavailable, so the review was downloaded as a file.'); }
  }
  if (action === 'download-sources') {
    download('sources.json', JSON.stringify(mergedRegistry(), null, 2) + '\n', 'application/json');
    toast('#reviewToast', 'Downloaded. Replace data/sources.json in the repository with it.');
  }
  if (action === 'propose') {
    const repo = repoSlug();
    if (!repo) { toast('#reviewToast', 'No GitHub repository is known yet. Set "site.repo" in data/sources.json, or copy the review instead.'); return; }
    const body = reviewText().slice(0, 6000);
    const url = `https://github.com/${repo}/issues/new?labels=source-review&title=${encodeURIComponent('Source review / new sources')}&body=${encodeURIComponent(body)}`;
    window.open(url, '_blank', 'noopener');
  }
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.hideId) {
    const id = t.dataset.hideId;
    t.checked ? state.hidden.delete(id) : state.hidden.add(id);
    store.set(KEYS.hidden, [...state.hidden]);
    t.closest('tr')?.classList.toggle('is-hidden', !t.checked);
  }
});

document.addEventListener('submit', (e) => {
  const form = e.target;
  if (form.dataset.form === 'pin') {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    let host = '';
    try { host = new URL(d.url).hostname; } catch { /* invalid */ }
    if (!/(^|\.)linkedin\.com$/.test(host)) { alert('Please paste a linkedin.com link.'); return; }
    if (state.myPosts.some((p) => p.url === d.url)) return;
    state.myPosts.unshift({ url: d.url, note: (d.note || '').trim(), company: d.company || '', date: new Date().toISOString().slice(0, 10) });
    store.set(KEYS.posts, state.myPosts); renderMain();
  }
  if (form.dataset.form === 'add-source') {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    if (!isHttpUrl(d.url) || (d.feed && !isHttpUrl(d.feed))) { toast('#addToast', 'URLs must start with http:// or https://'); return; }
    const s = {
      id: `my-${slug(d.name)}-${Math.random().toString(36).slice(2, 6)}`,
      name: d.name.trim(), category: d.category, type: d.feed ? 'rss' : 'link', url: d.url.trim(),
      ...(d.feed ? { feed: d.feed.trim() } : {}),
      companies: d.companies ? d.companies.split(',').map((x) => x.trim()).filter(Boolean) : [],
      enabled: true, status: 'local', ...(d.note ? { note: d.note.trim() } : {}),
    };
    state.mine.push(s); store.set(KEYS.mine, state.mine); indexSources();
    renderMain(); toast('#addToast', `Added "${s.name}". It is saved in this browser.`);
  }
});

let qTimer;
$('#q').addEventListener('input', (e) => {
  clearTimeout(qTimer);
  qTimer = setTimeout(() => {
    state.filters.q = e.target.value.trim();
    if (state.route.view === 'sources') { location.hash = '#/'; return; }
    rerender();
  }, 160);
});

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function indexSources() { srcIndex = new Map(allSources().map((s) => [s.id, s])); }

/* ---------- refresh ----------
   ↻ Refresh       reloads the latest published edition now.
   Collect now ↗   opens the GitHub Actions workflow so the owner can run the collector immediately;
                   this page then watches for the new edition and loads it when it is deployed.
   Background      every 5 minutes (and when the tab regains focus) the page checks for a newer edition,
                   e.g. from the 3-hourly run, and offers to load it. */
const CHECK_EVERY = 5 * 60e3, WATCH_EVERY = 30e3, WATCH_FOR = 15 * 60e3;
let statusTimer, watchTimer;

function showUpdated() {
  const el = $('#updated'), gen = state.feed?.generated;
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
  if (state.pendingFeed) {
    n.hidden = false;
    n.innerHTML = `<b>New edition available</b> · collected ${esc(ago(state.pendingFeed.generated))}<button type="button" class="linkish" data-load-edition>Load it</button>`;
  } else if (state.feed.snapshot) {
    n.hidden = false;
    n.innerHTML = `<b>Preview edition</b> · ${state.feed.items.length} headlines from a one-time snapshot`;
  } else n.hidden = true;
}
async function fetchLatestFeed() {
  // query string bypasses the Pages CDN cache (max-age 10 min)
  const r = await fetch(`data/feed.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!r.ok) throw new Error(r.status);
  return r.json();
}
const isNewer = (f) => !!f?.generated && (!state.feed.generated || new Date(f.generated) > new Date(state.feed.generated));
function applyFeed(feed) {
  feed.items = (feed.items || []).filter((i) => i && i.title && i.url);
  state.feed = feed; state.pendingFeed = null;
  renderChrome(); renderNavState(); renderFilters(); renderMain();
}
async function manualRefresh() {
  const btn = $('#refreshBtn');
  if (btn.disabled) return;
  btn.disabled = true; btn.dataset.busy = '';
  flashStatus('Checking…', 60e3);
  try {
    const f = await fetchLatestFeed();
    if (isNewer(f)) { applyFeed(f); flashStatus('New edition loaded'); }
    else { state.pendingFeed = null; renderNotice(); renderMain(); flashStatus(`Up to date · ${ago(state.feed.generated)}`); }
  } catch {
    flashStatus('Could not reach the site. Try again.');
  } finally {
    btn.disabled = false; delete btn.dataset.busy;
  }
}
async function backgroundCheck() {
  if (document.hidden || state.pendingFeed) return;
  try {
    const f = await fetchLatestFeed();
    if (isNewer(f)) { state.pendingFeed = f; renderNotice(); }
    else showUpdated();
  } catch { /* offline: try again later */ }
}
function watchForNewEdition(msg = 'Collecting… ready in ~3–5 min') {
  clearInterval(watchTimer);
  const started = Date.now(), link = $('#collectNow');
  link.dataset.busy = '';
  flashStatus(msg, WATCH_FOR);
  watchTimer = setInterval(async () => {
    try {
      const f = await fetchLatestFeed();
      if (isNewer(f)) {
        clearInterval(watchTimer); delete link.dataset.busy;
        applyFeed(f); flashStatus('Fresh stories loaded');
        return;
      }
    } catch { /* keep waiting */ }
    if (Date.now() - started > WATCH_FOR) {
      clearInterval(watchTimer); delete link.dataset.busy;
      flashStatus('No new edition yet. Check the Actions run.', 8000);
    }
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
  setInterval(showUpdated, 60e3); // keep "Updated Xm ago" honest
  document.addEventListener('visibilitychange', () => { if (!document.hidden) backgroundCheck(); });
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-load-edition]') && state.pendingFeed) { applyFeed(state.pendingFeed); flashStatus('New edition loaded'); }
});

/* ---------- boot ---------- */
async function getJSON(path, fallback) {
  try {
    const r = await fetch(path, { cache: 'no-cache' });
    if (!r.ok) throw new Error(r.status);
    return await r.json();
  } catch (err) {
    if (fallback !== undefined) return fallback;
    throw err;
  }
}

(async function boot() {
  drawWafer();
  try {
    const [reg, feed, linkedin] = await Promise.all([
      getJSON('data/sources.json'), getJSON('data/feed.json', { items: [], status: {} }), getJSON('data/linkedin.json', { posts: [] }),
    ]);
    state.reg = reg; state.feed = feed; state.linkedin = linkedin;
    state.feed.items = (feed.items || []).filter((i) => i && i.title && i.url);
    indexSources();
    const repo = repoSlug();
    if (repo) { const a = $('#repoLink'); a.href = `https://github.com/${repo}`; a.textContent = 'GitHub repository'; a.target = '_blank'; a.rel = 'noopener'; }
    renderChrome();
    window.addEventListener('hashchange', onRoute);
    onRoute();
    setupRefresh();
  } catch (err) {
    $('#main').innerHTML = `<p class="loading">Could not load the data files (${esc(err.message)}). If you opened index.html straight from disk, serve the folder instead: <code>python -m http.server</code>.</p>`;
  }
})();
