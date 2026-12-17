---
name: Garmin Coach 计划与 P1 处方
description: 读取 Garmin Coach 自适应跑步计划（connect.garmin.cn），合并 pbRun 本地健康/活动数据，按 P1 有氧重建与 ≤200km/月约束输出当日处方、冲突清单、比赛执行卡和计划快照。用于「今天怎么跑」「Garmin 计划是什么」「计划 vs 实际」「闸门复测怎么排」「比赛怎么配速」。
---

# Garmin Coach 计划读取与 P1 处方合并

Garmin 的自适应计划是**输入**，不是权威。所有跑步课按**心率**执行，配速只作参考；
计划目标、配速区间、休息日都可以被 P1 约束覆盖，但覆盖必须留下明确的冲突记录。

v2（2026-12-05）依据四场比赛的逐秒复盘重写：2025-11-29 10K 49:42、
2026-03-15 半马 1:43:42、2026-10-18 10K 46:18、2026-11-01 半马 1:49:30。
核心结论：**11/01 不是能力退步，是执行失败**——22°C 用 99% LTHR 跑前 10km，
49% 时间 ≥LTHR，14km 后糖原/脱水/后程耐力崩。半马 PB 那场 0% ≥LTHR。

## 何时使用

- 每天早晨问「今天怎么跑」，需要距离 / 配速 / 心率上限 / 路线。
- 查 Garmin 今天、本周、下一周排了什么课。
- 对账「计划 vs 实际」，判断缺课、加课、配速是否跑偏。
- 判断 Garmin 课与 P1 闸门、质量课、力量课、月跑量是否冲突。
- 比赛前生成配速 / 心率 / 补给 / 中止规则执行卡。
- 记录自适应计划的变化（Garmin 每天可能改课）。

不适用：Garmin 登录 / 同步故障（用 `cft/garmin` 管线）；跑鞋与力量动作库（用 `pbrun-coaching`）。

## 快速开始

```bash
cd /home/ubuntu/project/pbRun

# 1. 体检：CDP、Garmin 计划、缓存、本地库
python3 .opencode/skills/garmin-coach/scripts/gc.py doctor

# 2. 抓取（自适应计划每天会变，先 fetch 再 brief）
python3 .opencode/skills/garmin-coach/scripts/gc.py fetch

# 3. 当日整合日报
python3 .opencode/skills/garmin-coach/scripts/gc.py brief --date 2026-12-05

# 4. 比赛执行卡（热天必须重新生成）
python3 .opencode/skills/garmin-coach/scripts/gc.py race --distance half --temp 22 --goal 1:43:00

# 5. 10K ↔ 半马等效校验
python3 .opencode/skills/garmin-coach/scripts/gc.py equiv --time 46:18 --from 10k --to half

# 6. 比赛目标可行性（对照 PB 与历史进步速率）
python3 .opencode/skills/garmin-coach/scripts/gc.py goals
```

前置条件：

- Chrome 已登录 `https://connect.garmin.cn`，CDP 监听 `127.0.0.1:9994`。
- `python3 -c "import websocket"` 通过（`websocket-client`）。
- pbRun 主库可读：`/mnt/oci-block/pbrun-data/activities.db`（只读打开）。

## 每日工作流

1. **体检**：`gc.py doctor`。CDP 或计划失败时先修连接，不要凭记忆排课。
2. **抓取**：`gc.py fetch`。默认缓存课表详情 6 小时；计划元数据每次重抓。
3. **出日报**：`gc.py brief --date YYYY-MM-DD`。
4. **先读四块**：今日结论 → 恢复状态 → 冲突与取舍 → 今日处方。
5. **看数据新鲜度**：出现 `WELLNESS_STALE` 时，以手表当晨 RHR / Body Battery 为准，
   不拿昨天的数据硬套今天的处方。
6. **跑完对账**：同步活动后 `gc.py diff --date YYYY-MM-DD`，检查计划 vs 实际。
7. **记录变化**：`gc.py history --diff` 对比最近两次快照；自适应计划改课时必须留痕。

