# 运维手册

## 1. 依赖

| 依赖 | 版本 | 用途 |
|---|---|---|
| Python | ≥3.8 | 运行时（本机 3.8.10） |
| `websocket-client` | ≥1.8 | CDP websocket |
| `pytest` | ≥8 | 测试（仅开发） |
| Chrome/Chromium | 任意近期版本 | 已登录 Garmin CN 的浏览器 |

检查：

```bash
python3 --version
python3 -c "import websocket; print(websocket.__version__)"
python3 -c "import pytest; print(pytest.__version__)"
```

缺 `websocket-client`：

```bash
python3 -m pip install --user websocket-client
```

skill 本身不需要安装，放在 `.opencode/skills/garmin-coach/` 即可被 OpenCode 发现。
脚本从任意目录运行都可以（`gc.py` 会把 `scripts/` 加进 `sys.path`）。

## 2. CDP 准备

skill 通过本机 Chrome 的 DevTools Protocol 复用已登录会话：

```bash
# 1. Chrome 以调试端口启动（示例）
google-chrome \
  --remote-debugging-port=9994 \
  --user-data-dir="$HOME/.config/google-chrome-garmin"

# 2. 在打开的 Chrome 里登录 https://connect.garmin.cn

# 3. 验证
curl -s http://127.0.0.1:9994/json/version | head
curl -s http://127.0.0.1:9994/json | python3 -m json.tool | head -40
```

要点：

- 端口默认 **9994**；可用 `GARMIN_COACH_CDP` / `GARMIN_CN_CDP` 覆盖。
- 必须有一个 host 精确匹配 `connect.garmin.cn` 的 page；`sso.garmin.cn` 登录页不算。
- Chrome 111+ 新建标签页用 `PUT /json/new?url`；skill 已兼容。
- 不要用无头模式首次登录；Garmin 有风控。

## 3. 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `GARMIN_COACH_CDP` | `http://127.0.0.1:9994` | CDP 地址 |
| `GARMIN_CN_CDP` | 同上 | 兼容旧名 |
| `GARMIN_COACH_CACHE` | `~/.cache/garmin-coach` | 缓存根目录 |
| `PBRUN_DB` | `/mnt/oci-block/pbrun-data/activities.db` | pbRun SQLite |

显式 `--db` 优先于环境变量；显式路径不存在时**不会**回落到生产库。

## 4. 缓存布局

```text
~/.cache/garmin-coach/
├── plan.json                 # 归一化计划（schema_version=1）
├── raw/
│   ├── plan_fbt.json         # 原始计划响应
│   └── events.json           # 原始比赛事件
├── workouts/
│   └── <uuid>.json           # 课表详情，TTL 6h
├── history/
│   └── YYYY-MM-DD.json       # 每日快照（按 content_hash 去重）
└── brief/
    └── YYYY-MM-DD.md         # 渲染后的日报
```

- 写入是原子的（tmp + `os.replace`），中断不会留下半个文件。
- 删除整个缓存目录是安全的；下次 `fetch` 会重建。
- `raw/` 只用于复盘，可单独删除。

### 4.1 覆盖默认护栏

`~/.cache/garmin-coach/guardrails.json` 可以覆盖 `rules.py:Guardrails` 的默认值，
只写需要改的键：

```json
{
  "gate_test_date": "2027-01-23",
  "gate_test_hr_target": 137,
  "gate_test_hr_amber": 140,
  "monthly_volume_cap_km": 200,
  "weekly_volume_cap_km": 46,
  "long_run_share_max": 0.45,
  "threshold_hr_target": 178,
  "threshold_hr_cap": 182,
  "lthr": 178.5,
  "half_hr_cap": 174,
  "half_pace_warm_fast_sec": 301,
  "half_pace_warm_slow_sec": 306,
  "p1_sessions": {
    "2026-12-14": "easy",
    "2026-12-15": "easy",
    "2026-12-16": "easy",
    "2026-12-17": "easy",
    "2026-12-18": "rest",
    "2026-12-20": "easy",
    "2026-12-21": "rest",
    "2026-12-22": "easy",
    "2026-12-23": "easy",
    "2026-12-24": "easy",
    "2026-12-25": "rest",
    "2026-12-26": "long_run",
    "2026-12-27": "easy"
  }
}
```

常用键：

