---
name: Garmin Coach 计划与 P1 处方
description: 读取 Garmin Coach 自适应跑步计划（connect.garmin.cn），合并 pbRun 本地健康/活动数据，按 P1 有氧重建与 ≤200km/月约束输出当日处方、冲突清单和计划快照。用于「今天怎么跑」「Garmin 计划是什么」「计划 vs 实际」「闸门复测怎么排」。
---

# Garmin Coach 计划读取与 P1 处方合并

Garmin 的自适应计划是**输入**，不是权威。所有跑步课按**心率**执行，配速只作参考；
计划目标、配速区间、休息日都可以被 P1 约束覆盖，但覆盖必须留下明确的冲突记录。

## 何时使用

- 每天早晨问「今天怎么跑」，需要距离 / 配速 / 心率上限 / 路线。
- 查 Garmin 今天、本周、下一周排了什么课。
- 对账「计划 vs 实际」，判断缺课、加课、配速是否跑偏。
- 判断 Garmin 课与 P1 闸门、质量课、力量课、月跑量是否冲突。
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
python3 .opencode/skills/garmin-coach/scripts/gc.py brief --date 2026-12-01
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
| `race` | 比赛配速/心率执行计划（半马/10km/5km） | `--distance half\|10k\|5k`、`--temp`、`--goal`、`--json` |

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
| 1 | 恢复红灯（RHR≥48 / BB<65 / 睡眠<5h / HRV 连续 LOW） | 休息，闸门与质量课顺延 |
| 2 | 闸门复测日 | 闸门优先于任何 Garmin 课；前后 48h 无强度、无完整力量 |
| 3 | P1 心率上限 | 轻松 ≤133、恢复 ≤128、长距离 ≤146、阈值 175–182、半马比赛 ≤178 |
| 4 | 质量课剂量 | 每 7–10 天 1 次；全量 4×4min、减量 20min 连续、红灯跳过 |
| 5 | 力量 | 每周 2 次完整力量；质量课前 48h 不做；跑前激活不计入 |
| 6 | 跑量 | 月 ≤200km；周目标 44–46km；长距离 ≤35% 周量 |

典型冲突：

| Garmin | P1 | 结论 |
|---|---|---|
| 基础课 5:19–6:00/km | 轻松区 6:35–6:45/km、HR≤133 | 按 HR 跑，配速自然落到轻松区 |
| 长距离 62min ≈11km @5:19–6:00 | 12–16.1km、HR≤146、任何 1km 不快于 5:50 | 距离按近 28 天最长 +5%，且 ≤35% 周量 |
| 冲刺 7×10s 排在闸门日 | 闸门复测 | 闸门优先，冲刺移到复测后 48h 外 |
| 跑前激活 20min | 每周 2 次完整力量 | 激活不算力量课，黄灯/红灯直接跳过 |
| 计划目标 1:29:30 | 当前半马 PB 1:43:42 | `GOAL_MISMATCH`，目标只作训练参照 |
| 半马 22°C 还按 4:56/km 起 | 暖天区间 5:05–5:10、HR≤178 | `gc.py race` 重排；11/01 就是这样慢 6 分钟 |

## 恢复闸门

用**最近一条** `daily_wellness`，并在日报里标出数据日期。

| 灯 | 条件（任一） | 处方 |
|---|---|---|
| 绿灯 | RHR≤45、睡眠≥7h、BB≥75、HRV BALANCED | 按计划，但跑步仍受心率上限约束 |
| 黄灯 | RHR 46–47、睡眠 6–7h、近 3 晚 5–6.5h、BB 65–74、HRV UNBALANCED | 只做恢复跑 4km / HR≤128 / 6:50–7:00/km，或休息 |
| 红灯 | RHR≥48、BB<65、睡眠<5h、近 3 晚<5h、HRV 连续 3 天 LOW | 休息；闸门/质量课顺延 |

晨起决策（没有当日数据时）：

- RHR≤45 且 BB≥75 → 可以跑 5km 轻松跑，HR≤133、6:35–6:45/km；Garmin 标
  `TRAINING_READINESS_BASE` 的课也只跑 5km。
- RHR 46–47 或 BB 65–74 → 只跑 4km / 快走，HR≤128、6:50–7:00/km。
- RHR≥48 或 BB<65 → 休息。

## 今日处方规则

- **轻松跑**：绿灯最多 8km，HR≤133，配速 6:35–6:45/km；黄灯/未知 4km，HR≤128，
  配速 6:50–7:00/km。Garmin 标 `TRAINING_READINESS_BASE` 的课，绿灯也只跑 5km。