## 命令

| 命令 | 用途 | 常用参数 |
|---|---|---|
| `fetch` | 抓计划 + 课表详情，写缓存与当日快照 | `--days 14`、`--refresh`、`--all`、`--json` |
| `plan` | 计划总览（目标、阶段、已物化周） | `--date`、`--json` |
| `today` | 某天 Garmin 原始安排 | `--date`、`--json` |
| `week` | 本周 7 天课表 | `--date`、`--json` |
| `brief` | 计划 + 恢复 + 实际 + 冲突 + 今日处方 | `--date`、`--json`、`--stale-hours` |
| `diff` | 本周计划 vs 实际 | `--date`、`--json` |
| `doctor` | 连通性 / 缓存 / 数据库体检 | `--json` |
| `history` | 每日计划快照 | `--diff`、`--json` |
| `race` | 比赛配速 / 心率 / 补给 / 中止执行卡 | `--distance half\|10k\|5k`、`--temp`、`--goal`、`--json` |
| `equiv` | Riegel 1.06 等效成绩（只作校验） | `--time`、`--from`、`--to`、`--json` |

全局参数：`--cache-dir`、`--cdp`、`--db`、`--debug`。

## 数据来源与口径

| 数据 | 来源 | 口径 |
|---|---|---|
| 计划元数据 / 当前周课表 | `/gc-api/trainingplan-service/trainingplan/fbt-adaptive/{id}` | 只物化**当前周 + 下一周** |
| 比赛目标 | `/gc-api/calendar-service/events?trainingPlanId={id}&startDate=1995-01-01` | `customGoal.value` 单位秒 |
| 课表步骤 | `/gc-api/workout-service/fbt-adaptive/{uuid}` | 配速单位 **m/s**，不是 min/km |
| 健康 | `daily_wellness` | RHR、睡眠、HRV、Body Battery、压力 |
| 活动 | `activities` | `distance`=km、`average_pace`=秒/km、`recovery_time`=分钟 |

铁律：

- Garmin 自适应计划**不提供**更远的课表。`taskList` 只有两周，禁止外推。
- `pace.zone` 的 `targetValueOne` 是**快端**，`targetValueTwo` 是慢端，单位 m/s。
- 所有判定用心率；腕式光学在同速度下系统性偏高 6–10 拍，不能用于闸门或区间判定。
- 本地库的 lap 聚合值不能替代逐秒核查。

## Garmin vs P1：判读规则

按下面的优先级覆盖，冲突必须写进日报，不能静默改课。

| 优先级 | 规则 | 执行 |
|---|---|---|
| 1 | 恢复红灯 / 疼痛 | 休息；闸门与质量课顺延；疼痛>2/10 停跑 |
| 2 | 闸门复测日 | 闸门优先于任何 Garmin 课；前 72h 无质量课、48h 无完整力量、前一天全休 |
| 3 | P1 心率上限 | 轻松 ≤133、恢复 ≤128、长距离 ≤146、阈值目标 178/封顶 ≤182、半马全程平均 ≤174 |
| 4 | 质量课剂量 | 1 次/10 天；全量 4×4min、黄灯 3×4min、红灯跳过 |
| 5 | 力量 | 每周 2 次完整力量；质量课前 48h 不做；跑前激活不计入 |
| 6 | 跑量 | 月 ≤200km；周 44–46km；长距离 ≤45% 周量且 16–20km |
| 7 | Garmin 配速 / 目标 | 只作参考；冲突时按 P1 与比赛执行卡 |

典型冲突：

