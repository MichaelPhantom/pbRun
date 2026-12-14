import datetime as dt
import sqlite3

import pytest

from garmin_coach.db import Database, summarize_wellness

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
]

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


def make_db(path):
    conn = sqlite3.connect(str(path))
    conn.execute(
        "CREATE TABLE activities (%s)" % ", ".join("%s" % c for c in ACTIVITY_COLUMNS)
    )
    conn.execute(
        "CREATE TABLE daily_wellness (%s)" % ", ".join("%s" % c for c in WELLNESS_COLUMNS)
    )
    conn.executemany(
        "INSERT INTO activities VALUES (%s)" % ",".join(["?"] * len(ACTIVITY_COLUMNS)),
        [
            (1, "2026-11-22T08:00:00.000", "长距离", "running", 15.33, 5451, 5451, 356.0, 142.9, 162, 190, 121, 0, 3.2, 51.0, "长距离跑"),
            (2, "2026-11-29T08:00:00.000", "渐进阈值", "running", 7.877, 2788, 2719, 345.0, 157.3, 188, 190, 76, 2523, 4.1, 51.0, "基础训练"),
            (3, "2026-11-30T19:00:00.000", "力量", "strength_training", 0.0, 1800, 1800, None, 95.0, 144, None, 61, 0, 1.0, None, None),
            (4, "2026-12-01T07:00:00.000", "恢复跑", "running", 5.0, 2050, 2050, 410.0, 126.0, 138, 190, 40, 0, 2.0, 51.0, None),
            (5, "2026-11-01T08:00:00.000", "半马", "running", 21.1, 6189, 6189, 293.3, 177.0, 187, 190, 200, 0, 4.5, 51.0, None),
        ],
    )
    conn.executemany(
        "INSERT INTO daily_wellness VALUES (%s)" % ",".join(["?"] * len(WELLNESS_COLUMNS)),
        [
            ("2026-11-30", 46, 46, 6.3 * 3600, 64, 28 * 60, 3600, 600, 53, 84, 84, "BALANCED", 76, 5, 24, 5835, 99),
            ("2026-12-01", 45, 46, 7.1 * 3600, 78, 40 * 60, 3600, 500, 52, 88, 85, "BALANCED", 82, 8, 22, 6100, 120),
        ],
    )
    conn.commit()
    conn.close()


def test_database_reads_are_windowed(tmp_path):
    path = tmp_path / "activities.db"
    make_db(path)
    with Database(str(path)) as db:
        assert db.available
        rows = db.activities(days=2, end_date=dt.date(2026, 12, 1))
        assert [r["activity_id"] for r in rows] == [3, 4]
        assert db.activities_for_date("2026-12-01")[0]["name"] == "恢复跑"


def test_load_summary_and_acwr(tmp_path):
    path = tmp_path / "activities.db"
    make_db(path)
    with Database(str(path)) as db:
        load = db.load_summary(as_of=dt.datetime(2026, 12, 1, 23, 59))
        assert load["available"] is True
        assert load["sessions_7d"] == 3
        assert load["running_km_7d"] == 12.88
        assert load["load_7d"] == 177
        assert load["sessions_28d"] == 4
        assert load["acwr"] == 2.38
        assert load["last_run_at"].startswith("2026-12-01")


def test_personal_best_and_longest_run(tmp_path):
    path = tmp_path / "activities.db"
    make_db(path)
    with Database(str(path)) as db:
        pb = db.personal_best(21.0975)
        assert pb["duration_sec"] == 6189
        assert pb["time_label"] == "1:43:09"
        assert db.longest_run(days=28, end_date=dt.date(2026, 12, 1)) == 15.33
        assert db.latest_vo2max() == 51.0


def test_wellness_and_summary(tmp_path):
    path = tmp_path / "activities.db"
    make_db(path)
    with Database(str(path)) as db:
        rows = db.wellness(days=7, end_date=dt.date(2026, 12, 1))
        assert [r["calendar_date"] for r in rows] == ["2026-11-30", "2026-12-01"]
        summary = summarize_wellness(rows)
        assert summary["rhr"] == 45
        assert summary["sleep_hours"] == 7.1
        assert summary["sleep_3d_avg"] == 6.7
        assert summary["bb_wake"] == 82
        assert summary["hrv_status"] == "BALANCED"


def test_wellness_summary_passes_pain_through():
    summary = summarize_wellness(
        [
            {
                "calendar_date": "2026-12-05",
                "resting_heart_rate": 48,
                "sleeping_seconds": 5 * 3600,
                "pain_score": 2,
            }
        ]
    )
    assert summary["pain_score"] == 2
    assert summary["pain"] is None


def test_missing_database_degrades_gracefully(tmp_path):
    with Database(str(tmp_path / "nope.db")) as db:
        assert db.available is False
        assert db.activities() == []
        assert db.wellness() == []
        assert db.load_summary() == {"available": False}
        assert db.personal_best(21.0975) is None
        assert db.longest_run() is None


# ------------------------------------- actual quality detection (P1 v2.3)
def test_quality_share_needs_zones():
    from garmin_coach.db import quality_share

    assert quality_share({"time_in_hr_zone": None}) is None
    assert quality_share({"time_in_hr_zone": "[1,2,3]"}) is None  # fewer than 5 zones
    assert quality_share({"time_in_hr_zone": "[0,0,0,0,0]"}) is None


