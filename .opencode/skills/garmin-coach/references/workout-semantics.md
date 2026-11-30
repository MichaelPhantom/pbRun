# 课表语义与归一化

Garmin 的 workout payload 是给网页渲染用的，语义藏在嵌套结构和枚举里。
`scripts/garmin_coach/model.py` 把它归一化成 `schema_version=1`，本文件解释
每个字段的真实含义与常见误读。

## 1. 从 workout 到 normalized workout

```json
{
  "uuid": "f7288a8a-...",
  "name": "基础训练",
  "sport": "running",
  "sport_label": "跑步",
  "description": "5:40/km",
  "detail_available": true,
  "duration_sec": 2940,
  "duration_label": "49:00",
  "step_duration_sec": 2940,
  "effect": "AEROBIC_BASE",
  "effect_label": "有氧基础",
  "phrase": "TRAINING_READINESS_BASE",
  "phrase_label": "按恢复状态调整的基础课",
  "target": {"type": "pace", "fast_sec_per_km": 318.7, "slow_sec_per_km": 360.1, "label": "5:19–6:00/km"},
  "target_label": "5:19–6:00/km",
  "projected_distance_km": 8.66,
  "steps": [...],
  "summary": "主课 49:00 @ 5:19–6:00/km",
  "is_quality": false,
  "is_long": false,
  "is_strength": false
}
```

| 字段 | 口径 |
|---|---|
| `duration_sec` | Garmin `estimatedDurationInSecs`；缺失时用步骤时间和 |
| `step_duration_sec` | 步骤递归求和（重复组已乘迭代） |
| `target` | 主课的目标；重复组取第一个有目标的子步骤 |
| `projected_distance_km` | 有 distance 用 distance；否则 duration × 目标配速 |
| `detail_available` | 是否抓到了 `workoutSegments`；false 时只有标题/描述 |
| `is_quality` | `effect in {TEMPO,THRESHOLD,VO2MAX,SPEED,ANAEROBIC}` 或 phrase 是质量课 |
| `is_long` | `phrase == LONG_WORKOUT` |
| `is_strength` | `sport == strength_training` |

## 2. 步骤类型

| `stepTypeKey` | 中文 | 语义 |
|---|---|---|
| `warmup` | 热身 | 主课前的慢跑/激活 |
| `interval` | 主课 | 真正要跑的部分 |
| `recovery` | 恢复 | 组间慢跑/走 |
| `rest` | 休息 | 完全休息/站立；**不计距离** |
| `cooldown` | 冷身 | 主课后的慢跑 |
| `repeat` | 重复 | 只出现在 `RepeatGroupDTO`，不是可执行步骤 |

`endCondition.conditionTypeKey`：

- `time`：`endConditionValue` 秒；
- `distance`：`endConditionValue` 米；
- `lap.button`：手动按圈（力量课常见）。

## 3. 重复组

```json
{
  "type": "RepeatGroupDTO",
  "numberOfIterations": 7,
  "workoutSteps": [
    {"stepType": {"stepTypeKey": "interval"}, "endConditionValue": 10},
    {"stepType": {"stepTypeKey": "rest"}, "endConditionValue": 180}
  ]
}
```

- 组总时长 = `iterations × Σ(子步骤时长)` = 7 × 190s = 1330s。
- 组总距离 = `iterations × Σ(子步骤距离)`；`rest` 的距离恒为 0。
- 组的 `target` 取第一个有目标的子步骤；冲刺组就是 10s 的配速目标。
- 不要用顶层 `estimatedDurationInSecs` 反推单步；它可能包含转换时间。

## 4. 目标类型

| `workoutTargetTypeKey` | 归一化 | 说明 |
|---|---|---|
| `pace.zone` | `type=pace` | 配速区间，单位 m/s |
| `speed.zone` | `type=speed` | 速度区间，单位 m/s |
| `heart.rate.zone` | `type=hr_zone` / `hr` | 心率区间或 bpm 区间 |
| `cadence.zone` | `type=cadence` | 步频 |
| `power.zone` | `type=power` | 功率 |
| `no.target` | `null` | 无目标（休息、力量） |

### 配速换算

```
秒/km = 1000 / (m/s)
快端 = max(targetValueOne, targetValueTwo)
慢端 = min(targetValueOne, targetValueTwo)
```

例：`3.138 ~ 2.777 m/s` → `1000/3.138 = 318.7s = 5:19/km`，
`1000/2.777 = 360.1s = 6:00/km` → `5:19–6:00/km`。

**常见误读**：把 `targetValueOne` 当慢端。它是快端（数值更大 = 速度更快）。
`targetValueUnit` 为 null 不代表没有单位，单位由 target type 决定。

## 5. 距离估算

```
单步距离:
  distance_m 存在        -> distance_m
  duration + 目标配速    -> duration / 平均配速 × 1000
  rest / recovery 且无目标 -> 0
  duration + fallback    -> duration / fallback × 1000

重复组:
  iterations × Σ(子步骤距离)
```

`fallback` 是 workout `description` 里的配速（如 `5:40/km`）。它只用于
**没有步骤详情**的跑步课；休息/恢复步骤永远不继承 fallback，否则一场
`7×10s + 3min rest` 的冲刺课会被算成 12km。

周跑量 = 该周所有 running workout 的 `projected_distance_km` 之和。
力量课为 0。

## 6. 力量课