| Garmin | P1 | 结论 |
|---|---|---|
| 基础课 5:19–6:00/km | 轻松区 6:35–6:45/km、HR≤133 | 按 HR 跑，配速自然落到轻松区 |
| 长距离 62min ≈11km @5:19–6:00 | 16–20km、HR≤146、任何 1km 不快于 5:50 | `LONG_RUN_DISTANCE`；距离与配速都按 P1 |
| 冲刺 7×10s 排在闸门日 | 闸门复测 | 闸门优先，冲刺移到复测后 72h 外 |
| 跑前激活 20min | 每周 2 次完整力量 | 激活不算力量课，黄灯/红灯直接跳过 |
| 计划目标 1:29:30 | 当前半马 PB 1:43:42 | `GOAL_MISMATCH`，目标只作训练参照 |
| 半马 22°C 还按 4:56/km 起 | 暖天区间 5:05–5:10、全程平均 ≤174 | `gc.py race` 重排；11/01 就是这样慢 6 分钟 |

**P1 周期化覆盖**：`guardrails.p1_sessions` 可把某日钉为 `long_run` / `quality` /
`easy` / `strength` / `rest`，用于 Garmin 只物化两周、或 Garmin 在 P1 长跑日只排基础课、
在 P1 轻松日排了节奏课的情况。当前块：12/06 长距离、12/07 力量、12/08 轻松、12/09 阈值 #1、
12/10 力量、12/11 轻松、12/12 长距离。覆盖会在 `reasons` 里写明“P1 计划把某日定为……”，
不静默改课；日期必须与 `references/training-plan.md` 同步。

## 恢复闸门（G0）

用**最近一条** `daily_wellness`，并在日报里标出数据日期。

| 灯 | 条件（任一） | 处方 |
|---|---|---|
| 绿灯 | RHR≤46、睡眠≥6.5h、近 3 晚≥6.0h、BB≥70、HRV BALANCED、无疼痛 | 按计划，但跑步仍受心率上限约束 |
| 黄灯 | 介于绿红之间，或疼痛 1–2/10 | 默认 4km 恢复跑 / HR≤128 / 6:50–7:00/km，或休息；长距离/质量课按专门剂量 |
| 红灯 | RHR≥49、BB<60、睡眠<5.5h、近 3 晚<5.5h、HRV LOW≥2 天、疼痛>2/10 | 休息；闸门/质量课顺延 |
| 未知 | 有日期但 RHR/睡眠/BB/HRV 全空，或无健康数据 | 按黄灯处理：4km 恢复跑或休息；不测闸门、不做质量课 |

疼痛来源 `wellness.pain` / `wellness.pain_score`：1–2/10 黄灯、>2/10 红灯。
只有日期、指标全空的行是 `unknown`，不是绿灯。

晨起决策（没有当日数据时）：

- RHR≤46 且 BB≥70 → 可以跑 5km 轻松跑，HR≤133、6:35–6:45/km；Garmin 标
  `TRAINING_READINESS_BASE` 的课也只跑 5km。
- RHR 47–48 或 BB 60–69 → 只跑 4km / 快走，HR≤128、6:50–7:00/km。
- RHR≥49 或 BB<60 → 休息。

## 今日处方规则

- **轻松跑**：绿灯最多 8km，HR≤133，配速 6:35–6:45/km；黄灯/未知 4km，HR≤128，
  配速 6:50–7:00/km。Garmin 标 `TRAINING_READINESS_BASE` 的课，绿灯也只跑 5km。
- **长距离**：**16–20km**，HR≤146，配速 5:50–6:45/km（首选 6:10–6:30）；任何 1km
  不快于 5:50；末 3km 不快于前 3km；不做加速跑；≤45% 周量；从 16km 起演练比赛补给。
  16km 下限优先于 45% 比例：周量过低时保持 16km，但必须警告；18–20km 只有周量能支撑
  45% 时才上，且不与阈值 #3/#4 同周。恢复黄灯但睡眠≥6.0h、RHR≤47 → 10km 轻松
  （HR≤133），不补距离；更差 → 4km 恢复或休息。
