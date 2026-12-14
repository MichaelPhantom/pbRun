"""Read-only access to the pbRun SQLite database.

The skill is useful without the database (plan-only mode), so every query
degrades to an empty result instead of failing.  The database is opened with
`mode=ro` and never written.

Units (same as the rest of pbRun):
  activities.distance      km
  activities.duration      seconds
  activities.average_pace  seconds / km
  activities.recovery_time minutes
  activity_records         one row per second (not used here)
"""
from __future__ import annotations

import datetime as _dt
import json
import os
import sqlite3
from pathlib import Path
from typing import Any, Dict, List, Optional

RUNNING_TYPES = ("running", "track_running", "treadmill_running")

WELLNESS_COLUMNS = [
    "calendar_date",
    "resting_heart_rate",
    "resting_hr_7d_avg",
    "sleeping_seconds",
    "sleep_score",
    "sleep_deep_seconds",
    "sleep_rem_seconds",
    "sleep_awake_seconds",
    "sleep_avg_heart_rate",
    "hrv_last_night_avg",
    "hrv_weekly_avg",
    "hrv_status",
    "body_battery_at_wake",
    "body_battery_lowest",
    "avg_stress_level",
    "total_steps",
    "active_kilocalories",
]

ACTIVITY_COLUMNS = [
    "activity_id",
    "start_time_local",
    "name",
    "activity_type",
    "distance",
    "duration",
    "moving_time",
    "average_pace",
    "average_heart_rate",
    "max_heart_rate",
    "average_cadence",
    "training_load",
    "recovery_time",
    "total_training_effect",
    "garmin_vo2max",
    "workout_name",
    "time_in_hr_zone",
]


def find_db(explicit: Optional[str] = None) -> Optional[Path]:
    # An explicit path is authoritative: never silently fall back to a
    # different database (that would mix production data into a test run).
    if explicit:
        path = Path(explicit).expanduser()
        return path if path.is_file() else None
    candidates = []
    env = os.environ.get("PBRUN_DB")
    if env:
        candidates.append(env)
    candidates.extend(
        [
            "/mnt/oci-block/pbrun-data/activities.db",
            str(Path.cwd() / "app" / "data" / "activities.db"),
            str(Path(__file__).resolve().parents[6] / "app" / "data" / "activities.db"),
        ]
    )
    for candidate in candidates:
        path = Path(candidate).expanduser()
        if path.is_file():
            return path
    return None


def _table_columns(conn: sqlite3.Connection, table: str) -> List[str]:
    try:
        rows = conn.execute("PRAGMA table_info(%s)" % table).fetchall()
        return [row[1] for row in rows]
    except Exception:
        return []


def _select(columns: List[str], available: List[str]) -> str:
    return ", ".join(("NULL AS %s" % c) if c not in available else c for c in columns)