| 键 | 默认 | 说明 |
|---|---|---|
| `gate_test_date` | `2027-01-23` | 闸门日期；测完必须改成下一次 |
| `gate_test_hr_target` / `gate_test_hr_amber` | `137` / `140` | 折 22°C 绿灯上限 / 黄灯上限 |
| `gate_test_speed_kmh` / `gate_test_duration_min` | `10.0` / `30` | 闸门速度与时长 |
| `gate_quality_buffer_hours` / `gate_strength_buffer_hours` | `72` / `48` | 闸门前质量课 / 完整力量间隔 |
| `monthly_volume_cap_km` | `200` | 月跑量硬上限 |
| `weekly_volume_cap_km` | `46` | 周跑量上限（200/4.33） |
| `long_run_share_max` | `0.45` | 长距离 ≤45% 周量 |
| `long_run_min_km` / `long_run_max_km` | `16` / `20` | 长距离距离区间 |
| `easy_pace_fast_sec` / `easy_pace_slow_sec` | `395` / `405` | 轻松区 6:35–6:45 |
| `recovery_pace_fast_sec` / `recovery_pace_slow_sec` | `410` / `420` | 恢复区 6:50–7:00 |
| `easy_hr_cap` / `recovery_hr_cap` | `133` / `128` | 轻松/恢复心率 |
| `rhr_green` / `rhr_red` | `46` / `49` | 晨起 RHR 绿/红线 |
| `bb_green` / `bb_red` | `70` / `60` | Body Battery 绿/红线 |
| `sleep_green_hours` / `sleep_red_hours` | `6.5` / `5.5` | 昨晚睡眠绿/红线（时长轴） |
| `sleep_score_green` / `sleep_score_poor_streak_days` | `60` / `3` | 睡眠分绿线 / 连续几晚 <50 判修复不足 |
| `sleep_efficiency_green` / `sleep_efficiency_poor` | `85.0` / `80.0` | 睡眠效率绿线 / 硬线（%） |
| `sleep_awake_amber_min` | `90` | 单晚觉醒分钟黄线 |
| `sleep_rem_green_pct` / `sleep_rem_poor_pct` | `12.0` / `10.0` | REM 占比绿线 / 硬线（%） |
| `sleep_poor_axes` | `2` | 单晚同时破几条硬轴判修复不足 |
| `long_run_hr_cap` | `146` | 长距离心率 |
| `threshold_hr_target` / `threshold_hr_cap` | `178` / `182` | 阈值目标 / 封顶 |
| `quality_spacing_days` | `10` | 两次质量课最小间隔 |
| `quality_work_min` / `quality_reduced_work_min` | `16` / `12` | 全量 4×4 / 黄灯 3×4 |
| `lthr` | `178.5` | 实测乳酸稳态心率（178–179） |
| `half_hr_cap` / `half_first_half_hr_cap` / `half_max_hr` | `174` / `176` / `182` | 半马全程平均 / 前半 / 最高 |
| `half_pace_cool_*` / `half_pace_warm_*` | `295/300`、`301/306` | 半马 ≤15°C / ≥22°C 配速 |
| `heat_half_sec_per_c` / `heat_10k_sec_per_c` / `heat_5k_sec_per_c` | `0.8` / `0.6` / `0.5` | 每 +1°C 的配速代价 |
| `heat_base_temp_c` / `heat_cap_sec` | `15` / `20` | 温度基准 / 热调整上限 |
| `strength_per_week` | `2` | 每周完整力量次数 |
| `cadence_target` | `190` | 步频 |
| `p1_sessions` | `{}` | P1 周期化覆盖：日期 → `long_run` / `quality` / `easy` / `strength` / `rest`；用于 Garmin 未物化或日类型不符的 P1 关键课 |
| `race_calendar` | `{}` | 排定比赛：日期 → `{distance, goal_sec, label, condition}`；`gc.py goals` 与 `RACE_TARGET_GAP` 用它判定目标可行性 |
| `race_horizon_days` | `120` | 只判定这个窗口内的比赛，避免远期愿望每天报警 |
| `race_stretch_ratio` / `race_unrealistic_ratio` | `1.5` / `3.0` | 所需速率 ÷ 历史速率的告警 / 判不可达阈值 |
| `gate_race_buffer_days` | `14` | 闸门与比赛的最近允许间隔；更近则 `GATE_RACE_CLASH` |
| `historical_progress_sec_per_week` | `3.7` | 实测进步速率（10K 12 个月 -2:58） |
| `half_endurance_gap_sec` | `221` | 10K 推半马时 10K 买不到的耐力缺口（3:41）；折 10K 前先减 |