- **质量课**：按剂量开，不是全有/全无。
  - 全量：闸门 ≤137 + 晨起绿灯 → 4×4min，工作段 HR 176–178，封顶 ≤182；
  - 减量：黄灯但睡眠≥6.0h、RHR≤47 → **3×4min @176–178，封顶 178（12min）**；
  - 跳过：红灯、睡眠<6.0h、RHR>47 → 4km 恢复跑或休息。
  - 闸门 138–140 → 只开最低剂量 3×4min，不进阶；≥141 → 不开阈值，回轻松区 2–4 周。
  - 每 **10 天**最多 1 次；质量课前 48h 不做完整力量；用胸带；90s 恢复 >150 停课。
  - 间隔按**已完成**的质量课计算；计划里被跳过的课（如 12/03 冲刺）不占额度。
    处方层发现 <10 天会直接把第二次降为轻松跑，不只在冲突表警告。
  - 进阶顺序：4×4 @178 → 3×6 @178 → 2×10 @178–179 → 4×5 @180–182；连续 2 次绿灯才进一档。
- **闸门复测**：跑步机 1% 坡度、10.0km/h、30 分钟、胸带；取第 10–30 分钟逐秒均值；
  记录室温（温度计，不用手表温度）；折 22°C 后 **≤137 绿灯、138–140 黄灯、≥141 红灯**。
  **闸门前一天完全休息**（不跑、不力量，只可步行）；测前 72h 无质量课、48h 无完整力量。
  测前睡眠<6.5h、RHR>46、疼痛≥1/10 或数据缺失 → **顺延**，不硬测；黄灯只有
  睡眠/RHR/疼痛达标才允许测。下一次闸门：**2026-12-19**。没条件做 30min 时，
  用野外校准：任意胸带跑的 10km/h 窗口 ≥10min，连续 3 点 ≤137 才算通过。
- **力量**：每周 2 次，30–40min；提踵 3×20–30/单边、单腿硬拉 3×20/单边、
  弓步抬膝 3×20/单边；质量课前 48h 不做。恢复非绿灯时完整力量顺延，只做 10min
  激活/拉伸；同日既有跑步又有完整力量时，跑步处方会明确提示，不静默叠加。
- **步频**：190（中位），不追 195。

## 比赛执行

比赛计划一律用 `gc.py race` 生成，不直接把凉天 PB 配速搬到热天。

### 半马

| 分段 | 配速（凉天） | 心率上限 | 备注 |
|---|---|---|---|
| km1–5 | 5:00–5:03 | 174 | 不冲；人群里也不追 |
| km6–15 | 4:55–5:00 | 176 | 稳住；不因感觉好而加速 |
| km16–21 | 4:50–4:55 | 178 | 有余力才加；最高 182 |

- 凉天锚定 **4:55–5:00/km**；22°C 按 **5:05–5:10/km**（+0.8s/km/°C，基准 15°C，上限 +20s/km）。
- 前半程平均 ≤176；**全程平均 ≤174**；任何时刻最高 ≤182；HR 先到上限就按 HR 跑。
- 11/01 反例：前 13km 4:56/km、平均 177（99% LTHR），最后 8.29km 掉到 5:28/km。

### 10K

| 分段 | 配速（凉天） | 心率上限 |
|---|---|---|
| km1–5 | 4:40–4:45 | 178 |
| km6–10 | 4:30–4:35 | 190（最高） |

- 凉天 **4:35–4:40/km**；25°C +6s/km；前半平均 ≤178，最高 ≤190。
- 状态好就在 km7–8 加速，不要在 km6 的 4:15 提前透支。

### 5K

| 分段 | 配速（15°C） | 心率上限 | 备注 |
|---|---|---|---|
| 0–1km | 4:17–4:22 | ≤182 | 第一公里压住 |
| 1–4km | 4:10–4:14 | ≤186 | 稳住节奏 |
| 4–5km | 4:06–4:10 | ≤192 | 最后一公里放开 |

- 整体 **4:10–4:18/km**；22°C 热调整为 **4:14–4:22/km**（第一公里 ≤4:26）；
  前半平均 ≤184，最高 ≤192；不需要赛中补给。
