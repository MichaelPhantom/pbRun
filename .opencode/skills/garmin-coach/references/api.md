# Garmin Coach API 参考（connect.garmin.cn）

本文件记录 skill 依赖的只读端点、真实响应结构与抓取方法。所有端点在
`https://connect.garmin.cn` 下，使用浏览器里已登录的会话（cookie）调用，
skill 不读取、不落盘任何 cookie。

## 1. 认证与传输

请求在已登录的 `connect.garmin.cn` 标签页内用 `fetch(..., {credentials:'include'})`
发出，因此自动带上会话 cookie。额外需要两个头：

| 头 | 值 | 说明 |
|---|---|---|
| `NK` | `NT` | Garmin Web 的固定标记 |
| `Connect-Csrf-Token` | `document.querySelector('meta[name=csrf-token]').content` | 页面 meta 标签 |

CDP 客户端见 `scripts/garmin_coach/cdp.py`：

1. `GET http://127.0.0.1:9994/json` 列出标签页；
2. 选 host 精确匹配 `connect.garmin.cn`（或 `.com`）的 page；
3. 连 `webSocketDebuggerUrl`；
4. `Runtime.evaluate` 执行异步 fetch，响应体 base64 回传。

Chrome 111+ 新建标签页要用 `PUT /json/new?{url}`，GET 会 405。

## 2. 端点总表

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/gc-api/trainingplan-service/trainingplan/plans?limit=50` | 计划列表（active + completed） |
| GET | `/gc-api/trainingplan-service/trainingplan/fbt-adaptive/{planId}` | 计划元数据 + 当前两周 `taskList` |
| GET | `/gc-api/calendar-service/events?trainingPlanId={planId}&startDate=1995-01-01` | 比赛事件 + 目标时间 |
| GET | `/gc-api/workout-service/fbt-adaptive/{workoutUuid}` | 单节课的逐步骤课表 |
| GET | `/gc-api/userprofile-service/userprofile/adaptive-coaching-workouts` | 自适应课状态列表 |
| GET | `/gc-api/userprofile-service/userprofile/adaptive-coaching-plan-user-setting` | 可训练日、长跑日等偏好 |
| POST | `/gc-api/graphql-gateway/graphql` | 训练状态 / HRV / VO2max 指标（**不含课表步骤**） |

### 2.1 计划列表

```http
GET /gc-api/trainingplan-service/trainingplan/plans?limit=50
```

```json
{
  "trainingPlanList": [
    {
      "trainingPlanId": 1131268,
      "trainingPlanCategory": "FBT_ADAPTIVE",
      "trainingType": {"typeId": 2, "typeKey": "Running"},
      "trainingSubType": {"subTypeId": 26, "subTypeKey": "GarminRunningCoachEventBased"},
      "trainingLevel": {"levelId": 3, "levelKey": "Intermediate"},
      "trainingVersion": {"versionId": 3, "versionName": "Pace"},
      "trainingStatus": {"statusId": 1, "statusKey": "Scheduled"},
      "name": "半马129 计划",
      "durationInWeeks": 13,
      "avgWeeklyWorkouts": 5,
      "startDate": "2026-11-02T00:00:00.0",
      "endDate": "2027-01-31T00:00:00.0"
    }
  ],
  "searchFilter": {}
}
```

选 active plan 的规则（`api.py:active_plan`）：

- `trainingStatus.statusKey == "Scheduled"`；
- `endDate >= today`；
- 多个候选时取 `startDate` 最新的一个；
- 找不到时退回最近结束的计划，让报错信息更有用。

### 2.2 计划详情（关键）

```http
GET /gc-api/trainingplan-service/trainingplan/fbt-adaptive/1131268
```

顶层字段：

| 字段 | 说明 |
|---|---|
| `trainingPlanId` | 计划 ID |
| `name` / `description` | 计划名 |
| `durationInWeeks` | 13（UI 可能显示 14，以 payload 为准） |
| `startDate` / `endDate` | 计划周期 |
| `taskList` | **只含当前周 + 下一周**的排课 |
| `adaptivePlanPhases` | 阶段：BASE / BUILD / PEAK / TAPER / TARGET_EVENT_DAY |
| `planPhases` | 同上，兼容字段 |
| `supplementalSports` | 补充运动 |

`taskList` 的每一项：

```json
{
  "trainingPlanId": 1131268,
  "weekId": 4,
  "dayOfWeekId": 1,
  "workoutOrder": 1,
  "calendarDate": "2026-11-30",
  "grouped": false,
  "longWkt": false,
  "keyWorkout": false,
  "priority": 1,
  "taskWorkout": {
    "workoutUuid": "623c2586-...",
    "workoutName": null,
    "workoutDescription": null,
    "workoutPhrase": "EASY_WEEK_LOAD_REST",
    "trainingEffectLabel": "INVALID",
    "restDay": true,
    "priorityType": "REQUIRED",
    "adaptiveCoachingWorkoutStatus": "NOT_COMPLETE",
    "scheduledDate": "2026-11-30T07:00:15.0"
  }
}
```

要点：

- `weekId` 从 0 开始计数（`weekId=4` 是第 5 周）；`week_index = weekId + 1`。
- `dayOfWeekId`：1=周一 … 7=周日（2026-11-30 是周一，值为 1）。
- `workoutOrder`：同一天多节课的顺序（跑前激活在前，跑步在后）。
- 休息日：`taskWorkout.restDay == true`，`workoutName` 为 null。
- 非休息日：`taskWorkout.workoutUuid` 用于拉课表详情。
- `workoutPhrase` 是 Garmin 的课程意图枚举（见 `workout-semantics.md`）。

**不要**用 `/gc-api/trainingplan-service/trainingplan/{planId}`（非 fbt-adaptive）取课表：
它只返回元数据，`taskList` 为 null。

### 2.3 比赛事件与目标

```http
GET /gc-api/calendar-service/events?trainingPlanId=1131268&startDate=1995-01-01
```

```json
[
  {
    "id": 782929,
    "eventName": "半马129",
    "date": "2027-01-31",
    "eventType": "running",
    "completionTarget": {"value": 21.1, "unit": "kilometer", "unitType": "distance"},
    "eventCustomization": {
      "customGoal": {"value": 5370.0, "unit": "second", "unitType": "time"},
      "isPrimaryEvent": true,
      "isTrainingEvent": true,
      "trainingPlanId": 1131268,
      "trainingPlanType": "FBT_ADAPTIVE"
    }
  }
]
```

- `customGoal.value` 是用户填的目标时间，单位秒；5370 = 1:29:30。
- `completionTarget.value` 是距离，单位 km。
- 目标配速 = 时间 / 距离；5370 / 21.1 = 254.5 秒/km = 4:15/km。
- 用 `startDate=1995-01-01` 可以绕开某些日期区间参数的 400。

### 2.4 课表详情

```http
GET /gc-api/workout-service/fbt-adaptive/{workoutUuid}
```

```json
{
  "workoutName": "基础训练",
  "description": "5:40/km",
  "sportType": {"sportTypeId": 1, "sportTypeKey": "running"},
  "estimatedDurationInSecs": 2940,
  "workoutSegments": [
    {
      "segmentOrder": 1,
      "workoutSteps": [
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 1,
          "stepType": {"stepTypeKey": "interval"},
          "endCondition": {"conditionTypeKey": "time"},
          "endConditionValue": 2940.0,
          "targetType": {"workoutTargetTypeKey": "pace.zone"},
          "targetValueOne": 3.138,
          "targetValueTwo": 2.777
        }
      ]
    }
  ]
}
```

- `targetValueOne` / `targetValueTwo` 单位 **m/s**；`targetValueOne` 是快端。
  3.138 m/s = 5:19/km；2.777 m/s = 6:00/km。
- 重复组是 `"type": "RepeatGroupDTO"`，含 `numberOfIterations` 和嵌套
  `workoutSteps`。嵌套步骤的时间要乘以迭代次数才是总时长。
- 力量课没有 pace target，用 `category` + `exerciseName` + `equipmentType`。
- `estimatedDurationInSecs` 是 Garmin 的估算；与步骤时间之和不总相等
  （例如力量课的 20min 包含转换/休息）。归一化层同时保留两者。

### 2.5 GraphQL

`POST /gc-api/graphql-gateway/graphql`，body：

```json
{"query": "query{trainingStatusDailyScalar(calendarDate:\"2026-12-01\")}"}
```

可用 scalar（页面实测）：

- `workoutScheduleSummariesScalar(startDate, endDate)`：只有日程摘要，没有步骤；
- `trainingStatusDailyScalar` / `trainingStatusWeeklyScalar`；
- `trainingLoadBalanceScalar`；
- `heartRateVariabilityScalar`；
- `vo2MaxScalar`；
- `heatAltitudeAcclimationScalar`。

课表步骤不在 GraphQL 里，必须走 2.4 的 REST 端点。

## 3. 抓取方法（端点是怎么找到的）

2026-12-01 在真实页面上用 CDP 的 `Network.requestWillBeSent` 抓包：

1. 打开 `https://connect.garmin.cn/app/training-plan`；
2. 点「查看详情」进入 `/app/training/adaptive/details/1131268`；
3. 记录所有 `/gc-api/` 请求；
4. 点某节课的卡片（`aria-label="view_workout_details"`），记录
   `/gc-api/workout-service/fbt-adaptive/{uuid}`；
