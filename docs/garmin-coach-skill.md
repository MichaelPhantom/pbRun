# Garmin Coach 计划读取与 P1 处方合并

> 代码位置：`.opencode/skills/garmin-coach/`
> 首次落地：2026-12-01 ｜ 规则 v2：2026-12-05 ｜ 计划 1131268（半马129，FBT_ADAPTIVE）｜ Garmin CN

## 1. 它解决什么问题

Garmin 的自适应半马计划按**配速**排课，目标是 1:29:30；pbRun 的 P1 有氧重建按
**心率**执行，目标是先把 10km/h 闸门心率压到 ≤137（12 个月目标 ≤134）。两者每天都在冲突：

- Garmin 基础课 `5:19–6:00/km`，对这位运动员是灰区，P1 轻松区是 `6:35–6:45/km`；
- Garmin 长距离只排 62min（约 11km），P1 要求 16–20km（≤45% 周量）；
- Garmin 会把冲刺课排在闸门复测日；
- 自适应计划每天可能改课，且只物化当前周 + 下一周。

这个 skill 把 Garmin 计划变成**可执行的输入**：读计划、合并本地健康/活动数据、
按 P1 规则覆盖、输出当日处方，并把每一次覆盖记录成冲突代码。

设计原则：**Garmin 是输入，不是权威；覆盖必须留痕，不能静默改课。**

## 2. 快速开始

```bash
cd /home/ubuntu/project/pbRun

python3 .opencode/skills/garmin-coach/scripts/gc.py doctor   # 连通性体检
python3 .opencode/skills/garmin-coach/scripts/gc.py fetch    # 抓计划（每天会变）
python3 .opencode/skills/garmin-coach/scripts/gc.py brief --date 2026-12-01
```

前置条件：

- Chrome 已登录 `https://connect.garmin.cn`，CDP 监听 `127.0.0.1:9994`；
- `python3 -c "import websocket"` 通过；
- 主库可读：`/mnt/oci-block/pbrun-data/activities.db`（只读打开）。

## 3. 架构

```text
Chrome (CDP 9994)
  └─ 已登录会话内 fetch（cookie 不落盘）
       ├─ trainingplan/fbt-adaptive/{id}   → 计划 + 两周 taskList
       ├─ calendar-service/events          → 比赛目标（customGoal，秒）
       └─ workout-service/fbt-adaptive/{u} → 逐步骤课表
              ↓
       model.py   归一化（schema_version=1，配速 m/s → 秒/km）
              ↓
       rules.py   P1 冲突引擎 + 恢复三灯 + 当日处方
              ↓
       render.py Markdown 日报 / 单日 / 周视图
              ↓
       cache.py  ~/.cache/garmin-coach/（原子写 + history 快照）
```

| 模块 | 职责 |
|---|---|
| `cdp.py` | 自包含 CDP 客户端（不依赖 cft 的 `cdp_client.py`） |
| `api.py` | 端点封装、active plan 选择、workout 详情缓存 |
| `model.py` | 计划/课表归一化、配速换算、距离估算 |
| `rules.py` | 冲突检测、恢复判定、质量剂量、处方生成 |
| `race.py` | 四场比赛导出的配速/心率/补给/中止执行卡（`gc.py race`、`gc.py equiv`） |
| `render.py` | 日报/单日/周/计划渲染 |
| `db.py` | 只读 SQLite：wellness、负荷、PB、最长跑 |
| `cache.py` | 缓存与每日快照 |
| `cli.py` / `gc.py` | 命令入口 |

## 4. 判读规则（优先级从高到低）

| 优先级 | 规则 | 执行 |
|---|---|---|
| 1 | 恢复红灯 / 疼痛（RHR≥49 / BB<60 / 睡眠<5.5h / HRV LOW≥2 天 / 疼痛>2/10） | 休息，闸门与质量课顺延 |
| 2 | 闸门复测日（含前一天） | 闸门优先；前 72h 无质量课、48h 无完整力量、前一天全休 |
| 3 | P1 心率上限 | 轻松 ≤133、恢复 ≤128、长距离 ≤146、阈值目标 178/封顶 ≤182、半马全程平均 ≤174 |
| 4 | 质量课剂量 | 每 10 天 1 次；全量 4×4min、黄灯 3×4min、红灯跳过 |
| 5 | 力量 | 每周 2 次；质量课前 48h 不做；跑前激活不算 |
| 6 | 跑量 | 月 ≤200km、周 44–46km；长距离 16–20km 且 ≤45% 周量 |
| 7 | Garmin 配速/目标 | 只作参照 |

恢复三灯（用最近一条 `daily_wellness`，日报标数据日期）：

| 灯 | 条件（任一） | 处方 |
|---|---|---|
| 绿灯 | RHR≤46、睡眠≥6.5h、近 3 晚≥6.0h、BB≥70、HRV BALANCED | 按计划，仍受心率上限 |
| 黄灯 | 介于绿红之间 | 4km / HR≤128 / 6:50–7:00 |
| 红灯 | RHR≥49、BB<60、睡眠<5.5h、近 3 晚<5.5h、HRV LOW≥2 天、疼痛>2/10 | 休息 |

