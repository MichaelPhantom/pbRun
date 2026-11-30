#!/usr/bin/env python3
"""Thin executable wrapper so the skill can be run without installation."""
from __future__ import annotations

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from garmin_coach.cli import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main())