class Database:
    def __init__(self, path: Optional[str] = None) -> None:
        self.path = find_db(path)
        self.conn = None  # type: Optional[sqlite3.Connection]
        if self.path is not None:
            try:
                uri = "file:%s?mode=ro" % self.path
                self.conn = sqlite3.connect(uri, uri=True, timeout=5.0)
                self.conn.row_factory = sqlite3.Row
            except Exception:
                self.conn = None

    @property
    def available(self) -> bool:
        return self.conn is not None

    def close(self) -> None:
        if self.conn is not None:
            self.conn.close()
            self.conn = None

    def __enter__(self) -> "Database":
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.close()

    # --------------------------------------------------------------- wellness
    def wellness(self, days: int = 14, end_date: Optional[_dt.date] = None) -> List[Dict[str, Any]]:
        if self.conn is None:
            return []
        end_date = end_date or _dt.date.today()
        start = end_date - _dt.timedelta(days=days - 1)
        available = _table_columns(self.conn, "daily_wellness")
        if not available:
            return []
        sql = "SELECT %s FROM daily_wellness WHERE calendar_date >= ? AND calendar_date <= ? ORDER BY calendar_date" % _select(
            WELLNESS_COLUMNS, available
        )
        try:
            rows = self.conn.execute(sql, (start.isoformat(), end_date.isoformat())).fetchall()
        except Exception:
            return []
        return [dict(row) for row in rows]

    # ------------------------------------------------------------- activities
    def activities(self, days: int = 14, end_date: Optional[_dt.date] = None) -> List[Dict[str, Any]]:
        if self.conn is None:
            return []
        end_date = end_date or _dt.date.today()
        start = end_date - _dt.timedelta(days=days - 1)
        available = _table_columns(self.conn, "activities")
        if not available:
            return []
        sql = (
            "SELECT %s FROM activities "
            "WHERE datetime(start_time_local) >= datetime(?) "
            "AND datetime(start_time_local) < datetime(?) "
            "ORDER BY start_time_local" % _select(ACTIVITY_COLUMNS, available)
        )
        # start_time_local is 'YYYY-MM-DDTHH:MM:SS.mmm'; use datetime() so the
        # comparison is chronological rather than a string comparison.
        upper = (end_date + _dt.timedelta(days=1)).isoformat()
        try:
            rows = self.conn.execute(sql, (start.isoformat(), upper)).fetchall()
        except Exception:
            return []
        return [dict(row) for row in rows]

    def activities_for_date(self, date_str: str) -> List[Dict[str, Any]]:
        return [a for a in self.activities(days=1, end_date=_dt.date.fromisoformat(date_str))]

    # ------------------------------------------------------------ load / PRs
    def load_summary(self, as_of: Optional[_dt.datetime] = None) -> Dict[str, Any]:
        if self.conn is None:
            return {"available": False}
        as_of = as_of or _dt.datetime.now()
        cutoff_7 = (as_of - _dt.timedelta(days=7)).isoformat(sep=" ")
        cutoff_28 = (as_of - _dt.timedelta(days=28)).isoformat(sep=" ")
        running_clause = "(%s)" % ",".join("'%s'" % t for t in RUNNING_TYPES)
        try:
            row = self.conn.execute(
                "SELECT COUNT(*) AS sessions, "
                "COALESCE(SUM(training_load),0) AS load, "
                "COALESCE(SUM(CASE WHEN activity_type IN %s THEN distance ELSE 0 END),0) AS running_km "
                "FROM activities WHERE datetime(start_time_local) >= datetime(?)" % running_clause,
                (cutoff_7,),
            ).fetchone()
            row28 = self.conn.execute(
                "SELECT COUNT(*) AS sessions, "
                "COALESCE(SUM(training_load),0) AS load, "
                "COALESCE(SUM(CASE WHEN activity_type IN %s THEN distance ELSE 0 END),0) AS running_km "
                "FROM activities WHERE datetime(start_time_local) >= datetime(?)" % running_clause,
                (cutoff_28,),
            ).fetchone()
            last_run = self.conn.execute(
                "SELECT MAX(start_time_local) FROM activities WHERE activity_type IN %s" % running_clause
            ).fetchone()
        except Exception:
            return {"available": False}
        acute = float(row["load"] or 0)
        chronic = float(row28["load"] or 0)
        acwr = round(acute / (chronic / 4.0), 2) if chronic > 0 else None
        return {
            "available": True,
            "sessions_7d": int(row["sessions"] or 0),
            "load_7d": round(acute, 1),
            "running_km_7d": round(float(row["running_km"] or 0), 2),
            "sessions_28d": int(row28["sessions"] or 0),
            "load_28d": round(chronic, 1),
            "running_km_28d": round(float(row28["running_km"] or 0), 2),
            "acwr": acwr,
            "last_run_at": last_run[0] if last_run else None,
        }

    def personal_best(self, distance_km: float, tolerance_km: float = 0.05) -> Optional[Dict[str, Any]]:
        if self.conn is None:
            return None
        running_clause = "(%s)" % ",".join("'%s'" % t for t in RUNNING_TYPES)
        try:
            row = self.conn.execute(
                "SELECT activity_id, start_time_local, distance, duration, average_pace "
                "FROM activities WHERE activity_type IN %s "
                "AND distance >= ? AND distance <= ? AND duration > 0 "
                "ORDER BY duration ASC LIMIT 1" % running_clause,
                (distance_km - tolerance_km, distance_km + tolerance_km),
            ).fetchone()
        except Exception:
            return None
        if not row:
            return None
        return {
            "activity_id": row["activity_id"],
            "date": str(row["start_time_local"])[:10],
            "distance_km": round(float(row["distance"]), 3),
            "duration_sec": int(row["duration"]),
            "time_label": "%d:%02d:%02d" % (
                int(row["duration"]) // 3600,
                (int(row["duration"]) % 3600) // 60,
                int(row["duration"]) % 60,
            ),
            "pace_sec_per_km": round(float(row["average_pace"]), 1) if row["average_pace"] else None,
        }

    def latest_vo2max(self) -> Optional[float]:
        if self.conn is None:
            return None
        try:
            row = self.conn.execute(
                "SELECT garmin_vo2max FROM activities WHERE garmin_vo2max IS NOT NULL "
                "ORDER BY start_time_local DESC LIMIT 1"
            ).fetchone()
        except Exception:
            return None
        return float(row[0]) if row and row[0] is not None else None

    def weekly_km(self, start: _dt.date, end: _dt.date) -> float:
        """Calendar-week running volume (not a rolling 7-day window).

        The P1 volume caps are per calendar week (Mon-Sun).  A rolling 7-day
        sum mixes two weeks and made a legal 50.6 km week look like 66.7 km.
        """
        if self.conn is None:
            return 0.0
        running_clause = "(%s)" % ",".join("'%s'" % t for t in RUNNING_TYPES)
        try:
            row = self.conn.execute(
                "SELECT COALESCE(SUM(distance),0) FROM activities "
                "WHERE activity_type IN %s "
                "AND date(start_time_local) >= date(?) "
                "AND date(start_time_local) <= date(?)" % running_clause,
                (start.isoformat(), end.isoformat()),
            ).fetchone()
        except Exception:
            return 0.0
        return round(float(row[0] or 0.0), 2)

    def longest_run(self, days: int = 28, end_date: Optional[_dt.date] = None) -> Optional[float]:
        """Longest single run in the window, in km (P1 long-run progression)."""
        if self.conn is None:
            return None
        end_date = end_date or _dt.date.today()
        start = end_date - _dt.timedelta(days=days - 1)
        running_clause = "(%s)" % ",".join("'%s'" % t for t in RUNNING_TYPES)
        try:
            row = self.conn.execute(
                "SELECT MAX(distance) FROM activities WHERE activity_type IN %s "
                "AND datetime(start_time_local) >= datetime(?) "
                "AND datetime(start_time_local) < datetime(?)" % running_clause,
                (start.isoformat(), (end_date + _dt.timedelta(days=1)).isoformat()),
            ).fetchone()
        except Exception:
            return None
        return float(row[0]) if row and row[0] is not None else None

    def last_quality_run(
        self,
        before: Optional[_dt.date] = None,
        lookback_days: int = 60,
    ) -> Optional[Dict[str, Any]]:
        """Most recent run that actually spent real time in Z4/Z5.

        The plan is not evidence of training.  Garmin's adaptive plan rewrites
        itself, and a skipped quality session still sits in the plan with
        `status != COMPLETED` — reading the plan alone made an 8-day gap between
        12/01 and 12/09 look like a legal 10-day spacing.  This looks at what
        was actually run: >= 10% of moving time in Z4+Z5, or >= 8 min there.

        Zone boundaries come from each activity's own `hr_zone_boundaries`, so
        a drifting LTHR does not need a global constant here.
        """
        if self.conn is None:
            return None
        before = before or _dt.date.today()
        start = before - _dt.timedelta(days=lookback_days)
        running_clause = "(%s)" % ",".join("'%s'" % t for t in RUNNING_TYPES)
        available = _table_columns(self.conn, "activities")
        if not available:
            return None
        columns = [
            "activity_id",
            "start_time_local",
            "name",
            "distance",
            "duration",
            "average_heart_rate",
            "max_heart_rate",
            "training_load",
            "time_in_hr_zone",
            "workout_name",
        ]
        try:
            rows = self.conn.execute(
                "SELECT %s FROM activities WHERE activity_type IN %s "
                "AND date(start_time_local) >= date(?) AND date(start_time_local) < date(?) "
                "ORDER BY start_time_local DESC" % (_select(columns, available), running_clause),
                (start.isoformat(), before.isoformat()),
            ).fetchall()
        except Exception:
            return None
        for row in rows:
            data = dict(row)
            if is_quality_activity(data):
                return data
        return None