- **长距离**：近 28 天最长跑 ×1.05，夹在 12–16.1km；且 ≤35% 周量（周量 <40km 时压到
  13–14km）；HR≤146；任何 1km 不快于 5:50；末 3km 不快于前 3km；不做加速跑。
- **质量课**：按剂量开，不是全有/全无。
  - 全量：闸门≤134 + 晨起绿灯 → 4×4min，工作段 HR 175–182（封顶 ≤182）；
  - 减量：黄灯但睡眠≥6h、RHR≤47 → 20min 连续，HR≤178；
  - 跳过：红灯、睡眠<6h、RHR>47 → 4km 恢复跑或休息。
  - 闸门 135–137 → 只开最低剂量 4×4；138–140 → 20min 连续；≥141 → 不开。
  - 每 7–10 天最多 1 次；质量课前 48h 不做完整力量；用胸带。
- **闸门复测**：跑步机 1% 坡度、10.0km/h、30 分钟、胸带；取第 10–30 分钟逐秒均值；
  记录室温（温度计，不用手表温度）；目标 ≤134（折 22°C）。
  **闸门前一天完全休息**（不跑、不力量，只可步行），避免残余疲劳污染测量。
  没条件做 30min 时，用野外校准：任意胸带跑的 10km/h 窗口 ≥10min，连续 3 点 ≤134 才算通过。
- **力量**：每周 2 次，30–40min；提踵 3×20–30/单边、单腿硬拉 3×20/单边、
  弓步抬膝 3×20/单边；质量课前 48h 不做。
- **步频**：190（中位），不追 195。

## 冲突代码

| 代码 | 级别 | 含义 | 动作 |
|---|---|---|---|
| `GOAL_MISMATCH` | critical | 计划目标远高于当前 PB | 目标只作参照，按 P1 路线图 |
| `BASE_PACE_TOO_FAST` | critical | 基础课落在灰区 | 按 HR≤133，不追配速 |
| `LONG_RUN_TOO_FAST` | critical | 长距离快于 5:50/km | 按 HR≤146、配速下限 |
| `GATE_CONFLICT` | critical | 闸门前后 48h 有强度/力量 | 闸门优先，强度课移位 |
| `GATE_EVE` | warn | 闸门前一天排了跑步课 | 改为完全休息，闸门优先 |
| `RECOVERY_RED` / `RECOVERY_AMBER` | critical / warn | 恢复不足 | 休息 / 4km 恢复跑 |
| `QUALITY_DENSITY` | warn | 一周 >1 次质量课 | 只留 1 次 |
| `GREY_ZONE_VOLUME` | warn | 灰区基础课太多 | 全部压到 HR≤133 |
| `WEEKLY_VOLUME` / `MONTHLY_VOLUME` | warn | 超 46km/周 或 200km/月 | 先删基础课 |
| `LONG_RUN_SHARE` | warn | 长距离 >35% 周量 | 压长距离或先补周量 |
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

完整的日报模板见 `references/output-template.md`。

## 不能做的事

- 不要把 Garmin 的 5:19–6:00/km 当轻松跑；那是灰区。
- 不要外推 `taskList` 之外的两周课表。
- 不要用腕式光学判定闸门或轻松区。
- 不要用 lap 聚合值、心率爬升段或功率相关性做标定。
- 不要用 Garmin 自动 `threshold_heart_rate` 当实测阈值。
- 不要从 10km 成绩外推半马配速；半马一律按 5:05–5:10 起算（≥22°C）。
- 不要把半马前 15km 跑到 180+；PB 那场全程 ≤178，11/01 的 39% ≥180 就是反例。
- 不要在 22°C 按 4:56/km 起跑；那是 12°C 的 PB 配速，不是热天配速。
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
- `references/coaching-guardrails.md`：P1 完整规则、闸门协议、目标路线图。
- `references/output-template.md`：聊天回答与日报模板。
- `references/operations.md`：安装、CDP、缓存、快照、测试、运维。
- 工程复盘（踩坑与防线）：`docs/garmin-coach-skill.md`。

## 版本

- 归一化 schema：`schema_version=1`（只增不改）。
- 最近验证：2026-12-05，计划 1131268，Garmin CN，CDP 9994；三场比赛逐秒复盘。
- 测试：`python3 -m pytest .opencode/skills/garmin-coach/tests -q`。
