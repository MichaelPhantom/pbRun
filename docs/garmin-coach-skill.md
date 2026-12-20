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
| 半马配速 | ≤15°C 4:55–5:00；≥22°C 5:05–5:10 | 03/15 4:54 @12°C；11/01 4:56 @22°C 是超支 |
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
# 152 passed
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

结论：当时（2026-12-13）2/28 的 1:39 判定为 **3.8x** 不可达；**2026-12-20 用户定稿后
目标改为锁定硬目标 ≤1:40:00（理想 1:35–1:39）**，算法仍将 2/28 标为约 3.4x `unrealistic`，
但不改阈值、不降级目标、不设旧默认回退；1/31 10K ≤43:39 只决定用哪张执行卡。
`GATE_RACE_CLASH` 拦下 02-27 与 02-28 的冲突，G1 #3 提前到 02-13。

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

### 8.16 绿灯是用「睡了多久」判的，不是「睡得好不好」

**现象**：12/14 晨起 RHR 44、BB 90、HRV 91、睡眠 6.75h，恢复模型判**绿灯**，
处方给 6.5km 轻松跑。但同一份数据里：6.75h 里醒了 **90 分钟**、REM 只有 **29min（7.2%）**、
睡眠效率 82%；而且这已经是**连续第 5 晚** `sleep_score < 50`。

**根因**：`recovery_status()` 只读 `wellness["sleep_hours"]`。`sleep_score`、
`sleep_awake_seconds`、`sleep_rem_seconds` 从第一天起就在 `WELLNESS_COLUMNS` 里，
`summarize_wellness()` 甚至已经把 `sleep_score` / `rem_min` 传出来了——**字段一路都在，
只是判定函数从来没看**。这是本项目最贵的一类缺陷：不是算错，是**根本没进模型**，
所以永远不会报错，也永远不会有人发现。

**为什么不能直接翻灯**：RHR 44 / BB 90 / HRV 91 配碎片化睡眠，和 RHR 48 / BB 62 配
碎片化睡眠不是同一具身体。前者自律神经恢复良好，只是修复质量差；后者是整体疲劳。
把两者并成一个分数，会为了一个数字砍掉一次本来该跑的轻松跑——那正好违背
「不执着于数字、适配真实生活」的原则。

**修复**：分成两轴。

1. `db.sleep_architecture(row)` 逐晚算效率（睡着 / (睡着+醒着)）、REM%、深睡%、觉醒分钟；
   缺失字段一律返回 `None`。`summarize_wellness()` 再汇总睡眠分连击、睡眠分均值、
   14 天睡眠债（目标 7h/晚）。
2. `rules.sleep_quality()` 给第二轴：`good` / `fragmented` / `poor` / `unknown`。
   `poor` = 连续 3 晚 <50 分，**或**单晚同时破 2 条硬轴（效率<80%、觉醒≥90min、REM<10%）。
3. 第二轴**不改灯，只封顶剂量**：`poor` → 质量课降 3×4min（HR≤178）、长距离封顶 16km；
   闸门 7 天内 → `GATE_SLEEP_CONFOUND`。

**两个中途抓到的真缺陷**（都是自己写的第一版）：

- `_pct(part, whole)` 用 `part or 0`，于是「没有 REM 数据」被算成 **0% REM**，
  也就是把「未知」判成「最差」。测试 `test_sleep_architecture_returns_none_rather_than_guessing`
  抓住了它。同理 efficiency 在缺 `sleep_awake_seconds` 时算成 **100%**。
- 第一版只用「连续 3 晚」判 `poor`，于是单晚 82% 效率 + 90min 觉醒 + 7% REM 被判成
  `fragmented`（不封顶）。一晚坏成这样不需要等三天。改成「连击 **或** 双硬轴」。

**防噪**：REM 7.2% 同时低于 10%（硬）和 12%（软），第一版把两行都打印出来
（「REM 7.2% < 10%」紧跟「REM 7.2% < 12%」）。现在每个轴只出一条原因。

**为什么这件事对闸门特别重要**：G1 是**固定配速**（10.0km/h）下读心率。睡眠不足直接抬高
心率读数 → 判「有氧效率差」→ 后面四周剂量全按错的基线排。所以闸门 7 天内睡眠修复不足
必须单独报警，且测日仍差就顺延一天。**闸门是可顺延的测量，不是必须完成的考试。**