def _zone_seconds(raw: Any) -> List[float]:
    """Parse `time_in_hr_zone` into a list of seconds (JSON text or list)."""
    if not raw:
        return []
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            return []
    if not isinstance(raw, (list, tuple)):
        return []
    out = []  # type: List[float]
    for value in raw:
        try:
            out.append(float(value or 0))
        except (TypeError, ValueError):
            out.append(0.0)
    return out


def quality_share(row: Dict[str, Any]) -> Optional[float]:
    """Fraction of measured time spent in Z4+Z5, or None when zones are absent."""
    zones = _zone_seconds(row.get("time_in_hr_zone"))
    total = sum(zones)
    if len(zones) < 5 or total <= 0:
        return None
    return (zones[3] + zones[4]) / total


def is_quality_activity(row: Dict[str, Any], min_share: float = 0.10, min_seconds: float = 480) -> bool:
    """Did this run actually contain a quality stimulus?

    Two independent gates, because a single one mislabels both ends:

    * share — >= 10% of time in Z4+Z5 (a 4x4 session is ~16 of 50 min = 32%);
    * absolute — >= 8 min in Z4+Z5 (a short race-pace block in a long run).

    A long run that drifts into Z4 for 6% is aerobic work, not a quality
    session; 12/09's 5x1km at 32.7% is unmistakably one.  When zones are
    missing (indoor runs without a strap) fall back to training load per km,
    which is the only signal left — and say so via the caller's reason text.
    """
    share = quality_share(row)
    if share is None:
        load = row.get("training_load")
        km = row.get("distance")
        try:
            per_km = float(load or 0) / float(km or 0)
        except (TypeError, ValueError, ZeroDivisionError):
            return False
        return per_km >= 9.0
    zones = _zone_seconds(row.get("time_in_hr_zone"))
    hard = zones[3] + zones[4]
    return share >= min_share or hard >= min_seconds