冲突代码：`GOAL_MISMATCH`、`BASE_PACE_TOO_FAST`、`LONG_RUN_TOO_FAST`、`LONG_RUN_DISTANCE`、
`LONG_RUN_SHARE`、`GATE_CONFLICT`、`GATE_EVE`、`GATE_READINESS`、`RECOVERY_RED/AMBER`、
`QUALITY_DENSITY`、`GREY_ZONE_VOLUME`、`WEEKLY_VOLUME`、`MONTHLY_VOLUME`、
`STRENGTH_MISSING`、`STRENGTH_SPACING`、`WELLNESS_STALE`、`PACE_TARGET_NOT_HR`、
`PLAN_MATERIALIZATION`。

完整规则见 `.opencode/skills/garmin-coach/references/coaching-guardrails.md`。

### 4.1 比赛执行（2026-12-05 起）

四场比赛的逐秒复盘导出五条硬规则：

| 规则 | 值 | 依据 |
|---|---|---|
| LTHR | 178–179（目标 178，封顶 182） | 3/15 半马 172/178；11/29 20min 178.5；Garmin 自动 179 |
| 半马 HR | 前半 ≤176；全程平均 ≤174；最高 ≤182 | PB 全程平均 172；11/01 平均 177、49% ≥LTHR 后崩 |
| 半马配速 | ≤15°C 4:55–5:00；≥22°C 5:01–5:06 | 03/15 4:54 @12°C；11/01 4:56 @22°C 是超支 |
| 第一公里 | 半马 ≤5:09（22°C）；10K ≤4:49；5K ≤4:26 | 两场 PB 第一公里都最慢 |
| 热调整 | 半马 +0.8、10K +0.6、5K +0.5 s/km/°C | 上限 +20s/km；心率上限不变 |

`gc.py race --distance half --temp 22 --goal 1:43:00` 输出分段配速、HR 上限、补给与中止规则；
`gc.py equiv --time 46:18 --from 10k --to half` 输出 Riegel 1.06 等效（1:42:09），只作校验。
暖天不要把 12°C 的 PB 配速直接搬过来。

## 5. 数据口径

| 数据 | 来源 | 单位/口径 |
|---|---|---|
| 计划课表 | `workout-service/fbt-adaptive/{uuid}` | `pace.zone` 的 `targetValueOne/Two` 是 **m/s**，One 是快端 |
| 比赛目标 | `calendar-service/events` | `customGoal.value` 单位**秒** |
| 活动距离 | `activities.distance` | **km** |
| 活动配速 | `activities.average_pace` | **秒/km** |
| 恢复时间 | `activities.recovery_time` | **分钟** |
| 健康 | `daily_wellness` | RHR、睡眠秒、BB、HRV 状态 |

三条铁律：

1. 自适应计划只物化两周，**禁止外推**；
2. 所有区间判定用**心率**，腕式光学不可用于闸门；
3. 复盘逐秒核查，不用 lap 聚合值或功率相关性做标定。

## 6. 运维

```text
~/.cache/garmin-coach/
├── plan.json            # 归一化计划（schema_version=1）
├── raw/                 # 原始响应，便于复盘
├── workouts/<uuid>.json # 课表详情，TTL 6h
├── history/YYYY-MM-DD.json  # 每日快照（按 content_hash 去重）
└── brief/YYYY-MM-DD.md  # 渲染后的日报
```

- 覆盖默认护栏：`~/.cache/garmin-coach/guardrails.json`（只写要改的键）；
- 计划变化：`gc.py history --diff` 对比最近两次快照；
- 建议 cron：05:40 `fetch`、06:10 `brief`（先跑 `cft/garmin/sync_cn_daily.sh`）；
- 删除整个缓存目录是安全的。

## 7. 测试

```bash
python3 -m pytest .opencode/skills/garmin-coach/tests -q
# 54 passed
```

覆盖：配速换算、休息日、冲刺/力量课归一化、周统计、目标不匹配、灰区、
闸门冲突/闸门前夜/`GATE_READINESS`、恢复三灯、质量剂量（4×4/3×4/12min/跳过）、
长距离距离与占比、半马/10K/5K 热调整与 Riegel、处方分支、渲染、数据库时间窗与降级，
以及**文档一致性契约**（`test_docs.py` 把护栏数字和冲突代码钉进断言）。
fixtures 是 2026-12-01 的真实响应，不依赖 Garmin 会话与生产库。

## 8. 工程复盘：这次踩过的坑

### 8.1 休息步骤继承了冲刺配速

**现象**：12/03 冲刺课 `7×10s @2:44–3:10/km + 3min 休息` 被算成 **12.02km**，
实际只有 4.82km，整周跑量虚高 7km。

**根因**：距离估算在没有 pace target 时回落到课表 `description` 的配速，
而 `rest` 步骤本来就没有目标，于是 7×3min 休息被当成冲刺跑。

**修复**：`rest` / `recovery` 步骤距离恒为 0；fallback 只用于**没有步骤详情**的跑步课。

