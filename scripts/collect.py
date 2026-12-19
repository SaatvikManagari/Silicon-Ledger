"""Collector for the main paper.
Reads data/sources.json, fetches every enabled feed, tags and filters items, merges them with the
previous data/feed.json (so stories don't vanish when a feed rolls over, and a failing source keeps its
last good items), and writes data/feed.json. Business headlines are dropped on purpose: they belong to
the separate Business page (scripts/collect_business.py).

Run: python scripts/collect.py
"""
import concurrent.futures as cf
import hashlib
import json
import re
import sys
from datetime import timedelta

from common import (NOW, age_days, fetch, is_google_news, kw, load_json, parse_feed, path, save_json,
                    split_publisher, strip, date_of, title_key)
from technical import Gate

REG = load_json(path("data", "sources.json"))
TAX = REG["taxonomy"]
COMP = {k: [kw(w) for w in v] for k, v in TAX["companies"].items()}
TOPIC = {k: [kw(w) for w in v] for k, v in TAX["topics"].items()}
EXCL = [kw(w) for w in TAX.get("exclude", [])]
BIZ = [kw(w) for w in TAX.get("businessExclude", [])]
GATE = Gate(TAX["technical"])
BOILERPLATE = re.compile(r"^(publication information|table of contents|information for authors|editorial board|front cover|back cover|blank page|ieee .{0,60}(society|information)|call for papers)", re.I)

# How long items stay in the paper, and how many per source.
RETAIN_DAYS = {"newsroom": 30, "wire": 14, "analysis": 120, "startups": 120, "papers": 21, "journals": 150}
CAP = {"newsroom": 25, "wire": 25, "analysis": 25, "startups": 25, "papers": 40, "journals": 40}
TOTAL_CAP = 3000


def tag(text, base):
    companies = list(dict.fromkeys(base + [k for k, ps in COMP.items() if any(p.search(text) for p in ps)]))
    topics = [k for k, ps in TOPIC.items() if any(p.search(text) for p in ps)]
    return companies, topics


def admit(source, title, summary):
    """The paper's editorial rule: technical stories only. Also re-applied to stored items on every run."""
    gate = source.get("gate", "strict")
    if BOILERPLATE.search(title):
        return False
    if gate != "open" and any(p.search(title) for p in BIZ):
        return False  # business news lives on the separate Business page
    text = f"{title} {summary or ''}"
    if source.get("filter"):
        if any(p.search(text) for p in EXCL):
            return False
        _, t = tag(text, [])
        if not set(t) & set(source.get("filterTopics", ["semiconductors", "architecture", "electronics"])):
            return False
    return GATE.check(title, summary, gate)[0]


STOP = set("a an the of to in on for with and or its it is as at by from new first next gen says say will be how why what "
           "news ai chip chips semiconductor technology inc launches unveils begins targets platform memory".split())


def story_words(title):
    return {w for w in re.findall(r"[a-z0-9]+", title.lower()) if w not in STOP and len(w) > 1}


def same_story(a, b):
    """Two headlines about one event: at least 3 shared distinctive words covering half of the shorter headline."""
    shared = len(a & b)
    return shared >= 3 and shared >= 0.5 * min(len(a), len(b))


def rows_for(source):
    if source["type"] == "openalex":
        since = (NOW - timedelta(days=120)).date().isoformat()
        data = json.loads(fetch(source["feed"].replace("{since}", since)))
        rows = []
        for w in data.get("results", []):
            loc = (w.get("primary_location") or {}).get("source") or {}
            rows.append({"title": strip(w.get("title"), 300), "url": w.get("doi") or w.get("id"),
                         "date": date_of(w.get("publication_date")), "summary": "", "via": loc.get("display_name"),
                         "citations": w.get("cited_by_count", 0), "oa": (w.get("open_access") or {}).get("is_oa")})
        return rows
    return parse_feed(fetch(source["feed"]))