#: Hours of sleep that repays the night's training and repair work.  Used only
#: to accumulate debt over the window, never as a pass/fail line.
SLEEP_DEBT_TARGET_HOURS = 7.0
#: A night scoring below this is a fragmented night, not a short one.
SLEEP_SCORE_POOR_FLOOR = 50


def _pct(part: Any, whole: Any) -> Optional[float]:
    """Percentage, or ``None`` when either side is missing.

    A missing stage must never become 0%: "no REM data" and "no REM at all"
    are opposite conclusions and would invert the sleep verdict.
    """
    if part is None or whole is None:
        return None
    try:
        part = float(part)
        whole = float(whole)
    except (TypeError, ValueError):
        return None
    if whole <= 0:
        return None
    return round(100.0 * part / whole, 1)


def sleep_architecture(row: Dict[str, Any]) -> Dict[str, Any]:
    """Sleep *structure* for one night: efficiency, REM%, deep%, awake minutes.

    Duration alone is not sleep.  6.8 h with 90 min awake and 7% REM is a
    fragmented night — the watch reports all of it, but only ``sleeping_seconds``
    ever reached the recovery model, so five such nights in a row read "green".
    These are the numbers that make the difference visible.

    Every field degrades to ``None`` rather than guessing: an indoor night with
    no strap has no sleep score, and a night synced before the payload has no
    awake time.  Unknown is not good.
    """
    asleep = float(row.get("sleeping_seconds") or 0)
    awake = row.get("sleep_awake_seconds")
    architecture = {
        "date": row.get("calendar_date"),
        "score": row.get("sleep_score"),
        "asleep_hours": round(asleep / 3600.0, 2) if asleep else None,
        "awake_min": round(float(awake) / 60.0) if awake is not None else None,
        "rem_pct": _pct(row.get("sleep_rem_seconds"), asleep or None),
        "deep_pct": _pct(row.get("sleep_deep_seconds"), asleep or None),
        # Efficiency is time asleep over time in bed, and "in bed" is the sum
        # the watch itself reports (asleep + awake).  Without the awake time
        # there is no denominator, so it is unknown rather than 100%.
        "efficiency": _pct(asleep or None, (asleep + float(awake)) if asleep and awake is not None else None),
    }
    return architecture