- 当前 5K 能力约 22:10–22:30；近期比赛必须用 `--goal` 指定实际目标。
- 分段表以 `gc.py race` 输出为准；天气变化时重新生成，不手改配速。

### 热调整

| 项目 | 每 +1°C | 22°C | 25°C | 上限 |
|---|---|---|---|---|
| 半马 | +0.8s/km | +5.6s/km | +8.0s/km | +20s/km |
| 10K | +0.6s/km | +4.2s/km | +6.0s/km | +20s/km |
| 5K | +0.5s/km | +3.5s/km | +5.0s/km | +20s/km |

- **热天心率上限不变，降的是配速。**
- 22°C 以上目标从“PB”改成“干净完赛”；28°C 以上改成“训练课”。

## 比赛目标可行性

排定比赛写进 `guardrails.json` 的 `race_calendar`，用 `gc.py goals` 判定；
不要用「感觉能到」定目标。

```json
"race_calendar": {
  "2027-02-28": {"distance": "half", "goal_sec": 5940, "label": "1:39:00",
                 "condition": "只在 2027-01-31 10K ≤43:30 时启用"}
}
```

**比赛日历默认值在代码里**（`Guardrails.race_calendar` 的 `default_factory`），
缓存只是覆盖层。缓存丢失不会让比赛目标消失；加新比赛要同时改代码默认值和
`references/training-plan.md` 第 0 节。

判定算法（`assess_race_goal`）：

1. 半马目标先**减掉 221 秒耐力缺口**（3:41；10K 45:20 推 1:40:01，实际 1:43:42），再折 10K；
   5K/10K 目标直接折 10K。得到「所需 10K」。
2. 当前能力取**最强的 10K 等效**（10K PB、半马 PB、5K PB 分别折 10K 取最快），
   避免把半马缺口算两遍。
3. `所需速率 = (当前 10K 等效 − 所需 10K) / 剩余周数`，再除以历史 **3.7 秒/周**。
4. ≤1.5x 可达；1.5–3x 需要中间检查点；**>3x 判不可达**（`RACE_TARGET_GAP` critical）。

当前结论（2026-12-13）：2027-02-28 半马 **1:39 是 3.8x，判不可达**，现实目标
1:44–1:45；2027-05-31 的 1:42 是 0.83x、2027-12-31 的 1:35 是 1.31x，都可达。

### 能力带跟随实测 PB

`gc.py race` 读数据库里的实测半马 PB 来定能力带（`pb_half_sec`），不再永远用
2026-03-15 的 4:55–5:00。这样 2027-01-31 检查点达标后，1:39 才会真的变成可行，
比赛卡的分段也会自动从 4:58/4:56/4:54 变成 4:44/4:42/4:40。

目标在能力带内时，分段**按目标均配生成**（前 5km 慢 2s、中段持平、末段快 2s），
平均正好等于目标；目标快于能力带时，退回 PB 形态并警告「不要用目标配速起跑」。
没有这条，卡片会在整场 1:39 的比赛里一直写 4:55–5:00。

## 冲突代码

