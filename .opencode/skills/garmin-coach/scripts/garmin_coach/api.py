"""Garmin Connect CN endpoints used by the Garmin Coach reader.

Endpoint map (all relative to https://connect.garmin.cn):
  GET /gc-api/trainingplan-service/trainingplan/plans?limit=50
      -> {trainingPlanList: [...]}  (active + completed plans)
  GET /gc-api/trainingplan-service/trainingplan/fbt-adaptive/{planId}
      -> plan metadata + taskList (Garmin only materialises current + next week)
  GET /gc-api/calendar-service/events?trainingPlanId={planId}&startDate=1995-01-01
      -> race event(s) incl. customGoal (the goal time the user typed in Garmin)
  GET /gc-api/workout-service/fbt-adaptive/{workoutUuid}
      -> workout with workoutSegments[].workoutSteps[] (pace targets in m/s)

The endpoint family was discovered from the real page network trace on
2026-12-01; see references/api.md for the capture method and payload notes.
"""
from __future__ import annotations

import datetime as _dt
import urllib.parse
from typing import Any, Dict, List, Optional

from .cdp import APIError, GarminCDP

BASE = "https://connect.garmin.cn"


class GarminCoachAPI:
    def __init__(self, cdp: GarminCDP, base: str = BASE) -> None:
        self.cdp = cdp
        self.base = base.rstrip("/")

    # ------------------------------------------------------------------ plans
    def list_plans(self, limit: int = 50) -> List[Dict[str, Any]]:
        url = self.base + "/gc-api/trainingplan-service/trainingplan/plans?limit=%d" % limit
        payload = self.cdp.get_json(url)
        if isinstance(payload, dict):
            return payload.get("trainingPlanList") or []
        return payload or []

    def active_plan(self, today: Optional[_dt.date] = None) -> Optional[Dict[str, Any]]:
        today = today or _dt.date.today()
        plans = self.list_plans()
        scheduled = []
        for plan in plans:
            status = (plan.get("trainingStatus") or {}).get("statusKey")
            end = _parse_date(plan.get("endDate"))
            start = _parse_date(plan.get("startDate"))
            if status == "Scheduled" and (end is None or end >= today):
                scheduled.append((start or _dt.date.min, plan))
        if scheduled:
            scheduled.sort(key=lambda item: item[0], reverse=True)
            return scheduled[0][1]
        # fall back to the most recent plan so the user gets a useful error
        if plans:
            plans.sort(key=lambda p: _parse_date(p.get("endDate")) or _dt.date.min, reverse=True)
            return plans[0]
        return None

    def plan_detail(self, plan_id: int) -> Dict[str, Any]:
        url = self.base + "/gc-api/trainingplan-service/trainingplan/fbt-adaptive/%d" % plan_id
        try:
            return self.cdp.get_json(url)
        except APIError as exc:
            if exc.status != 404:
                raise
            # metadata-only fallback; taskList will be empty
            return self.cdp.get_json(
                self.base + "/gc-api/trainingplan-service/trainingplan/%d" % plan_id
            )

    def plan_events(self, plan_id: int) -> List[Dict[str, Any]]:
        url = (
            self.base
            + "/gc-api/calendar-service/events?trainingPlanId=%d&startDate=1995-01-01" % plan_id
        )
        payload = self.cdp.get_json(url)
        return payload if isinstance(payload, list) else []

    # --------------------------------------------------------------- workouts
    def workout(self, workout_uuid: str) -> Dict[str, Any]:
        url = self.base + "/gc-api/workout-service/fbt-adaptive/%s" % urllib.parse.quote(workout_uuid)
        return self.cdp.get_json(url)

    def workout_optional(self, workout_uuid: str) -> Optional[Dict[str, Any]]:
        try:
            return self.workout(workout_uuid)
        except APIError as exc:
            if exc.status == 404:
                return None
            raise

    # ---------------------------------------------------------------- profile
    def adaptive_coaching_workouts(self) -> List[Dict[str, Any]]:
        url = self.base + "/gc-api/userprofile-service/userprofile/adaptive-coaching-workouts"
        payload = self.cdp.get_json(url)
        return payload if isinstance(payload, list) else []

    def adaptive_plan_settings(self) -> Dict[str, Any]:
        url = self.base + "/gc-api/userprofile-service/userprofile/adaptive-coaching-plan-user-setting"
        payload = self.cdp.get_json(url)
        return payload if isinstance(payload, dict) else {}


def _parse_date(value: Any) -> Optional[_dt.date]:
    if not value:
        return None
    text = str(value).strip()
    if "T" in text:
        text = text.split("T", 1)[0]
    try:
        return _dt.date.fromisoformat(text[:10])
    except Exception:
        return None