def summarize_wellness(rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Turn raw wellness rows into the handful of numbers a coach reads."""
    if not rows:
        return {"available": False}
    latest = rows[-1]
    sleep_hours = (latest.get("sleeping_seconds") or 0) / 3600.0
    recent_sleep = [
        (r.get("sleeping_seconds") or 0) / 3600.0
        for r in rows[-3:]
        if r.get("sleeping_seconds")
    ]
    nights = [sleep_architecture(r) for r in rows]
    tonight = nights[-1]

    # A single bad night is life; three in a row is a pattern.  Count backwards
    # from the newest night so an interrupted streak resets honestly.
    score_streak = 0
    for night in reversed(nights):
        if night.get("score") is not None and night["score"] < SLEEP_SCORE_POOR_FLOOR:
            score_streak += 1
        else:
            break

    scores = [n["score"] for n in nights if n.get("score") is not None]
    debt = sum(
        max(0.0, SLEEP_DEBT_TARGET_HOURS - n["asleep_hours"])
        for n in nights
        if n.get("asleep_hours")
    )
    return {
        "available": True,
        "date": latest.get("calendar_date"),
        "rhr": latest.get("resting_heart_rate"),
        "rhr_7d": latest.get("resting_hr_7d_avg"),
        "sleep_hours": round(sleep_hours, 2) if sleep_hours else None,
        "sleep_score": latest.get("sleep_score"),
        "sleep_3d_avg": round(sum(recent_sleep) / len(recent_sleep), 2) if recent_sleep else None,
        "deep_min": round((latest.get("sleep_deep_seconds") or 0) / 60.0) if latest.get("sleep_deep_seconds") else None,
        "rem_min": round((latest.get("sleep_rem_seconds") or 0) / 60.0) if latest.get("sleep_rem_seconds") else None,
        # --- sleep architecture (v2.4) ---------------------------------
        "sleep_efficiency": tonight.get("efficiency"),
        "sleep_awake_min": tonight.get("awake_min"),
        "sleep_rem_pct": tonight.get("rem_pct"),
        "sleep_deep_pct": tonight.get("deep_pct"),
        "sleep_score_streak": score_streak,
        "sleep_score_avg": round(sum(scores) / len(scores), 1) if scores else None,
        "sleep_debt_hours": round(debt, 1) if debt else 0.0,
        "sleep_window_days": len(nights),
        "sleep_nights": nights,
        "sleep_hr": latest.get("sleep_avg_heart_rate"),
        "hrv_last": latest.get("hrv_last_night_avg"),
        "hrv_week": latest.get("hrv_weekly_avg"),
        "hrv_status": latest.get("hrv_status"),
        "pain": latest.get("pain"),
        "pain_score": latest.get("pain_score"),
        "bb_wake": latest.get("body_battery_at_wake"),
        "bb_low": latest.get("body_battery_lowest"),
        "stress": latest.get("avg_stress_level"),
        "steps": latest.get("total_steps"),
        "active_kcal": latest.get("active_kilocalories"),
        "rows": rows,
    }