| 代码 | 级别 | 含义 | 动作 |
|---|---|---|---|
| `GOAL_MISMATCH` | critical | 计划目标远高于当前 PB | 目标只作参照，按 P1 路线图 |
| `RACE_TARGET_GAP` | critical / warn / info | 排定比赛目标高于当前能力与历史进步速率 | 设中间检查点；检查点不过按可达目标跑 |
| `GATE_RACE_CLASH` | warn | 闸门与比赛相距 ≤14 天 | 闸门提前或赛后顺延，两者不能同周 |
| `BASE_PACE_TOO_FAST` | critical | 基础课落在灰区 | 按 HR≤133，不追配速 |
| `LONG_RUN_TOO_FAST` | critical | 长距离快于 5:50/km | 按 HR≤146、配速下限 |
| `LONG_RUN_DISTANCE` | warn | 长距离不在 16–20km 区间 | 按 16–20km 执行；>20km 单独评估 |
| `GATE_CONFLICT` | critical | 闸门前后 72h 有质量课 / 48h 有完整力量 | 闸门优先，强度课移位 |
| `GATE_EVE` | warn | 闸门前一天排了跑步课 | 改为完全休息，闸门优先 |
| `GATE_READINESS` | warn | 闸门临近但恢复未到绿灯 | 可顺延；不为赶日期牺牲前置条件 |
| `GATE_SLEEP_CONFOUND` | warn | 闸门 7 天内且睡眠修复不足 | 固定配速下睡眠不足会抬高读数；测日仍 <50 分就顺延一天 |
| `SLEEP_ARCHITECTURE_POOR` | warn | 时长够但睡眠结构坏（连续 3 晚 <50 分，或单晚破 2 条硬轴） | 质量课封顶 3×4min、长距离封顶 16km；先补觉 |
| `SLEEP_ARCHITECTURE_FRAGMENTED` | info | 单晚睡眠碎片化，未成模式 | 训练不受限；今晚提前 30min 入睡 |
| `RECOVERY_RED` / `RECOVERY_AMBER` | critical / warn | 恢复不足 | 休息 / 4km 恢复跑 |
| `QUALITY_DENSITY` | warn | 两次质量课间隔 <10 天 | 只留 1 次 |
| `GREY_ZONE_VOLUME` | warn | 灰区基础课太多 | 全部压到 HR≤133 |
| `WEEKLY_VOLUME` / `MONTHLY_VOLUME` | warn | 超 46km/周 或 200km/月 | 先删轻松跑 |
| `LONG_RUN_SHARE` | warn | 长距离 >45% 周量 | 压长距离或先补周量 |

> **周量口径**：`WEEKLY_VOLUME` / `MONTHLY_VOLUME` / `LONG_RUN_SHARE` 一律按
> **实际日历周（周一–周日）里程**判定，取 `max(计划周量, 实际周量)`；只对已经开始
> 的周使用实际值，未来周仍用 Garmin 计划量。历史周回放按当天截断。
> 不能用 Garmin 的 `running_km` 当分母——Garmin 只物化两周且常把周量估成
> 13–27km，会把合法的 50.6km 周误报成"16.9km = 126%"。

> **P1 覆盖日必须替换，不是相减**：`p1_sessions` / 闸门日一旦钉住某天，那天
> **会跑的课不是 Garmin 那一行**。`_p1_week_km()` 按日历逐日重算（easy 6.0 /
> quality 8.0 / long_run 16.0 / gate 5.0 / rest 0），没有 P1 覆盖的周返回 `None`
> 让调用方保留 Garmin 投影。只减不加会低估周量并翻转出另一个假警报：
> 2026-12-15 减掉 12/19 的 18.03km 长距离却不补闸门的 5km，周量从 47.3 变成
> 35.0（真实约 39），`LONG_RUN_SHARE` 立刻报"16.9km = 48%"。
>
> **被 P1 取消的课不得再给建议**：`_p1_replaces()` 判断某节 Garmin 课是否已被
> 取代。闸门日 / 休息日 / P1 easy 日一律算被取代（P1 easy 是 HR≤133 恢复跑，
> 不是 Garmin 的 5:19–6:00 灰区基础课）。`GREY_ZONE_VOLUME`、`LONG_RUN_SHARE`、
> `LONG_RUN_DISTANCE`、`LONG_RUN_TOO_FAST` 都过这一层——对一节永远不会跑的课
> 提"长距离按 5:50 执行"不是提醒，是陷阱。
> **`BASE_PACE_TOO_FAST` 刻意不过**：P1 那天仍然要跑，所以"别追 Garmin 的
> 5:19"这条提醒依然有用。这个不对称是设计，不是遗漏。
| `STRENGTH_MISSING` | warn | 完整力量 <2 次/周 | 补 2 次 P1 动作 |
| `STRENGTH_SPACING` | warn | 力量距质量课 <48h | 移到质量课后 24h 或另一天 |
| `WELLNESS_STALE` | warn | 健康数据不是今天 | 出发前看手表复核 |
| `PACE_TARGET_NOT_HR` | info | Garmin 只给配速 | 一律按心率执行 |
| `PLAN_MATERIALIZATION` | info | 计划只物化两周 | 不外推 |