def test_quality_share_reads_json_text_and_list():
    from garmin_coach.db import quality_share

    assert quality_share({"time_in_hr_zone": "[1090,958,324,747,403]"}) == pytest.approx(
        (747 + 403) / 3522.0
    )
    assert quality_share({"time_in_hr_zone": [10, 10, 10, 10, 10]}) == pytest.approx(0.4)


def test_is_quality_activity_separates_threshold_from_long_run():
    """12/09 5x1km (32.7% Z4+Z5) is quality; 12/12 long run (6.4%) is not."""
    from garmin_coach.db import is_quality_activity

    threshold = {"time_in_hr_zone": "[1090,958,324,747,403]", "distance": 10.2, "training_load": 78}
    long_run = {"time_in_hr_zone": "[4118,960,399,372,0]", "distance": 16.12, "training_load": 130}
    assert is_quality_activity(threshold) is True
    assert is_quality_activity(long_run) is False


def test_is_quality_activity_uses_absolute_hard_minutes():
    """A short race-pace block inside a long run still counts as a stimulus."""
    from garmin_coach.db import is_quality_activity

    row = {"time_in_hr_zone": "[3000, 600, 200, 500, 100]", "distance": 18.0, "training_load": 140}
    # 600 s = 10 min hard, share only 13.6% -> passes on both gates
    assert is_quality_activity(row) is True


def test_is_quality_activity_falls_back_to_load_per_km_without_zones():
    from garmin_coach.db import is_quality_activity

    assert is_quality_activity({"time_in_hr_zone": None, "distance": 10.0, "training_load": 95}) is True
    assert is_quality_activity({"time_in_hr_zone": None, "distance": 10.0, "training_load": 45}) is False
    assert is_quality_activity({"time_in_hr_zone": None, "distance": 0, "training_load": 0}) is False


def test_last_quality_run_skips_easy_runs(tmp_path):
    """The plan is not evidence; the database is."""
    db_path = tmp_path / "q.db"
    make_db(db_path)
    with Database(str(db_path)) as db:
        found = db.last_quality_run(before=dt.date(2026, 12, 2), lookback_days=60)
    # Activity 2 (2026-11-29, threshold, load/km 9.6, no zones) is the newest
    # quality run before 12/02; 12/01's recovery run must not win.
    assert found is not None
    assert found["activity_id"] == 2


# ------------------------------------------------------- sleep architecture (v2.4)
def _sleep_row(date, hours, score, awake_min, rem_min, deep_min):
    return {
        "calendar_date": date,
        "resting_heart_rate": 44,
        "sleeping_seconds": hours * 3600,
        "sleep_score": score,
        "sleep_awake_seconds": awake_min * 60,
        "sleep_rem_seconds": rem_min * 60,
        "sleep_deep_seconds": deep_min * 60,
    }


def test_sleep_architecture_computes_efficiency_and_shares():
    from garmin_coach.db import sleep_architecture

    night = sleep_architecture(_sleep_row("2026-12-14", 6.75, 47, 90, 29, 69))
    assert night["asleep_hours"] == 6.75
    # In bed = 6.75 h asleep + 1.5 h awake = 8.25 h -> 81.8% efficient.
    assert night["efficiency"] == 81.8
    assert night["awake_min"] == 90
    assert night["rem_pct"] == 7.2
    assert night["deep_pct"] == 17.0


def test_sleep_architecture_returns_none_rather_than_guessing():
    """A night synced before the payload must not read as a perfect night."""
    from garmin_coach.db import sleep_architecture

    night = sleep_architecture({"calendar_date": "2026-12-15", "sleeping_seconds": 6 * 3600})
    assert night["score"] is None
    assert night["awake_min"] is None
    assert night["rem_pct"] is None
    assert night["efficiency"] is None
    assert night["asleep_hours"] == 6.0


def test_summarize_wellness_tracks_score_streak_and_debt():
    rows = [
        _sleep_row("2026-12-10", 5.27, 48, 150, 33, 58),
        _sleep_row("2026-12-11", 5.13, 46, 172, 18, 31),
        _sleep_row("2026-12-12", 6.05, 45, 105, 15, 102),
        _sleep_row("2026-12-13", 6.05, 46, 155, 31, 47),
        _sleep_row("2026-12-14", 6.75, 47, 90, 29, 69),
    ]
    summary = summarize_wellness(rows)
    assert summary["sleep_score_streak"] == 5
    assert summary["sleep_score_avg"] == 46.4
    assert summary["sleep_awake_min"] == 90
    assert summary["sleep_rem_pct"] == 7.2
    # 7.0 h target over 5 nights: 1.73 + 1.87 + 0.95 + 0.95 + 0.25 = 5.75 h
    assert summary["sleep_debt_hours"] == 5.8
    assert summary["sleep_window_days"] == 5


def test_summarize_wellness_streak_resets_on_a_good_night():
    rows = [
        _sleep_row("2026-12-12", 6.0, 45, 100, 20, 60),
        _sleep_row("2026-12-13", 6.0, 46, 100, 20, 60),
        _sleep_row("2026-12-14", 7.2, 82, 12, 90, 70),
    ]
    assert summarize_wellness(rows)["sleep_score_streak"] == 0