`p1_sessions` 是唯一允许覆盖 Garmin 日类型的入口，只钉 P1 关键课（长距离、阈值、
轻松、力量、全休），不要把每节轻松跑都写进去。当前块保留 W2 历史与实际覆盖
（12/14–12/17 easy、12/18 rest、12/20 easy），并钉住 W3 红灯恢复周：
12/21 rest、12/22–12/24 easy、12/25 rest、12/26 long_run（封顶 16km）、12/27 easy。
它和 `references/training-plan.md` 必须同步改；`gc.py brief` 会在 `reasons` 里写明
“P1 计划把某日定为……”，不会静默替换。下一次闸门 2027-01-23 由 `gate_test_date` 自动钉为 G1。

`race_calendar` 是排定比赛的事实源，只写**执行目标**（不是 12 个月雄心）：

```json
"race_calendar": {
  "2027-02-28": {"distance": "half", "goal_sec": 6000, "label": "1:40:00",
                 "condition": "硬目标 ≤1:40:00（理想 1:35–1:39）；2027-01-31 10K ≤43:39 为硬目标检查点（≤43:12 → 1:39 卡，≤41:23 → 1:35 卡）；未达仍按 ≤1:40 备战，不降级目标"}
}
```

`gc.py goals` 用 10K 等效差 ÷ 剩余周数 ÷ `historical_progress_sec_per_week` 判定；
半马目标先减 `half_endurance_gap_sec`，避免把 10K 速度当成半马耐力。
`race_horizon_days` 之外的比赛不判定（远期愿望每天报警会让人麻木）。

不写这个文件时用默认值。改完后 `gc.py brief` 立即生效，不需要重新 fetch。

## 5. 每日定时

建议两次：

```cron
# 05:40 抓计划（Garmin 通常在凌晨改课）
40 5 * * * cd /home/ubuntu/project/pbRun && /usr/bin/python3 .opencode/skills/garmin-coach/scripts/gc.py fetch >> /home/ubuntu/.cache/garmin-coach/fetch.log 2>&1

# 06:10 出日报（等健康数据同步完成）
10 6 * * * cd /home/ubuntu/project/pbRun && /usr/bin/python3 .opencode/skills/garmin-coach/scripts/gc.py brief >> /home/ubuntu/.cache/garmin-coach/brief.log 2>&1

# 06:15 比赛目标可行性（有排定比赛时才有输出，空的日历不报警）
15 6 * * * cd /home/ubuntu/project/pbRun && /usr/bin/python3 .opencode/skills/garmin-coach/scripts/gc.py goals >> /home/ubuntu/.cache/garmin-coach/goals.log 2>&1
```

注意：

- 先跑 `cft/garmin/sync_cn_daily.sh` 同步 wellness/activities，再 `brief`；
  否则会频繁出现 `WELLNESS_STALE`。
- 日报是覆盖写；需要留痕用 `history/`，不要改 `brief/`。
- 失败时看 `fetch.log` / `brief.log`；`--debug` 打完整 traceback。

## 6. 快照与计划变化

`fetch` 每天写一份 `history/YYYY-MM-DD.json`：

- 内容相同（`content_hash` 一致）不重写；
- `gc.py history` 列出所有快照；
- `gc.py history --diff` 对比最近两份，输出新增/删除/变更的课。

自适应计划改课是常态。改课后旧 UUID 可能 404，`fetch --refresh` 会重抓；
`diff` 里出现“新增/删除”时，先确认是不是 Garmin 自己改的，再决定是否接受。

## 7. 只读与隐私

- 只发 GET；没有写 Garmin 的接口。
- 不读取 cookie；请求在浏览器内执行。
- 缓存只含计划、课表、比赛目标；不含账号密码、cookie、token。
- 本地库以 `mode=ro` 打开，不会写 pbRun 数据。
- 共享机器上建议把 `GARMIN_COACH_CACHE` 指到私有目录。

## 8. 测试

```bash
cd /home/ubuntu/project/pbRun
python3 -m pytest .opencode/skills/garmin-coach/tests -q   # 152 passed
```