**防线**：`test_db.py` 4 条（效率/占比计算、缺失字段返回 None、连击与睡眠债、
好夜重置连击）、`test_rules.py` 8 条（结构而非时长、不改灯、单晚碎片化不封顶、
未知、剂量封顶、处方降级、冲突代码、长距离封顶/健康夜不封顶、单晚双硬轴判 poor、
同轴不重复、闸门混杂）、`test_render.py` 1 条（日报必须同时显示时长与结构）、
`test_docs.py` 2 条（阈值与代码同步、文档写明「只封顶剂量」）。

### 8.17 覆盖进了处方层，没进报表层（第三次发作）

**现象**：给 12/14 出日报，标题写「轻松跑：按 HR≤133」，同一份日报往下三张表却各说各的：

- 「本周计划 vs 实际」把 12/14 标成「休息 / 按计划休息」；
- 「未来 7 天」原样列出 Garmin 的 12/15、12/17 两节阈值课和 12/19 的 18km 长距离；
- 12/19 明明就是闸门日，表里还是 Garmin 的「长距离跑」。

**根因**：`render_week_vs_actual()` 和 `_render_next_days()` 都只读 `plan`（Garmin 原始
课表），而 `build_prescription()` 读的是 P1 覆盖层。同一个覆盖逻辑只活在处方层。
这是 8.11（P1 周期化没进处方层）和 8.14（冲突报了、处方照开）的第三次发作——
**每次都是「新规则加在一个地方，旧的地方还在读旧数据」**，只是这次的旧地方是报表。

**修复**：两张表都接受 `guardrails`，按同一优先级渲染：闸门日 > `p1_sessions` >
今日处方 > Garmin 原始行。今日那一行直接复用标题的措辞，所以表格不可能和标题矛盾。
P1 覆盖日不再显示 Garmin 的距离（那是被取代那节课的距离），改为在表下注明
「P1 覆盖日的距离在当天处方里给出，这里不提前承诺具体公里数」。

**顺带修的一个语义错**：`p1_sessions` 里写 `rest` 的日子原来显示「未完成」——
把「按计划休息」当成「没完成训练」。P1 定的是休息，休息就是执行结果。

**防线**：`test_render.py` 2 条（P1 覆盖 + 今日处方 + 闸门渲染正确；已有活动时不被处方
覆盖），外加 `test_next_days_without_guardrails_keeps_garmin_rows`（无 guardrails 时
退回 plan-only，不能崩）。

### 8.18 假警报的第三种形态：Garmin 那一行根本不会发生

**现象**：12/15 的日报有三条警告同时说「这周太多了」，但那一周实际只跑 39.5km：

- `WEEKLY_VOLUME`：「跑量约 47.3km」（超 46 上限）；
- `MONTHLY_VOLUME`：「按 4.33 周/月推算约 205km」；
- `LONG_RUN_SHARE`：「周量约 35.0km，P1 长距离 16.9km = 48%」。

三条全部来自 Garmin 的投影，而 Garmin 的投影里 12/19 是一节 **18.03km 长距离**——
那天是闸门日，只会跑 30 分钟跑步机。

**根因**：`WEEKLY_VOLUME` / `MONTHLY_VOLUME` / `LONG_RUN_SHARE` 读的是
`week.running_km`，而 `p1_sessions` 和闸门日会**取消**其中的课。冲突引擎对一节
永远不会发生的课做算术，算出来的当然是假警报。这是 8.17 的同一根因在**冲突层**
的第四次发作：覆盖逻辑进了处方层、进了报表层，还没进规则层。

更麻烦的是「只减不加」也错：把 12/19 的 18.03km 减掉却不补闸门的 5km，周量从
47.3 变成 35.0（真实约 39），`LONG_RUN_SHARE` 立刻翻转成另一个假警报
（16.9/35.0 = 48%）。**减法会制造新的假警报，必须整体替换。**

**修复**：

1. `_p1_week_km(week, guardrails)` —— 按**日历逐日**重算周量：P1 覆盖日取名义
   剂量（easy 6.0 / quality 8.0 / long_run 16.0 / gate 5.0 / rest 0），其余日取
   Garmin 投影。没有任何 P1 覆盖日时返回 `None`，调用方保留 Garmin 原值。
   逐日走日历而不是走 `workouts` 列表，因为 P1 钉住的那天 Garmin 可能**根本没排课**
   （12/14 就是空的），那些公里数仍然属于这一周。
