"""Shared plumbing for the collectors: HTTP fetch, RSS/Atom parsing, keyword matching, file I/O.
Content stays separate: collect.py reads only data/sources.json, collect_business.py only data/business/sources.json."""
import html
import json
import os
import re
import ssl
import subprocess
import threading
import time
import urllib.parse
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

UA = "Mozilla/5.0 (compatible; SiliconLedgerBot/1.0)"
NOW = datetime.now(timezone.utc)
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def path(*parts):
    return os.path.join(ROOT, *parts)


def load_json(p, default=None):
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def save_json(p, data, compact=True):
    tmp = p + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        if compact:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        else:
            json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, p)


_HOST_LOCKS = {"news.google.com": threading.Lock()}  # rate-limited hosts: one request at a time


def fetch(url, timeout=40, retries=1):
    host = urllib.parse.urlsplit(url).hostname or ""
    lock = _HOST_LOCKS.get(host)
    for attempt in range(retries + 1):
        try:
            if lock:
                with lock:
                    try:
                        return _fetch(url, timeout)
                    finally:
                        time.sleep(1.5)
            return _fetch(url, timeout)
        except urllib.error.HTTPError as e:
            if attempt < retries and (e.code == 429 or e.code >= 500):
                time.sleep(6)
                continue
            raise


def _fetch(url, timeout):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/rss+xml, application/atom+xml, application/xml, application/json, text/xml, */*"})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ssl.create_default_context()) as r:
            return r.read()
    except urllib.error.URLError as e:
        if "CERTIFICATE_VERIFY_FAILED" not in str(e):
            raise
        # Some machines have a stale Python trust store; curl uses the system store and still verifies TLS.
        return subprocess.run(["curl", "-sSfL", "--max-time", str(timeout), "-A", UA, url],
                              capture_output=True, check=True).stdout


def kw(word, case_sensitive=None):
    """Whole word (optional plural s/es) unless it ends with '*' (prefix). Capitals => case-sensitive."""
    cs = any(ch.isupper() for ch in word) if case_sensitive is None else case_sensitive
    flags = 0 if cs else re.I
    if word.endswith("*"):
        pat = r"(?<![\w-])" + re.escape(word[:-1])
    else:
        pat = r"(?<![\w-])" + re.escape(word) + r"(?:s|es)?(?![\w])"
    return re.compile(pat, flags)


def strip(s, n=280):
    s = re.sub(r"<[^>]+>", " ", s or "")
    s = html.unescape(re.sub(r"\s+", " ", s)).strip()
    s = s.replace("�", "–")
    s = re.sub(r"^arXiv:\S+\s+Announce Type:\s*\S+\s*Abstract:\s*", "", s)
    return (s[: n - 1].rstrip() + "…") if len(s) > n else s


def date_of(txt):
    if not txt:
        return None
    txt = txt.strip()
    try:
        d = parsedate_to_datetime(txt)
    except Exception:
        try:
            d = datetime.fromisoformat(txt.replace("Z", "+00:00"))
        except Exception:
            return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    d = d.astimezone(timezone.utc)
    return min(d, NOW)  # clamp feeds that post-date items


def _local(tag):
    return tag.rsplit("}", 1)[-1]


def _child(el, *names):
    for n in names:
        for c in el:
            if _local(c.tag) == n and (c.text or "").strip():
                return c.text
    return None


def parse_feed(raw):
    out = []
    for el in ET.fromstring(raw).iter():
        if _local(el.tag) not in ("item", "entry"):
            continue
        link = None
        for c in el:
            if _local(c.tag) == "link":
                href = c.get("href")
                if href and c.get("rel") in (None, "alternate"):
                    link = href
                    break
                if (c.text or "").strip():
                    link = c.text.strip()
                    break
        out.append({
            "title": strip(_child(el, "title"), 300),
            "url": link,
            "date": date_of(_child(el, "pubDate", "published", "updated", "date")),
            "summary": strip(_child(el, "description", "summary", "encoded", "content")),
        })
    return out


def is_google_news(source):
    return "news.google.com" in (source.get("feed") or "")


def split_publisher(title):
    """Google News titles end with ' - Publisher'."""
    if " - " in title:
        t, pub = title.rsplit(" - ", 1)
        return t.strip(), pub.strip()
    return title, None


def title_key(title):
    return re.sub(r"\W+", "", title.lower())[:70]


def age_days(item):
    ts = item.get("published") or item.get("seen")
    if not ts:
        return 0
    return (NOW - datetime.fromisoformat(ts)).total_seconds() / 86400
