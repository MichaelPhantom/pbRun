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
python3 .opencode/skills/garmin-coach/scripts/gc.py goals    # 比赛目标可行性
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
| 7 | 比赛目标可行性 | 目标折 10K（半马先减 221 秒缺口）÷ 剩余周数 ÷ 历史 3.7 秒/周；>3x 判不可达 |
| 8 | Garmin 配速/目标 | 只作参照 |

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
# 117 passed
```

覆盖：配速换算、休息日、冲刺/力量课归一化、周统计、目标不匹配、灰区、
闸门冲突/闸门前夜/`GATE_READINESS`、恢复三灯与空指标、疼痛、G1 前置顺延、
质量剂量（4×4/3×4/12min/跳过）与已完成课间隔、P1 周期化覆盖、力量激活、同日力量提示、
长距离距离/占比/黄灯剂量、半马/10K/5K 热调整与 Riegel、非法比赛输入、处方分支、渲染、
数据库时间窗与降级、比赛目标可行性（耐力缺口、历史进步速率、闸门/比赛冲突），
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

### 8.9 v2 审计：七个静默失效点

v2 落地后做了一次从规则到代码到文档的对抗性复核。共同特征：**没有报错，但结论悄悄
偏向更激进或更省事的一边**。

1. **空 wellness 判绿灯**：有日期、指标全空时 `green` 初值为 True，直接输出绿灯。
   修复：任一指标为空 → `unknown`；未知不测闸门、不做质量课。
2. **G1 黄灯硬测**：黄灯但睡眠 6.3h、RHR 47 仍返回 `gate_test`，读数被污染。
   修复：睡眠<6.5h、RHR>46、疼痛≥1/10 或数据缺失 → `postpone_gate`。
3. **质量间隔只在冲突表**：`QUALITY_DENSITY` 会警告，处方仍照做第二次。
   修复：处方层直接降级为轻松跑；且只按**已完成**的质量课计算，跳过的课不占额度
   （12/03 冲刺未执行，不阻塞 12/09）。
4. **纯力量日黄灯仍做完整力量**：恢复未到绿灯时，完整力量改 10min 激活并顺延。
5. **同日力量漏提示**：跑步日排了完整力量，处方只写跑步。修复：所有跑步分支加
   `_add_strength_note`；恢复非绿灯时提示顺延。
6. **疼痛没进恢复判定**：疼痛只写在文档里。修复：>2/10 红、1–2/10 黄；DB 汇总
   透传 `pain`/`pain_score`。
7. **比赛/Riegel 非法输入**：目标 0 或负数、Riegel 时间/距离/指数 ≤0 会算出荒谬结果。
   修复：全部 `ValueError`。

**教训**：规则引擎最危险的不是抛异常，而是“默认通过”。每个 `green`/`full` 默认值都要
问一句：数据真的支持它吗？文档里的“应该”必须落到处方分支和测试断言，否则只是愿望。

### 8.10 5K 分段表与 `race.py` 漂移

**现象**：文档写 km1 4:15–4:20、km2–5 4:05–4:15；`race.py` 15°C 实际输出
4:17–4:22 / 4:10–4:14 / 4:06–4:10。两边都“看起来合理”，但没有契约。

**修复**：文档表格改为代码输出，并注明“以 `gc.py race` 为准”；新增
`test_five_k_segment_table_matches_code`，直接调用 `five_k_race_plan(15.0)`，
把每段配速与 HR 上限钉进 `SKILL.md` 和 `coaching-guardrails.md`。

**教训**：示例表格也是接口。只要文档里出现可计算的数字，就应该由测试从代码生成或校验。

### 8.11 P1 周期化没有进处方层

**现象**：`training-plan.md` 写 12/06 长距离 16km、12/09 阈值 #1；但 Garmin 12/06 只排
59min 基础课，12/09 还没物化。`gc.py brief` 在绿灯早晨会给出 8km 轻松跑，甚至“Garmin
休息日”，与 P1 计划直接冲突。

**根因**：处方引擎按 Garmin 的 `is_long` / `is_quality` 分支，P1 周期化只存在于文档，
没有进入代码。Garmin 是输入不是权威，但代码里没有覆盖入口。

**修复**：`Guardrails.p1_sessions`（日期 → `long_run` / `quality` / `easy` / `strength` /
`rest`）在处方层注入 P1 关键课；覆盖会在 `reasons` 写明，不静默替换。当前钉了
12/06–12/12 的关键课（含 12/08 轻松让 Garmin 节奏课让位、12/10 力量让冲刺课让位）。
覆盖仍走原有的恢复、质量间隔、力量提示分支，不能绕过闸门与 10 天规则。
长跑日恢复黄灯但睡眠≥6.0h、RHR≤47 → 10km 轻松（HR≤133）；更差 → 4km 恢复或休息。

**防线**：九条测试分别断言长距离覆盖、黄灯 10km/4km 剂量、未物化日的阈值课、
easy/strength 覆盖 Garmin 质量课与休息日、力量日绕过 Garmin 冲刺课，以及覆盖仍受
已完成质量课间隔约束。`p1_sessions` 与 `training-plan.md` 必须同 commit 修改。

### 8.12 目标只写在文档里，没人算过

**现象**：`training-plan.md` 写了「2027-02-28 半马 1:39」，但没人算过 77 天从 45:20
到 43:12 意味着什么。同时 `G1 #3` 排在 **2027-02-27**，距比赛 1 天——闸门要全休前置，
比赛要减量，两个日历事件根本不能共存。