力量步骤没有 pace target，字段是：

```json
{
  "stepType": {"stepTypeKey": "interval"},
  "endConditionValue": 45.0,
  "category": "MOVE",
  "exerciseName": "LUNGES_WITH_KNEE_LIFT",
  "equipmentType": null
}
```

`category` 是动作大类（MOVE / CORE / HIP_RAISE / PUSH_UP / SQUAT / PLANK /
CRUNCH / WARM_UP），`exerciseName` 是具体动作。skill 的映射表在
`model.py:EXERCISE_LABELS`，未知动作原样显示，不猜。

两类力量课必须区分：

| phrase | 例子 | 时长 | 是否算每周 2 次力量 |
|---|---|---|---|
| `STRENGTH_PRE_RUN_ACTIVATION_*` | 跑前激活1 | 20min | **不算**，只是激活 |
| `STRENGTH_TOTAL_BODY_CIRCUIT_*` | 全身循环3 | 25min | 算，但要用 P1 动作替换 |

Garmin 的全身循环是自重循环（臀桥、俯卧撑、深蹲、登山跑、剪刀腿等），
和 P1 的跑者专项（提踵、单腿硬拉、弓步抬膝）不是一回事。skill 在
`rules.py:build_prescription` 里用 P1 动作覆盖。

## 7. 课程意图枚举

`workoutPhrase` 是 Garmin 对这节课的意图标签：

| phrase | 含义 | skill 处理 |
|---|---|---|
| `BASE` | 基础有氧 | 按 P1 轻松区 |
| `TRAINING_READINESS_BASE` | 按恢复状态调整的基础课 | 按 P1 轻松区；恢复黄灯缩到 4km |
| `LONG_WORKOUT` | 长距离 | 按 P1 长距离规则 |
| `ANAEROBIC_SPEED` | 无氧速度/冲刺 | 质量课；闸门前 48h 移位 |
| `TEMPO` / `THRESHOLD` / `VO2MAX` | 节奏/阈值/最大摄氧 | 质量课，每周最多 1 次 |
| `EASY_WEEK_LOAD_REST` | 减量周休息 | 休息 |
| `FORCED_REST` | 强制休息 | 休息 |
| `STRENGTH_PRE_RUN_ACTIVATION_*` | 跑前激活 | 不算力量课 |
| `STRENGTH_TOTAL_BODY_CIRCUIT_*` | 全身循环 | 力量课，替换为 P1 动作 |

`trainingEffectLabel` 是训练效果：`AEROBIC_BASE`、`TEMPO`、`THRESHOLD`、
`VO2MAX`、`SPEED`、`ANAEROBIC`、`INVALID`。`INVALID` 常见于休息和力量。

## 8. 阶段

`adaptivePlanPhases`：

| phase | 中文 | 典型周 |
|---|---|---|
| `BASE` | 基础期 | 11/02–11/29 |
| `BUILD` | 进展期 | 11/30–12/27 |
| `PEAK` | 巅峰期 | 12/28–01/19 |
| `TAPER` | 减量期 | 01/20–01/30 |
| `TARGET_EVENT_DAY` | 比赛日 | 01/31 |

阶段只用于解释计划意图，不改变 P1 约束。P1 的闸门与月跑量优先。

## 9. 真实例子

### 12/01 基础训练

```text
主课 49:00 @ 5:19–6:00/km
estimatedDurationInSecs = 2940
projected_distance_km = 8.66
effect = AEROBIC_BASE
phrase = TRAINING_READINESS_BASE
```

Garmin 的 5:19–6:00/km 对这位运动员是灰区；P1 按 HR≤133 跑，
配速自然落到 6:35–6:45/km。

### 12/03 冲刺训练

```text
热身 15:00 @ 5:19–6:00/km
7 × (主课 10s @ 2:44–3:10/km + 休息 3:00)
冷身 10:00 @ 5:19–6:00/km
estimatedDurationInSecs = 2640
projected_distance_km = 4.82
```

注意：3min 休息不计距离；总距离只有 4.82km。这节课与 12/03 闸门复测
冲突，闸门优先，冲刺移到复测后 48h 外。

### 12/06 全身循环

```text
3 × (臀桥 40s + 休息 20s + 俯卧撑 40s + 休息 20s + 深蹲 40s + 休息 20s
     + 登山跑 40s + 休息 20s + 对侧手足平衡 40s + 休息 20s
     + 深蹲跳 40s + 休息 20s + 自行车卷腹 40s)
estimatedDurationInSecs = 1500
```

这是 Garmin 的自重循环，不是 P1 的跑者专项力量。skill 会提示用
提踵 / 单腿硬拉 / 弓步抬膝替换。

## 10. 常见误读清单

- ❌ 把 `targetValueOne` 当慢端（它是快端）。
- ❌ 把 m/s 当 min/km（3.138 不是 3:08/km）。
- ❌ 把 `description` 的 `5:40/km` 当成完整课表（它只是摘要）。
- ❌ 把 `7x0:10@2:55/km` 的 2:55 当成整节课平均配速（它只是冲刺段）。
- ❌ 把 3min 休息算成跑步距离。
- ❌ 用 `estimatedDurationInSecs` 反推距离而不看步骤。
- ❌ 把跑前激活算进每周 2 次力量。
- ❌ 把 `INVALID` 当成没有训练效果（休息/力量课的正常值）。
