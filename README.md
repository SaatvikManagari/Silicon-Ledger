# The Silicon Ledger

A newspaper-style digest of semiconductor, computer-architecture and electronics news, papers and analysis. Sources include company newsrooms (NVIDIA, AMD, Intel, IBM, Arm, Samsung, SK hynix…), the trade press, independent analysts, arXiv, IEEE/ACM journals and open-access journals.

It is a plain static site with no build step, so it runs on **GitHub Pages** as is.

There are two separate editions:

- **The paper** (`index.html`): technology news, analysis, startups, papers and journals. Business stories (stocks, earnings, deals, funding, investment) are filtered out of it on purpose.
- **Business & Markets** (`business.html`): deals and acquisitions, funding and IPOs, earnings, fab investment, a markets wire, and market data with charts for 34 chip companies. It has its own sources, data files and script, and shares no stories with the paper. Only a link connects the two.

```
index.html              page shell (masthead, nav, ticker)
assets/css/style.css    "newsprint" and "litho" (dark) themes
assets/js/app.js        rendering, filters, Sources Desk, add-source form
assets/img/wafer.svg    favicon
data/sources.json       source registry + keyword taxonomy (edit this to add/remove sources)
data/feed.json          collected items (currently a one-time preview snapshot)
data/linkedin.json      LinkedIn posts pinned by hand
business.html           Business & Markets supplement (separate edition)
assets/js/business.js   its rendering and charts (self-contained)
assets/css/business.css its styles and validated chart palette
data/business/          its own sources.json, feed.json and markets.json
SOURCES_REVIEW.md       the proposed source list, for review
.nojekyll               tells GitHub Pages to serve files as is
```

## Preview locally

The page loads JSON with `fetch`, so it must be served over HTTP. Opening `index.html` straight from disk will not work.

```powershell
python -m http.server 8417
```

Then open http://localhost:8417.

## Live site and automation

- Repository: https://github.com/SaatvikManagari/Silicon-Ledger
- Site: https://saatvikmanagari.github.io/Silicon-Ledger/

`.github/workflows/update.yml` runs **about every 3 hours** (and on demand from the Actions tab). GitHub skips many scheduled runs, so it tries every 30 minutes, and `scripts/due.py` lets a try through only when the last edition is nearly 3 hours old:

1. `scripts/collect.py` refreshes the paper (`data/feed.json`).
2. `scripts/collect_business.py` refreshes the Business page (`data/business/feed.json` and `markets.json`). It reads only the business registry.
3. Changed data is committed, and the site is deployed to GitHub Pages.

Each collector merges with the previous data. Stories stay for a set time instead of vanishing when a feed rolls over, and a source that fails keeps its last good items. Its error shows on the Sources Desk. Pushing code to `main` also redeploys the site.

**Refreshing by hand.** Each page header has two controls:
- **↻ Refresh** loads the latest published edition straight away, without reloading the page.
- **⚡ Collect now** (owner only) starts a collection run straight from the page. The page then checks every 30 seconds and loads the new edition when it's published, usually within 3–5 minutes. The button only appears in a browser that holds the owner key. To set it up, click **Owner** in the page footer and paste a GitHub fine-grained token with *Repository access: only Silicon-Ledger* and *Permissions → Actions: Read and write*. The key is stored only in that browser (`localStorage`) and is sent only to `api.github.com`. Remove it from the same dialog, or revoke it on GitHub at any time. Without a key, use **Actions → Collect and publish → Run workflow** on GitHub.

Open pages also check for a newer edition every 5 minutes, and whenever you return to the tab. When one is found, a "New edition available · Load it" banner appears.

Pages must be set to **Settings → Pages → Source: GitHub Actions**. The setup already did this.

To run a collector by hand: `python scripts/collect.py` or `python scripts/collect_business.py` (Python 3.10+, no packages needed).

## Technical stories only

The main paper carries engineering stories only. `scripts/technical.py` checks every headline against the word lists in `data/sources.json` → `taxonomy.technical`; it drops market, policy, deal, appointment, event and gadget news, and other stories must show real engineering content. Each source has a `gate`: `open` (papers, journals), `trusted` (engineering blogs) or `strict` (everything else, the default). Stored stories are re-checked on every run, so editing the lists also cleans up old stories. News-search rewrites of a story that is already in are dropped. The Business page is not affected.

## How stories are stored

There is no database. Each run writes plain JSON files that are committed to this repository: `data/feed.json` (paper), `data/business/feed.json` and `data/business/markets.json`. A story is stored as its headline, link, source, date, tags and a short excerpt; the full article stays on the publisher's site. Stories expire by age: 14 days for the wire, 21 for preprints, 30 for newsrooms, 120 for analysis and startups, 150 for journals. Older versions of the files remain in the git history.

## Adding sources

- **On the site:** open **Sources Desk → Add a source**. The source appears at once, but is saved only in your browser. Use **Propose on GitHub** to file it as an issue, or **Download sources.json** and commit the file.
- **In the repository:** add an entry to `data/sources.json`. Fields: `id`, `name`, `category` (`newsroom | wire | analysis | papers | journals | linkedin | reference`), `type` (`rss | openalex | link`), `url`, `feed`, `companies`, `enabled`, and optionally `filter: true` for broad feeds that need keyword filtering.

## LinkedIn

LinkedIn has no public feed or API for reading company posts, and automated scraping breaks its terms. The site does two things instead:

- it links to each company's LinkedIn page;
- it lets you **pin** a post. Pins made on the page are saved in your browser. Pins added to `data/linkedin.json` are visible to everyone.

## Status

- [x] Site layout, filters, section pages, Sources Desk, add-source form, light/dark themes
- [x] Source list drafted and tested (see `SOURCES_REVIEW.md`)
- [x] Startup Watch and Startup Atlas (48 startups), plus global outlets
- [x] Separate Business & Markets page: deals, funding, earnings, investment, market charts
- [x] Sources approved (2026-12-14)
- [x] Automatic collection every 3 hours on GitHub Actions, with the paper and business collected separately
- [x] Market-data provider: Yahoo Finance chart endpoint (no key). It is unofficial, so the collector keeps the last good `markets.json` if a fetch fails
