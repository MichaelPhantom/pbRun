# pbRun MCP Server

为 AI 客户端 (opencode / Claude Desktop 等) 提供结构化跑步数据访问能力。

- **传输**: stdio (本地 AI 客户端直连, 无端口/认证)
- **DB**: 只读访问 `app/data/activities.db` (SQLite WAL, 与 Next.js + cron 写入无冲突)
- **依赖复用**: 直接 import `app/lib/{db,types,vdot-pace}.ts` (无 Next.js 依赖)
- **目录**: `index.ts` 入口 / `tools.ts` 21 个 tool / `analysis.ts` 纯逻辑 (可单测)

## 构建与运行

```bash
npm run build:mcp                 # tsc -p mcp-server → mcp-server/dist/
node mcp-server/dist/mcp-server/index.js
```

环境变量:

| 变量 | 默认值 | 用途 |
|------|--------|------|
| `DB_PATH` | `<cwd>/app/data/activities.db` | SQLite 文件路径 |
| `MAX_HR` | `190` (与 db.ts 一致; 生产建议 `194`) | 心率区间计算 (Z1-Z5) |

进程生命周期: 由 AI 客户端 (opencode / hermes) 按需拉起, 客户端退出 → stdin EOF → 优雅关闭 SQLite
连接后自行退出; 无需 systemd 常驻管理。

## 响应格式

所有 tool 返回 JSON 文本。成功: 数据对象; 失败: `isError: true` 且
`{"error": {"message": "..."}}` (参数校验失败由 MCP SDK 直接返回协议级错误)。

## 测试

```bash
npm test -- tests/unit/lib/db-mcp.test.ts tests/unit/mcp/analysis.test.ts tests/unit/mcp/tools-comparables.test.ts
```

- `tests/unit/lib/db-mcp.test.ts` — db.ts 新增查询函数 (mock better-sqlite3)
- `tests/unit/mcp/analysis.test.ts` — 降采样 / 日期 / 心率区间 / 跨期对比 / ACWR 纯逻辑
- `tests/unit/mcp/tools-comparables.test.ts` — 当次可比工具的成功/活动不存在/深挖缺失路径

## 工具清单 (21 个)

基础数据 (15 个, 复用 db.ts): `list_activities`, `get_activity`, `get_activity_laps`,
`get_activity_records` (支持降采样), `get_activity_track` (路线轨迹), `get_stats`,
`get_personal_records`, `get_vdot_history`, `get_vdot_trend`, `get_hr_zone_analysis`,
`get_pace_zone_analysis`, `get_power_zone_analysis` (%FTP 五区, 按各活动自身 FTP 归区),
`get_month_summaries`, `get_daily_distances` (年度每日里程)

AI 专用 (3 个): `get_activity_comparables` (当次横向可比样本 + 环境修正 + 可直接注入
prompt 的 contextText), `compare_periods` (跨期对比), `get_training_load_analysis` (ACWR 训练负荷分析)

力量训练 (2 个, 2026-11 新增): `get_strength_sessions` (结构化画像: 计划名/有效组数/
工作休息比/结构类型/强度域/训练效应/恢复建议/派生负荷), `get_strength_loads`
(按本地日期聚合的力量负荷)

健康数据 (1 个): `get_daily_wellness` (RHR / 睡眠 / 效率 / BB / HRV 逐日序列),
另有 `get_activity_types` (全库运动类型与条数, 先调再筛的入口)

## 统计口径 (三套, 不可混用)

| 口径 | 工具 | 规则 |
|------|------|------|
| **跑步口径** | `get_stats` `get_personal_records` `get_vdot_history` `get_vdot_trend` `get_hr_zone_analysis` `get_pace_zone_analysis` `get_power_zone_analysis` `compare_periods` `get_daily_distances` | 只统计 `running` / `track_running` / `treadmill_running` |
| **全类型口径** | `list_activities` `get_month_summaries` | 收录全部运动（跑步/力量/球类/游泳…），活动日志用 |
| **合并口径** | `get_training_load_analysis` | **负荷** = 跑步 + 力量（按训练效应加权派生）；**里程/时长/次数仍只统计跑步** |
| **力量专属** | `get_strength_sessions` `get_strength_loads` | 只查 `strength_training` |

### 力量训练的数据边界 (实测, 不要越界)

| 想拿 | 可得性 | 依据 |
|---|---|---|
| 动作名（深蹲/卧推） | ❌ | FIT 里没有 `set` 消息；Garmin 只在云端 `exerciseSets` 提供 |
| 重量 / 次数 | ❌ | 同上（61 条本地 FIT 实测 `set`/`exercise_title` 消息数为 0） |
| 训练计划名 | ✅ 59/61 | `activities.workout_name` |
| 组结构（active/rest 交替） | ✅ 59/61 | `activities.workout_steps` JSON |
| 时长 / 平均心率 / 卡路里 | ✅ 61/61 | 平铺列 |
| 训练效应 (TE) | ✅ 61/61 | `total_training_effect` |
| 官方恢复建议 | ✅ 61/61 | `recovery_time`（**分钟**） |