## 输出约定

在聊天里回答「今天怎么跑」时，按这个顺序，不要先贴整张计划表：

1. **一句结论**：跑 / 不跑 / 闸门 / 力量，距离 + 心率上限。
2. **Garmin 今天原计划**：课名、时长、目标配速。
3. **为什么改**：引用冲突代码与恢复数据。
4. **执行细节**：配速区间、步频、路线/跑步机、胸带、注意事项。
5. **数据缺口**：`WELLNESS_STALE`、计划未物化、缓存过期。

比赛前用 `gc.py race` 输出执行卡：配速区间、第一公里上限、分段 HR、补给、中止规则。
完整的日报模板见 `references/output-template.md`，12 个月路线图见 `references/training-plan.md`。

## 不能做的事

- 不要把 Garmin 的 5:19–6:00/km 当轻松跑；那是灰区。
- 不要外推 `taskList` 之外的两周课表。
- 不要用腕式光学判定闸门或轻松区。
- 不要用 lap 聚合值、心率爬升段或功率相关性做标定。
- 不要用 Garmin 自动 `threshold_heart_rate` 当实测阈值；处方用 178 目标、182 封顶。
- 不要从 10km 成绩直接外推半马配速；半马按 4:55–5:00（凉天）/ 5:05–5:10（22°C）起算。
- 不要把半马前 15km 跑到 180+；PB 那场全程平均 172，11/01 的 49% ≥LTHR 就是反例。
- 不要在 22°C 按 4:56/km 起跑；那是 12°C 的 PB 配速，不是热天配速。
- 不要把“20min 连续”当黄灯减量；v2 减量是 3×4min @176–178、封顶 178。
- 不要修改 Garmin 计划；本 skill 只读。
- 不要把跑前激活算进每周 2 次力量。

## 故障排查

| 症状 | 处理 |
|---|---|
| `CDP endpoint ... not reachable` | 启动 Chrome 调试端口 9994；`gc.py doctor` 复验 |
| `Garmin tab is on the login page` | 在 Chrome 里完成登录，再 `fetch` |
| `没有找到训练计划` | 确认账号里有 active 计划；必要时 `fetch --plan-id` |
| `taskList 为空` | 计划可能已结束；`plan` 看日期，或换 `--plan-id` |
| 课表详情 404 | 该 workout 已被自适应计划替换；`fetch --refresh` |
| `WELLNESS_STALE` | 手表尚未同步；以当晨 RHR/BB 复核后再跑 |
| 计划缓存过期 | `gc.py fetch`，再 `brief` |
| 数据库未找到 | 设 `PBRUN_DB` 或 `--db`；无库时只能出计划，不能出恢复处方 |

## 参考文件

- `references/api.md`：端点、字段、抓取方法、坑位。
- `references/workout-semantics.md`：步骤 / 重复组 / 配速 / 力量枚举的语义。
- `references/coaching-guardrails.md`：P1 完整规则、G0–G7 闸门、四场比赛证据、目标路线图。
- `references/training-plan.md`：12 个月路线图、Base 1 八周计划、当前周处方。
- `references/diagnosis-2026-12-17.md`：**深度诊断（255 次跑步 / 2313km 全量逐秒复盘）**。
  含 5K PR 失真证明、短/长距离能力断层、强度分布双峰断崖、四堂阈值课逐秒核查、
  有氧引擎真实趋势、执行偏差账本、四瓶颈与修正处方。**做「为什么练不动」类分析先读它。**
