"""Decide whether a scheduled run should collect. Prints 'true' or 'false'.

GitHub skips many scheduled runs, so the workflow tries every 30 minutes and this check keeps the real
pace at about 3 hours: it says yes only when the last edition is at least MIN_AGE minutes old.
"""
import sys
from datetime import datetime, timezone

from common import load_json, path

MIN_AGE = 165  # minutes; a little under 3 h so the try nearest the 3-hour mark counts


def due(generated, now):
    try:
        return (now - datetime.fromisoformat(generated)).total_seconds() >= MIN_AGE * 60
    except (TypeError, ValueError):
        return True  # no usable timestamp: collect


if __name__ == "__main__":
    gen = (load_json(path("data", "feed.json"), {}) or {}).get("generated")
    result = due(gen, datetime.now(timezone.utc))
    print(f"last edition: {gen}; due: {result}", file=sys.stderr)
    print(str(result).lower())