因此这两个工具**不返回**「组数 × 重量」这类容量字段 —— 硬造就是假数据。输出的是
「计划名 + 有效组数 + 工作/休息时长比 + 强度域」这套真实可推导的画像。

### 力量负荷口径（与跑步 `training_load` 同量纲）

`时长(h) × 100 × 域系数`，域系数按**训练效应**加权：
`high 1.5 / tempo 1.3 / base 1.0 / recovery 0.6 / unknown 0.8`。

为什么不复用跑步的 HR-TRIMP：力量心率响应滞后且峰值低（真实库 61 条平均心率
68–129），套 Z1 系数 0.6 会让负荷趋近于零，等于没接。真实库回填后力量负荷均值
35.6（跑步 71.8）。

**量纲说明**：与库内跑步 `training_load` 同量纲，但**不是** Garmin 官方
`training_load_peak`（后者与库内值比值 1.2–2.6 倍浮动、不可换算）。

## 数据完整性契约 (重要)

部分接口受默认上限约束, 返回的是**子集**而非全量。使用方 (LLM) 必须识别
"未取全量" 的信号, 需要全量时显式翻页 / 提高上限。聚合类接口 (统计/区间/
跨期/负荷) 内部始终基于全量计算, 无此问题。

| 接口 | 上限 | 识别信号 | 取全量方式 |
|------|------|----------|-----------|
| `list_activities` | 默认每页 20 条 | `pagination.total` 为总数, 对比 `data.length` | `offset` 翻页 (limit 最大 100; **offset 须为 limit 整数倍**, 否则报错以免静默丢记录) |
| `get_activity_records` | 默认最多 500 点, 超出**自动等距采样** (含首末点, 结果**不超过** maxPoints) | `truncated: true` (元数据 `total_original`/`sampled`/`step`) | `maxPoints` ≥ 活动时长秒数 (上限 5000, 如 60 分钟跑传 3600) |
| `get_vdot_history` | 默认最近 50 条 | `total` 为总条数, 对比 `returned` | `offset` 翻页 (limit 最大 100) |
| `get_month_summaries` | 默认最近 12 个月 | `total` 为总月数, 对比返回条数 | `limit`/`offset` 扩展 (最大 100) |

规则: 调用方每次都要检查元数据 (pagination.total / total / truncated) 判断是否
取满; `get_activity_records` 的 `truncated: true` 表示已非秒级全量, 基于其计算
最大心率/极值时必须提高 `maxPoints`。(注意: 主动传入 `samplingInterval > 1` 时
`step > 1` 但 `truncated` 仍可能为 false, 应以后者为准。)

## 数据单位约定

| 字段 | 单位 |
|------|------|
| `Activity.distance` | 公里 (db.ts 原始值) |
| `ActivityLap.distance` / `get_vdot_history.distance` / 统计接口 distance | 米 |
| `get_activity_records.distance` | 公里 (fit-parser lengthUnit=km) |
| `get_activity_records.speed` | km/h |
| `MonthSummary.totalDistance` | 公里 (唯一例外, 与 `activities.distance` 同源) |
| `get_power_zone_analysis.zones[].total_distance` | 米 (lap 距离累加) |
| `average_pace` | 秒/公里 |
| 时长 | 秒 |
| `total_ascent` / `average_stride_length` | 米 |
| `training_load` | 无单位 (Garmin 训练负荷) |

## opencode 配置

```jsonc
// ~/.config/opencode/opencode.jsonc → mcp 字段
"pbRun": {
  "type": "local",
  "command": ["node", "/home/ubuntu/project/pbRun/mcp-server/dist/mcp-server/index.js"],
  "env": {
    "DB_PATH": "/home/ubuntu/project/pbRun/app/data/activities.db",
    "MAX_HR": "194"
  },
  "enabled": true
}
```

## Hermes (本机 agent gateway) 配置

```bash
# ~/.hermes/hermes-agent/venv/bin/python -m hermes_cli.main mcp add pbRun \
#   --command node \
#   --args /home/ubuntu/project/pbRun/mcp-server/dist/mcp-server/index.js \
#   --env DB_PATH=/home/ubuntu/project/pbRun/app/data/activities.db MAX_HR=194
# 注意: --args 之后的参数全部归 args, --env 需放在 --args 之前 (否则 env 会被吞进 args)
```

写入 `~/.hermes/config.yaml` 的 `mcp_servers:` 段 (推荐格式):

```yaml
mcp_servers:
  pbRun:
    command: node
    args:
      - /home/ubuntu/project/pbRun/mcp-server/dist/mcp-server/index.js
    env:
      DB_PATH: /home/ubuntu/project/pbRun/app/data/activities.db
      MAX_HR: '194'
    enabled: true
```

新会话自动加载; 验证: `hermes mcp test pbRun` (应显示 `Connected` + 19 tools)。

## 重新构建 (代码变更后)

```bash
npm run build:mcp
```

构建产物在 `mcp-server/dist/` (已被 .gitignore 排除, 不入库)。