- `references/output-template.md`：聊天回答、日报模板、比赛执行卡。
- `references/operations.md`：安装、CDP、缓存、快照、测试、运维。
- 工程复盘（踩坑与防线）：`docs/garmin-coach-skill.md`。

## 版本

- 归一化 schema：`schema_version=1`（只增不改）。
- 规则版本：**v2.4（2026-12-14 睡眠结构）**。LTHR 178–179；半马凉天 4:55–5:00、
  22°C 5:05–5:10；G1 137/140/141；质量课 4×4/3×4/12min，1 次/10 天；
  长距离 16–20km、≤45% 周量。
- v2.1 审计：空指标不再判绿灯；G1 前置（睡眠/RHR/疼痛/数据完整性）不满足时顺延；
  质量间隔按已完成课计算；恢复非绿灯时完整力量改 10min 激活；同日力量写进跑步处方；
  比赛目标与 Riegel 输入必须为正。
- v2.2 比赛目标算术：`race_calendar` + `assess_race_goal`；半马目标先减 221 秒耐力缺口；
  所需速率 ÷ 历史 3.7 秒/周，>3x 判不可达（`RACE_TARGET_GAP`）；闸门与比赛 ≤14 天报警
  （`GATE_RACE_CLASH`）。
- v2.3 标签漂移与处方缺口：Garmin 把 `THRESHOLD` 改名 `LACTATE_THRESHOLD`，旧代码判成
  非质量课，闸门 72h 与 10 天间隔同时失效；闸门 72h 缓冲现在进处方层（不只是报警）；
  质量间隔同时看计划与实际活动（`db.last_quality_run`，Z4+Z5 ≥10% 或 ≥8min）。
- v2.4 睡眠结构（第二恢复轴）：`sleep_score` / `sleep_awake_seconds` / `sleep_rem_seconds`
  一直在库里，但 `recovery_status()` 只看 `sleeping_seconds`，所以「6.75h 里醒 90min、
  REM 7.2%、连续 5 晚睡眠分<50」被判成绿灯。现在 `db.sleep_architecture()` 逐晚算效率 /
  REM% / 深睡% / 觉醒分钟，`summarize_wellness()` 汇总睡眠分连击、14 天睡眠债；
  `rules.sleep_quality()` 给第二轴（良好/碎片化/修复不足/未知）。**它不改灯，只封顶剂量**：
  修复不足 → 质量课封顶 3×4min（HR≤178）、长距离封顶 16km；闸门 7 天内且修复不足 →
  `GATE_SLEEP_CONFOUND`（固定配速下睡眠不足直接抬高读数）。缺失字段一律 `None`，
  绝不把「没有 REM 数据」算成 0% REM。
- v2.5 冲突层的 P1 覆盖：`_p1_week_km()` 按日历逐日把 P1 覆盖日**替换**成名义剂量
  （不是从 Garmin 投影里相减——减掉 12/19 的 18km 长距离却不补闸门 5km，会把周量
  算成 35km 并翻转出 `LONG_RUN_SHARE` 假警报）；`_p1_replaces()` 让
  `GREY_ZONE_VOLUME` / `LONG_RUN_SHARE` / `LONG_RUN_DISTANCE` / `LONG_RUN_TOO_FAST`
  跳过被取消的课。**`BASE_PACE_TOO_FAST` 刻意保留**：那天仍然要跑，「别追 Garmin 的
  5:19」依然有用；被取消的课不该给建议，被改写的课该给。
  `render_week_vs_actual()` 区分计划跑步与实际跑步，12/14 那种「计划跑 6.5km、
  实际只做 45min 力量」不再显示「完成」。
- 最近验证：2026-12-14，计划 1131268，Garmin CN，CDP 9994；12/14–12/20 已物化。
- 测试：`python3 -m pytest .opencode/skills/garmin-coach/tests -q`（149 passed）；
  与 `tests/python` 合跑 179 passed。