def collect(source):
    try:
        rows = rows_for(source)
    except Exception as e:  # noqa: BLE001 - one bad feed must not stop the run
        return source, None, f"{type(e).__name__}: {str(e)[:120]}"
    cat = source["category"]
    items = []
    for r in rows:
        url = (r.get("url") or "").strip()
        if not r.get("title") or not url.startswith("http"):
            continue
        if r.get("date") and (NOW - r["date"]).days > RETAIN_DAYS.get(cat, 30):
            continue
        title, via = r["title"], r.get("via")
        if is_google_news(source):
            title, via = split_publisher(title)
        summary = "" if is_google_news(source) else (r.get("summary") or "")
        if not admit(source, title, summary):
            continue
        text = f"{title} {summary}"
        companies, topics = tag(text, source.get("companies", []))
        it = {"id": hashlib.sha1(url.encode()).hexdigest()[:12], "title": title, "url": url,
              "source": source["id"], "category": cat,
              "published": r["date"].isoformat() if r.get("date") else None,
              "summary": summary,
              "companies": companies, "topics": topics}
        if via and (is_google_news(source) or source["type"] == "openalex"):
            it["via"] = via
        if "citations" in r:
            it["citations"] = r["citations"]
            it["openAccess"] = bool(r.get("oa"))
        items.append(it)
        if len(items) >= CAP.get(cat, 25):
            break
    return source, items, None


def main():
    prev = load_json(path("data", "feed.json"), {}) or {}
    prev_items = {} if prev.get("snapshot") else {i["id"]: i for i in prev.get("items", [])}
    prev_status = prev.get("status", {})
    todo = [s for s in REG["sources"] if s.get("enabled") and s["type"] in ("rss", "openalex")]
    enabled = {s["id"] for s in todo}
    now_iso = NOW.isoformat(timespec="seconds")

    with cf.ThreadPoolExecutor(16) as ex:
        results = list(ex.map(collect, todo))

    status, merged = {}, {}
    for source, items, err in results:
        sid, cat = source["id"], source["category"]
        old = [i for i in prev_items.values() if i["source"] == sid and admit(source, i["title"], i.get("summary"))]
        if err:
            st = {"ok": False, "error": err, "lastOk": prev_status.get(sid, {}).get("lastOk")}
            keep = old  # keep last good items for a failing source
        else:
            st = {"ok": True, "lastOk": now_iso}
            for it in items:
                it["seen"] = prev_items.get(it["id"], {}).get("seen", now_iso)
            new_ids = {i["id"] for i in items}
            keep = items + [i for i in old if i["id"] not in new_ids]
        keep = [i for i in keep if age_days(i) <= RETAIN_DAYS.get(cat, 30)]
        keep.sort(key=lambda i: i.get("published") or i.get("seen") or "", reverse=True)
        keep = keep[: CAP.get(cat, 25) * 2]
        st["count"] = len(keep)
        status[sid] = st
        for i in keep:
            merged[i["id"]] = i

    # drop sources that were disabled or removed from the registry
    items = [i for i in merged.values() if i["source"] in enabled]
    # de-duplicate the same story across feeds: direct feeds first, then news-search results, which are
    # also dropped when they only rewrite a story already in (published within 5 days of it)
    order = {s["id"]: (is_google_news(s), n) for n, s in enumerate(REG["sources"])}
    items.sort(key=lambda i: i.get("published") or i.get("seen") or "", reverse=True)
    items.sort(key=lambda i: order[i["source"]])
    seen_titles, stories, uniq = set(), [], []
    for i in items:
        k = title_key(i["title"])
        if k in seen_titles:
            continue
        if i["category"] not in ("papers", "journals"):
            words, age = story_words(i["title"]), age_days(i)
            if order[i["source"]][0] and any(abs(age - a) <= 5 and same_story(words, w) for w, a in stories):
                continue
            stories.append((words, age))
        seen_titles.add(k)
        uniq.append(i)
    uniq.sort(key=lambda i: i.get("published") or i.get("seen") or "", reverse=True)
    uniq = uniq[:TOTAL_CAP]

    save_json(path("data", "feed.json"), {"generated": now_iso, "snapshot": False, "status": status, "items": uniq})
    bad = [k for k, v in status.items() if not v["ok"]]
    print(f"paper: {len(uniq)} items from {len(status) - len(bad)}/{len(status)} sources")
    for k in bad:
        print(f"  failed: {k}: {status[k]['error']}")
    if len(bad) == len(status):
        sys.exit("every source failed")


if __name__ == "__main__":
    main()