同时被 CI 的 `npm run test:python` 收集。

覆盖：

| 文件 | 内容 |
|---|---|
| `test_model.py` | 配速换算、计划元数据、休息日、基础课、冲刺课、力量课、周统计、**标签漂移**（`LACTATE_THRESHOLD` 必须判为质量课；fixtures 里任何未收录的 effect/phrase 都算失败） |
| `test_rules.py` | 目标不匹配、灰区、长距离距离/配速与黄灯剂量、闸门冲突、GATE_READINESS、恢复三灯与空指标、疼痛、G1 前置顺延、质量剂量与已完成课间隔、P1 周期化覆盖、力量激活、同日力量提示、`RACE_TARGET_GAP`、`GATE_RACE_CLASH`、闸门 72h 处方降级、实际质量课间隔、**睡眠结构第二轴**（不改灯只封顶剂量、连续 3 晚/单晚双硬轴判修复不足、同一轴不重复、`GATE_SLEEP_CONFOUND`、长距离封顶）、**P1 覆盖日的量纲**（`_p1_week_km` 替换而非相减、无 P1 覆盖返回 `None`、闸门周不报 `LONG_RUN_SHARE`/`LONG_RUN_TOO_FAST`/`LONG_RUN_DISTANCE`、P1 easy 日不计灰区、`BASE_PACE_TOO_FAST` 仍保留） |
| `test_render.py` | 计划/单日/周/日报渲染、缺失日期、计划 vs 实际（含「计划跑步 + 实际只做力量」必须显示「只做了力量」而不是「完成」） |
| `test_race.py` | 半马/10K/5K 热调整、Riegel、配速分段、目标可行性、耐力缺口、非法输入拒绝 |
| `test_db.py` | 时间窗、负荷/ACWR、PB、最长跑、健康汇总与疼痛透传、无库降级、实际质量课识别（Z4+Z5 占比与绝对分钟双闸门、无分区时回落 load/km）、**睡眠结构**（效率/REM%/深睡%/觉醒分钟、缺失字段返回 None 而不是 0、睡眠分连击与 14 天睡眠债） |
| `test_docs.py` | 文档一致性契约：护栏数字与 21 个冲突代码必须出现在 SKILL.md |

测试不依赖真实 Garmin 会话，也不依赖生产库；fixtures 在 `tests/fixtures/`。

## 9. 故障排查

| 症状 | 原因 | 处理 |
|---|---|---|
| `CDP endpoint ... not reachable` | Chrome 没开调试端口 | 用 `--remote-debugging-port=9994` 重启 |
| `No connect.garmin.cn tab found` | 没有业务标签页 | 打开 connect 首页；skill 会尝试新建 |
| `Garmin tab is on the login page` | 会话过期 | 在 Chrome 完成登录 |
| `Garmin API ... 401/403` | CSRF/会话失效 | 刷新页面，重新 `fetch` |
| `Garmin API ... 404` | 计划/课被替换 | `fetch --refresh`；必要时 `--plan-id` |
| `taskList 为空` | 计划已结束或选错计划 | `plan` 看日期；`fetch --plan-id` |
| 计划只有 7 天 | 自适应计划只物化两周 | 正常；下周再 fetch |
| `WELLNESS_STALE` | 手表未同步 | 先跑同步脚本；或按当晨手表数据复核 |
| `本地数据库 ... 未找到` | 路径不对 | 设 `PBRUN_DB` 或 `--db` |
| 日报数字与 Garmin 页面不一致 | 页面显示的是摘要/取整 | 以 `plan.json` 与逐步骤为准 |
| 缓存过期警告 | `fetched_at` > 6h | `gc.py fetch` |

## 10. 升级与兼容

- `schema_version=1` 只增字段，不删不改语义；消费方按字段存在性降级。
- 新增端点或字段时，先加 fixture，再改 `model.py`，最后补测试。
- 不把 Garmin 的临时字段（`*I18nKey`、`displayOrder`）写进归一化层。
- 变更处方规则时，同步更新 `references/coaching-guardrails.md` 与测试。

## 11. 卸载

删除目录即可：

```bash
rm -rf /home/ubuntu/project/pbRun/.opencode/skills/garmin-coach
rm -rf ~/.cache/garmin-coach
```

不会影响 pbRun 主库或 Garmin 账号。
