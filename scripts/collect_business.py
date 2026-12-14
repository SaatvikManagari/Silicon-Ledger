"""Collector for the separate Business & Markets page.
Reads ONLY data/business/sources.json and writes ONLY data/business/feed.json and data/business/markets.json.
Nothing here touches the main paper.

Run: python scripts/collect_business.py          (news + market data)
     python scripts/collect_business.py news     (news only)
"""
import concurrent.futures as cf
import hashlib
import json
import re
import sys
import time
from datetime import datetime, timezone
from urllib.parse import quote

from common import (NOW, age_days, fetch, is_google_news, kw, load_json, parse_feed, path, save_json,
                    split_publisher, title_key)

REG = load_json(path("data", "business", "sources.json"))
CLASS = [(sec, [kw(w) for w in REG["classify"][sec]]) for sec in ("deals", "funding", "earnings", "investment")]
REL = [kw(w) for w in REG["relevance"]]
ALIAS = {"TSMC (ADR)": "TSMC", "UMC (ADR)": "UMC", "Samsung Electronics": "Samsung", "Arm Holdings": "Arm"}
COMPANIES = []
for c in REG["markets"]["companies"]:
    label = ALIAS.get(c["name"], c["name"])
    COMPANIES.append((label, kw(label, case_sensitive=(label == "Arm"))))
PLACEHOLDER = re.compile(r"[A-Z]{3,}_[A-Z_]{3,}")
RETAIN_DAYS, CAP, TOTAL_CAP = 30, 25, 1200


def classify(title, source):
    sec = next((k for k, ps in CLASS if any(p.search(title) for p in ps)), None)
    if sec:
        return sec
    if is_google_news(source):
        return "markets"
    return source.get("section") or "markets"


def collect(source):
    try:
        rows = parse_feed(fetch(source["feed"]))
    except Exception as e:  # noqa: BLE001
        return source, None, f"{type(e).__name__}: {str(e)[:120]}"
    items = []
    for r in rows:
        url = (r.get("url") or "").strip()
        if not r.get("title") or not url.startswith("http"):
            continue
        if r.get("date") and (NOW - r["date"]).days > RETAIN_DAYS:
            continue
        title, via = r["title"], None
        if is_google_news(source):
            title, via = split_publisher(title)
        if PLACEHOLDER.search(title):
            continue
        text = f"{title} {r.get('summary') or ''}"
        # broad feeds may match on summary; news searches must show relevance in the headline
        if not any(p.search(text if source.get("filter") else title) for p in REL):
            continue
        it = {"id": hashlib.sha1(url.encode()).hexdigest()[:12], "title": title, "url": url,
              "source": source["id"], "section": classify(title, source),
              "published": r["date"].isoformat() if r.get("date") else None,
              "summary": "" if via else (r.get("summary") or ""),
              "companies": [n for n, p in COMPANIES if p.search(text)]}
        if via:
            it["via"] = via
        items.append(it)
        if len(items) >= CAP:
            break
    return source, items, None


def news():
    prev = load_json(path("data", "business", "feed.json"), {}) or {}
    prev_items = {} if prev.get("snapshot") else {i["id"]: i for i in prev.get("items", [])}
    prev_status = prev.get("status", {})
    todo = [s for s in REG["sources"] if s.get("enabled") and s["type"] == "rss"]
    enabled = {s["id"] for s in todo}
    now_iso = NOW.isoformat(timespec="seconds")
    with cf.ThreadPoolExecutor(10) as ex:
        results = list(ex.map(collect, todo))
    status, merged = {}, {}
    for source, items, err in results:
        sid = source["id"]
        old = [i for i in prev_items.values() if i["source"] == sid]
        if err:
            st, keep = {"ok": False, "error": err, "lastOk": prev_status.get(sid, {}).get("lastOk")}, old
        else:
            st = {"ok": True, "lastOk": now_iso}
            for it in items:
                it["seen"] = prev_items.get(it["id"], {}).get("seen", now_iso)
            ids = {i["id"] for i in items}
            keep = items + [i for i in old if i["id"] not in ids]
        keep = [i for i in keep if age_days(i) <= RETAIN_DAYS]
        keep.sort(key=lambda i: i.get("published") or i.get("seen") or "", reverse=True)
        keep = keep[: CAP * 2]
        st["count"] = len(keep)
        status[sid] = st
        for i in keep:
            merged[i["id"]] = i
    order = {s["id"]: n for n, s in enumerate(REG["sources"])}
    items = sorted((i for i in merged.values() if i["source"] in enabled), key=lambda i: order.get(i["source"], 999))
    seen, uniq = set(), []
    for i in items:
        k = title_key(i["title"])
        if k not in seen:
            seen.add(k)
            uniq.append(i)
    uniq.sort(key=lambda i: i.get("published") or i.get("seen") or "", reverse=True)
    save_json(path("data", "business", "feed.json"),
              {"generated": now_iso, "snapshot": False, "status": status, "items": uniq[:TOTAL_CAP]})
    bad = [k for k, v in status.items() if not v["ok"]]
    print(f"business news: {len(uniq)} items from {len(status) - len(bad)}/{len(status)} sources")
    for k in bad:
        print(f"  failed: {k}: {status[k]['error']}")


def series(symbol):
    """Daily closes for one year from Yahoo Finance's public chart endpoint (no key; unofficial)."""
    raw = fetch(f"https://query1.finance.yahoo.com/v8/finance/chart/{quote(symbol)}?range=1y&interval=1d")
    res = json.loads(raw)["chart"]["result"][0]
    meta, ts = res["meta"], res.get("timestamp") or []
    closes = (res["indicators"].get("adjclose") or [{}])[0].get("adjclose") or res["indicators"]["quote"][0]["close"]
    pts = [(int(t // 86400), round(c, 4)) for t, c in zip(ts, closes) if c is not None]
    if len(pts) < 2:
        raise ValueError("too few points")
    return {"currency": meta.get("currency"), "exchange": meta.get("exchangeName"),
            "price": meta.get("regularMarketPrice"),
            "asOf": datetime.fromtimestamp(meta.get("regularMarketTime", 0), timezone.utc).isoformat(),
            "d": [p[0] for p in pts], "c": [p[1] for p in pts]}


def markets():
    prev = load_json(path("data", "business", "markets.json"), {}) or {}
    prev_by = {x["symbol"]: x for g in ("benchmarks", "companies") for x in prev.get(g, [])}
    out = {"generated": NOW.isoformat(timespec="seconds"), "snapshot": False, "provider": REG["markets"]["provider"],
           "benchmarks": [], "companies": [], "errors": {}}
    fresh = 0
    for group in ("benchmarks", "companies"):
        for c in REG["markets"][group]:
            try:
                out[group].append({**c, **series(c["symbol"])})
                fresh += 1
            except Exception as e:  # noqa: BLE001 - keep the last good series for this symbol
                out["errors"][c["symbol"]] = f"{type(e).__name__}: {str(e)[:100]}"
                if c["symbol"] in prev_by:
                    out[group].append({**prev_by[c["symbol"]], **c, "stale": True})
            time.sleep(0.4)  # be polite
    if fresh == 0 and prev:
        print("markets: every symbol failed; keeping the previous markets.json")
        return
    save_json(path("data", "business", "markets.json"), out)
    print(f"markets: {fresh} fresh series, {len(out['errors'])} errors {list(out['errors'])}")


if __name__ == "__main__":
    news()
    if not (len(sys.argv) > 1 and sys.argv[1] == "news"):
        markets()
