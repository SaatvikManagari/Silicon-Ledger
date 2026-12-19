"""Technical-only gate for the main paper. Word lists live in data/sources.json -> taxonomy.technical.

Each source has a 'gate':
  open     research papers and journals: everything that is on topic is technical already
  trusted  engineering blogs: kept unless the headline is clearly non-technical
  strict   everything else (default): the story must also show real engineering content

Strict score: 2 points per engineering term in the headline, 1 per extra term in the summary (max 2),
minus 2 per 'soft' business term in the headline. It needs 2 points, and at least one term in the headline
or two in the summary.
"""
import re

from common import kw


class Gate:
    def __init__(self, cfg):
        self.terms = [kw(w) for w in cfg["terms"]] + [re.compile(p, re.I) for p in cfg.get("termPatterns", [])]
        self.reject = [kw(w) for w in cfg["reject"]] + [re.compile(p, re.I) for p in cfg.get("rejectPatterns", [])]
        self.consumer = [kw(w) for w in cfg["rejectStrict"]] + [re.compile(p, re.I) for p in cfg.get("rejectStrictPatterns", [])]
        self.soft = [kw(w) for w in cfg["soft"]]

    def check(self, title, summary, gate):
        """Return (keep, reason)."""
        if gate == "open":
            return True, "open"
        for p in self.reject + (self.consumer if gate != "trusted" else []):
            m = p.search(title)
            if m:
                return False, f"reject:{m.group(0).lower()}"
        if gate == "trusted":
            return True, "trusted"
        in_title = {i for i, p in enumerate(self.terms) if p.search(title)}
        in_summary = {i for i, p in enumerate(self.terms) if p.search(summary or "")} - in_title
        score = 2 * len(in_title) + min(2, len(in_summary)) - 2 * sum(bool(p.search(title)) for p in self.soft)
        return score >= 2, f"score:{score}"
