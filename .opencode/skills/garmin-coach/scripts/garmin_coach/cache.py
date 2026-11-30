"""Cache + snapshot storage for the Garmin Coach skill.

Layout (default ~/.cache/garmin-coach):
  plan.json                 normalized plan (schema_version=1)
  raw/plan_fbt.json         raw plan payload for the last fetch
  raw/event_<id>.json       raw race event payloads
  workouts/<uuid>.json      raw workout payloads (TTL-controlled)
  history/YYYY-MM-DD.json   one snapshot per day (deduped by content hash)
  brief/YYYY-MM-DD.md       rendered briefing (optional)

All writes are atomic (tmp file + os.replace) so a killed fetch never leaves a
half-written plan behind.
"""
from __future__ import annotations

import hashlib
import json
import os
import time
from pathlib import Path
from typing import Any, Dict, Optional


def cache_dir(explicit: Optional[str] = None) -> Path:
    root = explicit or os.environ.get("GARMIN_COACH_CACHE") or str(Path.home() / ".cache" / "garmin-coach")
    path = Path(root).expanduser()
    path.mkdir(parents=True, exist_ok=True)
    return path


def read_json(path: Path, default: Any = None) -> Any:
    try:
        with path.open("r", encoding="utf-8") as fh:
            return json.load(fh)
    except FileNotFoundError:
        return default
    except Exception:
        return default


def write_json_atomic(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2, sort_keys=False)
        fh.write("\n")
    os.replace(str(tmp), str(path))


def write_text_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as fh:
        fh.write(text)
    os.replace(str(tmp), str(path))


def content_hash(payload: Any) -> str:
    blob = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()[:16]


class WorkoutCache:
    def __init__(self, root: Path, ttl_hours: float = 6.0) -> None:
        self.root = root / "workouts"
        self.root.mkdir(parents=True, exist_ok=True)
        self.ttl_seconds = ttl_hours * 3600.0

    def get(self, uuid: str, allow_stale: bool = False) -> Optional[Dict[str, Any]]:
        path = self.root / ("%s.json" % uuid)
        payload = read_json(path)
        if not isinstance(payload, dict):
            return None
        if allow_stale:
            return payload
        try:
            age = time.time() - path.stat().st_mtime
        except OSError:
            return None
        if age > self.ttl_seconds:
            return None
        return payload

    def put(self, uuid: str, payload: Dict[str, Any]) -> None:
        write_json_atomic(self.root / ("%s.json" % uuid), payload)

    def path(self, uuid: str) -> Path:
        return self.root / ("%s.json" % uuid)


def save_snapshot(root: Path, date_str: str, plan: Dict[str, Any]) -> Path:
    """Keep one normalized snapshot per day; identical content is a no-op."""
    path = root / "history" / ("%s.json" % date_str)
    old = read_json(path)
    if isinstance(old, dict) and old.get("content_hash") == plan.get("content_hash"):
        return path
    write_json_atomic(path, plan)
    return path