2. `_p1_replaces(workout, guardrails)` —— 判断单节课是否已被取代。
   `GREY_ZONE_VOLUME`、`LONG_RUN_SHARE`、`LONG_RUN_DISTANCE`、`LONG_RUN_TOO_FAST`
   都过这一层。
3. **「P1 easy 日算被取代」是刻意的**：P1 的 easy 是 HR≤133 恢复跑，Garmin 的
   「基础训练」是 5:19–6:00/km 灰区课。两者都叫 easy，但不是同一剂训练，所以
   灰区计数不能读 Garmin 的目标配速。
4. **`BASE_PACE_TOO_FAST` 刻意不过这一层**：那天仍然要跑，所以「别追 Garmin 的
   5:19」这条提醒依然有用。**被取消的课不该给建议，被改写的课该给**——这个不对称
   是设计。同理 `GATE_CONFLICT` 保留：它说的就是「这节别跑」。

**防线**：`test_rules.py` 5 条（`_p1_week_km` 替换而非相减、无覆盖返回 `None`、
闸门周不报三个长距离代码、P1 easy 日不计灰区、`BASE_PACE_TOO_FAST` 仍保留）+
`test_render.py` 1 条（计划跑步 + 实际只做力量 → 「只做了力量」）。

### 8.19 「完成」不是「那天有活动」

**现象**：12/14 计划轻松跑 6.5km，实际做了 45 分钟力量、**跑步 0km**，
「本周计划 vs 实际」表却标成「完成」。一个零跑量的日子藏在一条已经超量的一周里。

**根因**：`render_week_vs_actual()` 的判定是 `if planned_names and actual_names:
status = "完成"` —— 「有活动」被当成「课完成了」。而计划里写的是**跑**。

**修复**：区分 `planned_run`（计划里有跑步，排除休息/力量/闸门）与 `actual_run`
（实际活动类型是 running/track/treadmill）。计划跑 + 实际只做力量 → 「只做了力量」。

**防线**：`test_render.py::test_week_vs_actual_does_not_call_strength_a_completed_run`。

### 8.20 闸门读数真的落在 12/20 中段，目标重新锁定 ≤1:40

**现象**：12/19 G1 #1 未测（无活动），12/20 实际完成 19.25km 渐进长距离。按 G1 协议
取 10.0km/h 窗口（t=1500–3300s，正好 5.00km）中第 10–30 分钟逐秒均值 HR139.15，
折 22°C 后 **HR22≈143.5（10°C）/142.8（12°C）≥141 → 红灯**。这次读数还混杂了
当晚 4.02h 睡眠，但不改变「不升阈值、回轻松区 2–4 周、复测」的处理。

**处理**：删除 W3 的 12/23 Garmin 冲刺课，W3 无质量课、12/21 全休、12/22–24 轻松、
12/25 全休、12/26 长距离封顶 16km 不加速、12/27 轻松/休；力量只在绿灯做完整课，
否则 10min 激活。12/20 后质量刺激按 10 天间隔重算（下一质量课最早 12/30），
下一次干净复测 **2027-01-23**（`gate_test_date` 从 2026-12-19 改为 2027-01-23）。

**目标锁定**：2026-12-20 用户删除旧默认回退，锁定 2027-02-28 半马硬目标
**≤1:40:00（4:44/km）**、理想 **1:35–1:39**。1/31 10K 检查点只决定执行卡：
≤41:23 → 1:35 卡（4:32/4:30/4:28）；≤43:12 → 1:39 卡（4:44/4:42/4:40）；
≤43:39 → 1:40 硬目标卡（4:46/4:44/4:42）；未达 43:39 仍按 ≤1:40 备战与执行。
`gc.py goals` 算法仍会标 `unrealistic`（约 3.4x），这是告警不是降级依据。