**根因**：目标、闸门、比赛是三张表，各自维护，没有交叉校验。目标写得越具体越像承诺，
越不会有人去算。

**修复**：把比赛日期写进 `race_calendar`，用 `assess_race_goal` 判定：

1. 半马目标先减 `half_endurance_gap_sec=221`（3:41）再折 10K——10K 速度买不到半马耐力；
2. 当前能力取**最强的 10K 等效**，避免把耐力缺口算两遍；
3. `所需速率 ÷ 历史 3.7 秒/周` ≤1.5 可达 / 1.5–3 需检查点 / **>3 判不可达**。

结论：2/28 的 1:39 是 **3.8x**，判不可达，现实目标 1:44–1:45；1:39 只在 1/31 的 10K
跑到 43:30 内才启用。`GATE_RACE_CLASH` 拦下 02-27 与 02-28 的冲突，G1 #3 提前到 02-13。

**一个中途踩到的坑**：第一版把半马 PB 当能力基准，结果缺口被减两次，同一场比赛
在 `gc.py goals` 报 3.82x、在 `gc.py brief` 报 5.34x。修法是让 `detect_conflicts`
接收 `current_10k_pb`，两个入口共用同一个基准，并有测试断言 `brief` 与 `goals` 一致。

**防线**：八条 `test_race.py`（缺口先减、不可达/可达/远期可达、非法输入、缺 PB）+
八条 `test_rules.py`（critical 级别、10K 等效 info、窗口外静默、过去静默、闸门冲突、
基准一致性、空日历不改行为）+ 三条 `test_docs.py`（命令与代码在文档里、缺口数字、
默认值合理性）。

### 8.13 上游改了一个字符串，两条规则同时失效

**现象**：12/14 重新登录后抓到的新计划里，Garmin 把阈值课的 `trainingEffectLabel`
从 `THRESHOLD` 改成了 `LACTATE_THRESHOLD`。代码里的 `QUALITY_EFFECTS` /
`QUALITY_PHRASES` 还是旧值，于是 `is_quality` 静默变成 `False`。

后果不是显示错，而是两条安全规则同时失声：

- 12/17 那节阈值课距 12/19 闸门只有 **48 小时**，本该触发 `GATE_CONFLICT` critical；
- 12/15 与 12/17 两节阈值课只隔 **2 天**，本该触发 `QUALITY_DENSITY`。

两个都没报。计划看起来「本周 0 次质量课」，而实际排了两节。

**根因**：把上游枚举值当成稳定常量。字典里查不到时 `.get(key, key)` 不抛错，
`is_quality` 的布尔表达式也不抛错——整条链路没有一个地方会因为「不认识这个词」而失败。