5. 用 `CDPClient.fetch_json` 直接复放这些 GET，确认 200。

`performance.getEntriesByType('resource')` 也能看到 URL，但看不到 POST body；
需要 body 时用 CDP 的 Network 域。

## 4. 坑位

| 现象 | 原因 | 处理 |
|---|---|---|
| `taskList: null` | 用了非 `fbt-adaptive` 端点 | 换 `/trainingplan/fbt-adaptive/{id}` |
| 日历 400 | 日期区间 / 参数组合被拒 | 用 `trainingPlanId` + `startDate=1995-01-01` |
| 课表 404 | 自适应计划已替换该 workout | `fetch --refresh`，旧 UUID 会失效 |
| 计划只有两周 | Garmin 的物化策略 | 不外推；等下周再 fetch |
| `plans` 返回多个 | 有历史/已完成计划 | 按 `Scheduled` + `endDate>=today` 选 |
| 配速看起来反了 | `targetValueOne` 是快端、单位 m/s | 先转秒/km 再比较 |
| 中文乱码 | 响应按 UTF-8 解码 | cdp.py 已用 `decode('utf-8','replace')` |
| CSRF 403 | meta token 为空 / 页面未加载完 | 等页面加载，或重新打开 connect 首页 |

## 5. 只读与隐私

- 只发 GET；不调用任何写接口。
- 不读取 cookie；请求在浏览器内执行。
- 缓存只存计划、课表、比赛目标，不存个人身份信息。
- `raw/` 保留原始响应便于复盘；如含敏感字段可整体删除，不影响 `plan.json`。