**防线**：`test_docs.py` 断言 `Guardrails().gate_test_date == "2027-01-23"`、
`race_calendar["2027-02-28"]` 为 `goal_sec=6000/label="1:40:00"` 且 condition 包含硬目标、
理想区间与三个检查点阈值、且不含旧默认回退；`training-plan.md`/`SKILL.md`/
`coaching-guardrails.md`/`operations.md` 同步目标与闸门日期；`test_docs.py` 的三张执行卡
数值来自 `race.py`/`rules.py` 契约。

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
| 2026-12-05 | v2：四场比赛复盘；LTHR 178–179；半马 4:55–5:00/22°C 5:05–5:10；G0 阈值 RHR 46/49、BB 70/60；G1 137/140/141；质量课 1 次/10 天、4×4/3×4；长距离 16–20km、≤45%；`LONG_RUN_DISTANCE`/`GATE_READINESS`；`gc.py race`/`equiv`；测试 54 例 |
| 2026-12-05 | v2.1 审计：空指标 `unknown`；G1 前置（睡眠/RHR/疼痛/数据）不满足顺延；质量间隔按已完成课计算并进处方层；恢复非绿灯时完整力量改 10min 激活；同日力量提示；疼痛进 G0；比赛/Riegel 非法输入拒绝；5K 分段表与 `race.py` 契约化；P1 周期化覆盖（`p1_sessions`：long_run/quality/easy/strength/rest）；测试 74 例 |
| 2026-12-13 | v2.2 比赛目标算术：`race_calendar`（按日期的执行目标 + 前置条件）；`assess_race_goal`/`required_10k_for_half`；`half_endurance_gap_sec=221`（10K 45:20 推 1:40:01，实际 1:43:42，缺口 3:41，折 10K 前先减）；`historical_progress_sec_per_week=3.7`；`RACE_TARGET_GAP`（>3x 判不可达）、`GATE_RACE_CLASH`（闸门与比赛 ≤14 天）；`gc.py goals`；当时 2027-02-28 半马 1:39 判 3.8x 不可达（该目标与回退方案已于 12/20 废止），G1 #3 从 02-27 提前到 02-13；测试 97 例 |
| 2026-12-14 | v2.3 标签漂移：Garmin `THRESHOLD`→`LACTATE_THRESHOLD` 未收录，`is_quality` 静默为 False，闸门 72h 与 10 天间隔两条规则同时失效；闸门 72h 缓冲进处方层；质量间隔看实际活动（`last_quality_run`）；测试 117 例 |
| 2026-12-14 | v2.4 睡眠结构第二轴：`db.sleep_architecture()`（效率/REM%/深睡%/觉醒分钟）、`summarize_wellness()` 汇总睡眠分连击与 14 天睡眠债、`rules.sleep_quality()`（good/fragmented/poor/unknown）；**不改灯只封顶剂量**：poor → 质量课 3×4min、长距离 16km；闸门 7 天内 `GATE_SLEEP_CONFOUND`；`SLEEP_ARCHITECTURE_POOR`/`_FRAGMENTED`；缺失字段返回 None 而不是 0%；测试 143 例（与 `tests/python` 合计 173） |
| 2026-12-14 | 报表层跟进 P1 覆盖：`render_week_vs_actual()` 与 `_render_next_days()` 接受 `guardrails`，按「闸门日 > p1_sessions > 今日处方 > Garmin 原始行」渲染；`rest` 不再显示「未完成」；今日行复用标题措辞；简报 JSON 带 `guardrails`；测试 143 例（合计 173） |
| 2026-12-15 | v2.5 冲突层跟进 P1 覆盖（8.17 的第四次发作）：`_p1_week_km()` 按日历逐日**替换**而非相减（减法会制造新的假警报）；`_p1_replaces()` 让 `GREY_ZONE_VOLUME`/`LONG_RUN_SHARE`/`LONG_RUN_DISTANCE`/`LONG_RUN_TOO_FAST` 跳过被取消的课，`BASE_PACE_TOO_FAST` 刻意保留；`render_week_vs_actual()` 区分计划跑步与实际跑步（只做力量不再显示「完成」）；12/15 的 4 条假警报全部消除；测试 149 例（合计 179） |
| 2026-12-20 | v2.6 目标锁定与闸门更新：2/28 半马硬目标 ≤1:40:00（理想 1:35–1:39），删除旧默认回退；1/31 10K ≤43:39 硬目标检查点（≤43:12 → 1:39，≤41:23 → 1:35）；12/20 长距离中段承担 G1 #1 并判红灯（HR22≈143.5/142.8 ≥141），下一次闸门 2027-01-23；W3 删除 12/23 冲刺回轻松区、长距离封顶 16km；文档与缓存同步 |