**修复**：补齐 `LACTATE_THRESHOLD`（effect 与 phrase 两处），并把「未收录即失败」
写成测试：扫描 fixtures 里所有 `trainingEffectLabel` / `workoutPhrase`，任何不在
`EFFECT_LABELS` / `PHRASE_LABELS` 里的值都让测试失败。同时把真实响应存成
`fixtures/workout_lactate_threshold.json`，断言它必须判为质量课——已验证把
`LACTATE_THRESHOLD` 从集合里删掉后该测试确实失败。

### 8.14 冲突报了，处方照开

**现象**：`GATE_CONFLICT` 正确报出「12/17 距闸门 48 小时」，但 `gc.py brief --date
2026-12-17` 的处方仍然是完整的 `4×4min @178`。报警和处方是两条独立路径，只有前者读了
闸门缓冲。

**根因**：`build_prescription` 里只有「当天是闸门」「闸门前一天」两个分支，没有
「闸门前 72 小时」。规则引擎知道，处方层不知道。

**修复**：在 `build_prescription` 的 quality 分支最前面加闸门缓冲判断：距闸门
`0 < hours <= gate_quality_buffer_hours` 时降级为 5km 轻松（恢复非绿灯 4km），并在
`reasons` 写明「距闸门 N 小时，P1 要求 72 小时无质量课」。闸门是可顺延的测量，
质量课可以顺延——所以让闸门赢。

### 8.15 计划不是训练记录

**现象**：12/09 实际跑了一节 `VO2max 5×1km`（Z4+Z5 占 32.7%），但 12/15 的处方仍说
「距上次质量课 ≥10 天」。原因是 `_previous_quality()` 只遍历计划里的课，而 Garmin
只物化两周；12/09 那节早已滚出计划窗口。

**根因**：把「计划里有什么」当成「实际练了什么」。这在本项目已经出现过一次
（8.11 P1 周期化），是同一个认知错误的第二次发作。

**修复**：新增 `Database.last_quality_run()`，直接看实际活动：Z4+Z5 占比 ≥10%
**或** 绝对时长 ≥8 分钟即判为质量课；没有分区数据时回落到 `load/km ≥ 9.0`。
`build_prescription` 同时取「计划内的上次质量课」和「实际的上次质量课」，取更近的那个。

**注意**：`ACTIVITY_COLUMNS` 原本不含 `time_in_hr_zone`，第一版实现因此拿不到分区、
退化成 load/km 并误判 12/09。已补进列清单——这也是「字段没查出来不会报错，只会静默
走兜底」的又一个例子。

**防线**：`test_model.py` 2 条（标签漂移 + fixtures 未收录即失败）、
`test_rules.py` 4 条（闸门 72h 降级、72h 外不误伤、实际质量课阻断间隔、间隔外不阻断）、
`test_db.py` 6 条（分区解析、双闸门、绝对分钟、无分区回落、零距离、真实库跳过轻松跑）。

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
| 2026-12-05 | v2.1 审计：空指标 `unknown`；G1 前置（睡眠/RHR/疼痛/数据）不满足顺延；质量间隔按已完成课计算并进处方层；恢复非绿灯时完整力量改 10min 激活；同日力量提示；疼痛进 G0；比赛/Riegel 非法输入拒绝；5K 分段表与 `race.py` 契约化；P1 周期化覆盖（`p1_sessions`：long_run/quality/easy/strength/rest）；测试 74 例 |
| 2026-12-13 | v2.2 比赛目标算术：`race_calendar`（按日期的执行目标 + 前置条件）；`assess_race_goal`/`required_10k_for_half`；`half_endurance_gap_sec=221`（10K 45:20 推 1:40:01，实际 1:43:42，缺口 3:41，折 10K 前先减）；`historical_progress_sec_per_week=3.7`；`RACE_TARGET_GAP`（>3x 判不可达）、`GATE_RACE_CLASH`（闸门与比赛 ≤14 天）；`gc.py goals`；2027-02-28 半马 1:39 判 3.8x 不可达，现实目标 1:44–1:45，G1 #3 从 02-27 提前到 02-13；测试 97 例 |