**防线**：单测断言冲刺课 4.82km、周跑量 37.12km；周统计与单课距离互相校验。

### 8.2 健康数据滞后把黄灯误判成红灯

**现象**：12/01 06:00 出日报时，wellness 还停在 11/30；近 3 晚 5.5h 触发红灯，
处方直接变成“今天休息”，但实际规则是 <5h 才红。

**根因**：阈值写死在代码里（5.5h），和文档（<5h）不一致；且没有区分
“数据缺失”和“数据是昨天的”。

**修复**：3 晚均值 <5.0h 才红、5.0–6.5h 黄；新增 `WELLNESS_STALE`，
把“出发前看手表复核”写进处方。

**防线**：三档 fixture（green/amber/red）各断言一次处方；日报显式打印数据日期。

### 8.3 闸门日被 Garmin 排了冲刺课

**现象**：Garmin 把 `冲刺训练 44min` 排在 12/03，正好是 P1 闸门复测日。

**根因**：外部计划不知道内部测试日，冲突只能由本地规则发现。

**修复**：`GATE_CONFLICT`（前 72h 有质量课 / 48h 有完整力量）+ `GATE_EVE`（前一天有跑步）；
闸门日直接返回 `gate_test` 处方，前一日强制 `rest`。

**防线**：测试断言 12/02 = rest、12/03 = gate_test、红灯时 `postpone_gate`。

### 8.4 半马 PB 搜不到

**现象**：`personal_best(21.0975)` 返回 None，日报只能拿 11/01 的 1:48 当 PB，
`GOAL_MISMATCH` 的差距算错。

**根因**：GPS 半马实际距离是 21.172 / 21.254 / 21.289km，50m 容差窗口全部错过。

**修复**：容差改为 0.3km。

**防线**：DB 测试用 21.1km 样本断言 PB 与 `time_label`。

### 8.5 显式 DB 路径回落生产库

**现象**：测试传入不存在的临时库路径，`find_db` 却回落到生产库，测试“通过”了，
但读的是真实数据。

**根因**：`explicit` 只是候选列表的第一项，失败后继续找环境变量和默认路径。

**修复**：显式路径是契约，不存在就返回 None，绝不回落。

**防线**：`test_missing_database_degrades_gracefully` 断言 `available is False`。

### 8.6 文档比代码慢半拍

**现象**：恢复跑配速从 `6:35–6:45` 改为 `6:50–7:00` 后，`SKILL.md` 改了，
但 `output-template.md` 的两处示例、`operations.md` 的护栏表还是旧值。

**根因**：规则散落在 5 个 Markdown 文件里，没有单一事实源。

**修复**：以 `rules.py:Guardrails` 为唯一事实源，改完代码后 `grep` 全部文档逐条核对；
本次同步了恢复配速、`GATE_EVE`、`TRAINING_READINESS_BASE` 5km 上限、
`WELLNESS_STALE`、闸门前夜规则。

**防线**：文档改动与代码改动放在同一个 commit；提交前跑测试 + grep 关键词。

### 8.7 测试断言跟着口径走，而不是反过来

**现象**：修好休息步骤后，3 个旧断言（12.02km、44.32km、4.83km）失败。

**处理**：先确认真实响应与规则，再更新断言；没有为了让测试变绿去改业务代码。

**教训**：断言失败先问“是代码错了还是口径变了”，两者处理方式完全不同。

### 8.8 先跑真实链路，再写文档

**做法**：`doctor → fetch → brief → week → plan → history` 全部在真实账号上跑通，
再据实际输出写 `api.md` / `workout-semantics.md` / `output-template.md`。

**收益**：文档里的字段名、单位、坑位（`targetValueOne` 是快端、`taskList` 只有两周、
`customGoal` 是秒）都来自实测，不是猜的。

## 9. 已知边界

- **只读**：不修改 Garmin 计划，不写 Garmin 任何接口。
- **只物化两周**：更远的课表不存在；`PLAN_MATERIALIZATION` 会提示。
- **单账号**：依赖浏览器里已登录的会话；换账号需重新登录。
- **CDP 依赖**：Chrome 必须开着 9994 端口；无头模式首次登录会被风控。
- **本地库可选**：无库时只能出计划，不能出恢复处方。
- **不替代教练判断**：疼痛、伤病、比赛周由人覆盖规则。

## 10. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-01 | 首次落地：计划读取、归一化、冲突引擎、日报、30 个测试 |
| 2026-12-01 | 修复休息步骤距离、恢复阈值、PB 容差、DB 回落；补 `GATE_EVE`、`WELLNESS_STALE` |
| 2026-12-01 | 文档一致性契约（`test_docs.py`），测试 33 例；接入 CI Python 门禁 |
| 2026-12-05 | v2：四场比赛复盘；LTHR 178–179；半马 4:55–5:00/22°C 5:01–5:06；G0 阈值 RHR 46/49、BB 70/60；G1 137/140/141；质量课 1 次/10 天、4×4/3×4；长距离 16–20km、≤45%；`LONG_RUN_DISTANCE`/`GATE_READINESS`；`gc.py race`/`equiv`；测试 54 例 |
