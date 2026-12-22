# 数据同步说明

本文档详细介绍 Garmin 数据同步的原理、配置和使用方法。

## 目录

- [同步原理](#同步原理)
- [数据流程](#数据流程)
- [配置方法](#配置方法)
- [使用方法](#使用方法)
- [数据结构](#数据结构)
- [常见问题](#常见问题)

---

## 同步原理

### 数据来源

本项目有 **两大数据渠道家族**：Garmin（三种取数方式，统一走 `scripts/garmin/sources/`，`sync.js` 无差别消费）与 Strava（`scripts/strava/`，独立管线）。

| 渠道 | 取数方式 | 适用场景 | 依赖 | 环境变量 |
|------|---------|---------|------|---------|
| Garmin | **`api`** | 国际区 Garmin Connect | OAuth Token (garth) | `GARMIN_SECRET_STRING` |
| Garmin | **`local`** | 国区，已有 CDP 导出目录 | 本地 `fit/*.fit` + `activities.json` | `GARMIN_CN_EXPORT_DIR` |
| Garmin | **`cdp`** | 国区，直连浏览器在线下载 | 已登录 garmin.cn 的 Chrome CDP | `GARMIN_CN_CDP` |
| Strava | **`strava`** | 已授权 Strava 账号 | `stravalib` + OAuth refresh token | `STRAVA_CLIENT_ID` / `STRAVA_CLIENT_SECRET` / `STRAVA_REFRESH_TOKEN` |

> 国际区与国区账号无法互通 API（国区 garminconnect 库不可用），故国区用户需使用 `local` 或 `cdp` 源。
> Strava 渠道只拉活动列表 + 流数据并自行生成 GPX（无原始 FIT），字段覆盖弱于 Garmin（见 [Strava 集成设计](strava-integration-design.md)）。

### 每日健康数据（wellness，独立于活动的第三条通道）

**活动不等于健康。** 活动 FIT 里那个 `user_profile.resting_heart_rate` 只是手表用户档案的
一个快照字段，**只在有训练的日子才有值**（真实库 225/368 ≈ 61%）。休息日、生病日、比赛前一天
——恰恰是最需要看基线的窗口——整段空白。2026-10 的流感就是被这个盲区掩盖了近两周。

所以每日健康数据走**独立通道**，按天采集，与当天是否训练无关：

| 端点 | 内容 |
|------|------|
| `gc-api/usersummary-service/usersummary/daily/{displayName}?calendarDate=` | 静息心率（当日 / 7 日均值）、全天最高最低心率、步数、压力、Body Battery、当天睡眠总时长 |
| `gc-api/hrv-service/hrv/{date}` | 夜间 HRV 均值、HRV 周均值、个人基线区间、**HRV Status**（BALANCED / LOW / UNBALANCED / HIGH） |
| `gc-api/wellness-service/wellness/dailySleepData/{displayName}?date=` | 睡眠分期（深/浅/REM/清醒）、睡眠综合分、睡眠期平均心率 / 压力 / 血氧 / 呼吸率 |

> ⚠️ **这条通道只能走 CDP，不能走 `local` 导出。** 导出目录里只有活动 FIT，
> wellness 数据从未写进 FIT。`sync.js --source local` 无论跑多少次都补不出这些字段。

```bash
# 最近 30 天（默认）
npm run sync:wellness

# 指定区间回填（例：把流感窗口补齐）
npm run sync:wellness -- --from 2026-10-15 --to 2026-11-05

# 只看不写
node scripts/garmin/wellness-cdp.js --days 7 --dry-run --json
```

**前置条件**：CDP 浏览器（默认 `http://127.0.0.1:9994`）里有**已登录**的
`connect.garmin.cn` 页签。脚本从页面里读 `csrf-token` 与 cookie，自动探测 `displayName`，
只发 GET，不改任何云端数据。

**工程纪律（都在代码里钉住，别绕过）**：

- **睡眠一律存秒**（与 `activities.duration` 同口径），小时/分钟只在展示层换算；
- **缺失写 NULL，不写 0** —— `total_steps = 0` 是有效值，与「没采到」是两件事；
- **并发上限 3**：实测 6 会触发限流（大量 403/429），脚本内置退避重试；
- **同日重复采集覆盖**：Garmin 会回填/修正最近几天的睡眠与 HRV，覆盖才是正确行为；
- 归一化是纯函数（`scripts/garmin/wellness-transform.js`），单测覆盖单位与空值边界。

**接入每日 cron（生产实际在跑的方式）**：`cft/garmin/sync_cn_daily.sh` 的**阶段 2.5**
已经串进来，配置纪律是：

| 决策 | 取值 | 理由 |
|------|------|------|
| 触发条件 | **无论有无新增活动都跑** | 休息日也有健康数据，不能挂在 `NEW_FIT > 0` 分支下 |
| 回看窗口 | **14 天**（`WELLNESS_DAYS` 可覆盖） | Garmin 会回填/修正最近几天，只采当天会留下永久空洞 |
| 失败处理 | **非致命**：WARN + 企微告警，`rc` 不变 | 活动是主数据，不能因为健康通道挂了就触发整轮自愈重跑 |
| 新鲜度自检 | 采集后查 `MAX(calendar_date)`，**滞后 ≥3 天告警** | 「表非空但过期」是最难发现的失真 |
| CDP 端点 | 复用阶段 0.5 解析出的 `$CDP`（现役默认仅 u2 本机 9994；退役 9995 不参与默认候选） | 与活动导出走同一条已校验的通道 |

### 本机（u2）实际生效的渠道

生产库（`app/data/activities.db`）当前**只由 Garmin 国区 `local` 源写入**，链路是 cft/garmin 的 `sync_cn_daily.sh`：

```
cron (30 8,13,22 * * *)
  └─ cn_export.py  ──CDP──► connect.garmin.cn      导出 fit + state.json 去重
  └─ sync.js --source local --fit-dir <export>/fit  解析 FIT → 写 SQLite（DB 去重）
  └─ gzip 备份 activities.db（保留 14 份）
  └─ oci os object put（增量上传 fit 到 garmin-fit-backup 桶）
```

Strava / `api` / `cdp` 三个渠道在本机**未启用**：`api` 缺国际区 token，`cdp` 仅作为 `sync-cn.sh --cdp` 的应急直连（正常走 `local`），Strava 缺 OAuth 凭证（CI 的 preflight 因此跳过同步作业）。

#### 国际区 API (`api`)

从 **Garmin Connect 国际区** 同步运动数据。Garmin Connect 提供了以下数据：

1. **活动列表 API**: 获取所有活动的元数据（ID、日期、距离、时间等）
2. **FIT 文件 API**: 下载每个活动的原始 FIT 文件（包含详细的记录点数据）

#### 国区本地目录 (`local`，国区推荐)

读取 cft/garmin 管线 (`cn_export.py`) 已导出的目录，离线、幂等、零网络依赖：

```
<导出目录>/
├── fit/<activityId>.fit    # cn_export.py 下载的 FIT 文件
├── activities.json         # 活动元数据 (ID/名称/时间/类型)
└── state.json              # 断点状态 (done_ids + latest_start)
```

`cn_export.py` 通过 u2 本机 snap Chromium 的 CDP（现役 `127.0.0.1:9994`，已登录 garmin.cn 的既有页签）在浏览器上下文内 fetch `gc-api`（带 CSRF + cookie）。pbRun 的 `local` 导入直接复用其 FIT/元数据产物，不驱动浏览器；职责分离：**导出归 cft/garmin，分析归 pbRun**。

#### 国区 CDP 直连 (`cdp`)

零 Playwright 依赖的 Node CDP 客户端（Node >= 22 原生 `fetch` + `WebSocket`），用于**手工应急**拉活动列表与下载 FIT；生产 cron 不走它。默认端点已统一为 u2 本机 `http://127.0.0.1:9994`（`--cdp` > `GARMIN_CN_CDP` > 默认），旧 sxf `9995` 隧道已退役，不再作为默认/备用。

```
u2 本机 pbRun (应急手工) ──127.0.0.1:9994──► 共享 snap Chromium
                                               └─ 已有 connect.garmin.cn / sso.garmin.cn 页签
```

- 它复用共享浏览器中已登录的 Garmin 既有页签（按 URL hostname 精确白名单、业务页优先）；找不到 Garmin 页签就明确失败，**不再回退到第一个任意 page**，不接管其他服务页签，也不创建/关闭浏览器。
- 应急路径仍可能导航 Garmin SSO 页回流，隔离级别不等同于 imicom 原生客户端的独立 `browserContext`，**不得用于生产定时任务，更不能用于 E2E**。
- 会话失效（重定向到 `sso.garmin.cn`）时脚本会明确提示；在 u2 可运行 `python3.12 ~/project/cft/garmin/ws_login.py http://127.0.0.1:9994 cn` 手工重登，或由 cft 每日同步的既有自愈处理。健康数据 `wellness-cdp.js` 的只读通道仍由生产阶段复用该本机 CDP。
- 生产运行时不需要 Playwright 浏览器缓存，本地 E2E 由 CI 或显式安装引擎执行；完整边界与回收数据见 [浏览器依赖与运行边界](browser-runtime.md)。

### FIT 文件格式

FIT (Flexible and Interoperable Data Transfer) 是 Garmin 设备使用的二进制数据格式，包含：

- **会话数据 (Session)**: 活动的汇总信息（总距离、总时间、平均心率等）
- **分段数据 (Laps)**: 按公里或手动分段的数据
- **记录点数据 (Records)**: 每秒或每隔几秒的详细数据（GPS、心率、配速等）

### 数据解析

项目使用 `fit-file-parser` 库解析 FIT 文件，提取以下 **28+ 字段**（含路线轨迹 `track`）：

> 另有 `_extractTrack` 单独产出 `track` 字段（降采样 GPS 多段线 + 海拔剖面 + 包围盒, JSON），存入 `activities.track` 列, 供详情页路线地图使用; 无 GPS 的室内活动为 NULL。

#### 活动级别字段

| 字段 | 说明 | 示例 |
|------|------|------|
| `activity_id` | 活动 ID | `14234567890` |
| `activity_name` | 活动名称 | `晨跑 10K` |
| `start_time` | 开始时间 | `2026-02-13 06:30:00` |
| `sport` | 运动类型 | `跑步` |
| `sub_sport` | 子类型 | `路跑` / `跑步机` / `越野` |
| `total_distance` | 总距离 (米) | `10000` |
| `total_timer_time` | **计时器时间**（秒）→ `moving_time`，配速/统计的时间基数 | `3000` |
| `total_elapsed_time` | 经过时间（秒，含暂停）→ `duration` / `elapsed_time` | `3010` |
| `enhanced_avg_speed` | 设备自算平均速度 (m/s，计时器口径) | `3.33` |
| `avg_speed` | 平均速度 (m/s) | `3.33` |
| `max_speed` | 最大速度 (km/h，与 `average_speed` 同单位) | `16.5` |
| `avg_heart_rate` | 平均心率 (bpm) | `150` |
| `max_heart_rate` | 最大心率 (bpm) | `175` |
| `total_calories` | 总卡路里 (kcal) | `500` |
| `avg_cadence` | 平均步频 (spm) | `170` |
| `max_cadence` | 最大步频 (spm) | `185` |
| `total_ascent` | 总爬升 (米) | `120` |
| `total_descent` | 总下降 (米) | `110` |
| `avg_stride_length` | 平均步幅 (米) | `1.18` |
| `training_effect` | 训练效果 | `3.5` |
| `vdot` | VDOT 跑力值 | `52.3` |

#### 分段级别字段

| 字段 | 说明 | 示例 |
|------|------|------|
| `lap_index` | 分段**存储键**（0 基，`0..N-1` 连续；只保证可排序，**不是「第几公里」也不是展示序号** —— 展示序号由位置推导，见 `app/lib/lap-label.ts`） | `0` |
| `start_time` | 分段开始时间 | `2026-02-13 06:30:00` |
| `total_distance` | 分段距离 (米) | `1000` |
| `total_timer_time` | **计时器时间**（秒）→ `moving_time`，lap 配速的时间基数 | `300` |
| `total_elapsed_time` | 经过时间（秒，含暂停）→ `duration` | `310` |
| `avg_speed` | 平均速度 (m/s) | `3.33` |
| `avg_heart_rate` | 平均心率 (bpm) | `150` |
| `avg_cadence` | 平均步频 (spm) | `170` |
| `total_ascent` | 分段爬升 (米) | `15` |
| `lap_trigger` | 设备切段方式（`distance` / `time` / `session_end` / `manual`） | `distance` |

### VDOT 计算

VDOT (V̇O2max) 是由 Jack Daniels 提出的跑力指标，基于跑步成绩和心率计算。

计算公式：

```
1. 计算速度 (m/min):
   velocity = distance (meters) / duration (minutes)

2. 计算 VO2max:
   VO2max = -4.60 + 0.182258 * velocity + 0.000104 * velocity²

3. 计算能量消耗比例:
   energy_percent = 0.8 + 0.1894393 * e^(-0.012778 * duration_minutes) + 0.2989558 * e^(-0.1932605 * duration_minutes)

4. 计算 VDOT:
   VDOT = VO2max / energy_percent

5. 代表性强度门控: 仅 Z3+（≥80% maxHR）的全力/阈值段才计入 VDOT，取最快 Z3+ lap 否则全程 Z3+；日常轻松/恢复跑为 null（纯 Daniels，不再做心率乘子修正；%VO2max clamp 至 [0.8,1.0]）
```

> 新口径已回填库：当前库 167/271 有 VDOT，均值 37.9（旧口径 103/197、均值 39.2；更早 32.6）。详见 [VDOT 计算说明](vdot-calculation.md)。

---

## 数据流程

```
┌────────────────────────────────────────────────────────────────┐
│                        数据同步流程                              │
└────────────────────────────────────────────────────────────────┘

1. 获取活动列表
   ↓
   Garmin Connect API
   GET /activitylist-service/activities/search/activities
   ↓
   返回最近 N 条活动的元数据
   [{activityId, activityName, startTimeLocal, distance, ...}]

2. 下载 FIT 文件
   ↓
   对于每个活动，检查本地是否已存在
   ↓
   如果不存在，下载 FIT 文件
   GET /download-service/files/activity/{activityId}
   ↓
   保存到 .cache/fit/{activityId}.fit

3. 解析 FIT 文件
   ↓
   使用 fit-file-parser 解析 FIT 文件
   ↓
   提取 Session 数据 (活动汇总)
   提取 Lap 数据 (分段信息)
   提取 Record 数据 (记录点)

4. 计算 VDOT
   ↓
   根据距离、时间、心率计算 VDOT
   ↓
   支持心率校准 (基于 MAX_HR 和 RESTING_HR)

5. 存储到数据库
   ↓
   写入 activities 表 (活动汇总)
   写入 laps 表 (分段数据)
   写入 records 表 (记录点数据)
   ↓
   SQLite 数据库 (app/data/activities.db)

6. 提交到 Git
   ↓
   git add app/data/activities.db
   git commit -m "chore: update garmin data YYYY-MM-DD"
   git push
   ↓
   触发 Vercel 自动部署
```

---

## 配置方法

### 1. 获取 Garmin Token

**（可选）在 .env 中配置 Garmin 账号密码**，便于非交互获取 Token；不配置则运行脚本时会提示输入。

在项目根创建或编辑 `.env`，可先填写：

```bash
# Garmin 账号密码（供 get_garmin_token.py 使用）
GARMIN_EMAIL=your_garmin_email@example.com
GARMIN_PASSWORD=your_garmin_password
```

然后运行：

```bash
python3 scripts/garmin/get_garmin_token.py
```

脚本会从 .env 读取 `GARMIN_EMAIL` / `GARMIN_PASSWORD`（未配置时按提示输入），并输出 `GARMIN_SECRET_STRING`。

**原理**:

1. 使用 Garmin OAuth2 流程获取 OAuth1 和 OAuth2 令牌
2. 将令牌序列化为 Base64 编码的 JSON 字符串
3. 此 Token 可长期使用，除非密码更改

### 2. 配置环境变量

在 `.env` 中配置（含上一步获取的 Token）：

```bash
# Garmin 账号密码（供重新获取 Token 时使用）
GARMIN_EMAIL=your_garmin_email@example.com
GARMIN_PASSWORD=your_garmin_password

# Garmin 认证 Token（由上一步脚本输出）
GARMIN_SECRET_STRING="eyJhbGci...很长的字符串"

# 心率参数
MAX_HR=190        # 最大心率
RESTING_HR=55     # 静息心率
```

### 3. 配置 GitHub Secrets

在 GitHub 仓库的 **Settings > Secrets > Actions** 中添加：

- `GARMIN_EMAIL` — Garmin 登录邮箱（用于重新获取 Token 等）
- `GARMIN_PASSWORD` — Garmin 登录密码（用于重新获取 Token 等）
- `GARMIN_SECRET_STRING` — 上一步脚本输出的 Token，同步数据时使用
- `MAX_HR` — 最大心率（可选）
- `RESTING_HR` — 静息心率（可选）

---

## 使用方法

### 本地同步

#### 初次同步所有历史数据

```bash
npm run init:data
```

这会同步所有历史活动，并自动处理增量更新。

#### 手动同步

```bash
# 同步最近 10 条活动
node scripts/sync-garmin.js --limit 10

# 同步所有新活动 (增量同步)
node scripts/sync-garmin.js

# 强制重新解析所有活动
node scripts/sync-garmin.js --force
```

> 统计类分析（心率区间 / VDOT 趋势 / 配速区间）均为同步完成后实时计算，
> 无需预生成缓存；新数据同步后分析页即自动更新。

### GitHub Actions 自动同步

`.github/workflows/sync_running_data.yml` 的触发条件：

- **定时** `cron: '0 */8 * * *'` — 每 8 小时（UTC 00:00 / 08:00 / 16:00，即北京时间 08:00 / 16:00 / 次日 00:00）
- **推送到 main**（`paths-ignore: app/data/activities.db`）
- **手动触发** `workflow_dispatch`（可选源 `strava` / `garmin`）
- **`repository_dispatch`**（type `sync-running-data`，供外部 Webhook 调用）

默认源 `DEFAULT_SYNC_SOURCE: 'strava'`。作业前置 `preflight` 检查 `STRAVA_CLIENT_ID` / `GARMIN_SECRET_STRING` 是否存在，缺失即 `enabled=false` 并**跳过 sync 作业**（本 fork 未配 secrets，故长期 `completed skipped`；数据由 cft/garmin 本地流水线同步）。上游启用时，同步完成会 `git commit + push` 数据库并触发 Vercel 重新部署。

### 国区每日 cron 同步 (u2 自部署, 推荐)

国区账号 (connect.garmin.cn) 无法走国际区 OAuth Token, 使用 [cft/garmin](https://github.com/MichaelPhantom/cft) 的 CDP 管线:

```bash
# u2 上 (一次性部署)
bash ~/project/cft/garmin/install_cron.sh     # 默认每日 08:30 / 13:30 / 22:30 增量同步

# 手动 (幂等, 可重复跑)
bash ~/project/cft/garmin/sync_cn_daily.sh
```

流程: `cn_export.py` (CDP 直连国区增量导出 fit, `state.json` 的 `done_ids`/`latest_start` 去重) → `sync.js --source local` (按 DB 已有 `activity_id` 去重) → 有新活动才 gzip 备份 `activities.db`（保留 14 份）→ 增量上传 fit 到 OCI 桶 `garmin-fit-backup`。**DB 已移出 git**（超 GitHub 100MB 限制），流水线不再提交数据库。会话过期时自动 `ws_login.py` 重登 (CSRF 刷新 + 重试), 无需人工。统计类分析为同步后实时计算, 无需缓存重建。详见 `cft/garmin/README.cn-daily-sync.md`。

> 三次调度点选在晨跑后、午间、晚间，覆盖全天新增运动；夜间静默降低风控暴露。全流程 `flock` 单实例锁，任意阶段中断后重跑安全。

---

## 数据结构

### 数据库表结构

#### activities 表

存储活动汇总数据（字段众多，此处只列关键列；完整 schema 见
`scripts/common/db-manager.js` 的 `_initDatabase`）。

```sql
CREATE TABLE activities (
  activity_id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  activity_type TEXT DEFAULT 'running',   -- 应用层类型 (running/…)
  sport_type TEXT,                        -- FIT sport 中文展示 (跑步/健身器械…)
  sub_sport_type TEXT,                    -- FIT sub_sport 中文展示 (路跑/跑步机/越野…)

  -- ⚠️ 时间契约 (见下节「时间域约定」, 不可混用)
  start_time DATETIME NOT NULL,           -- 开始时间 (UTC 绝对时刻, ISO 带 Z)
  start_time_local DATETIME NOT NULL,     -- 开始时间 (本地墙钟, ISO 无时区标记)
  start_tz_offset_min INTEGER,            -- 本地相对 UTC 的分钟偏移 (Asia/Shanghai = 480)

  distance REAL NOT NULL,                 -- 距离 (公里, 注意不是米)
  duration INTEGER NOT NULL,              -- 经过时间 = FIT total_elapsed_time (含暂停)
  moving_time INTEGER NOT NULL,           -- 计时器时间 = FIT total_timer_time (0 = 缺失)
  elapsed_time INTEGER NOT NULL,          -- 与 duration 同值 (388/388), 见 §时间基数
  average_pace REAL,                      -- 配速 (秒/公里), 时间基数 = moving_time
  average_speed REAL,                     -- 速度 (公里/小时), 与 average_pace 严格互为倒数
  average_heart_rate INTEGER,
  max_heart_rate INTEGER,
  average_cadence INTEGER,
  average_stride_length REAL,
  average_power INTEGER,
  normalized_power INTEGER,
  total_ascent REAL,
  average_temperature REAL,
  total_training_effect REAL,
  total_anaerobic_training_effect REAL,
  training_load INTEGER,
  vdot_value REAL,
  workout_name TEXT,
  track TEXT,                             -- 降采样路线轨迹 JSON; 无 GPS 为 NULL
  start_lat REAL,                         -- 轨迹首点纬度; 无 GPS 为 NULL
  start_lng REAL,                         -- 轨迹首点经度; 无 GPS 为 NULL
  route_cells TEXT,                       -- geohash-7 网格签名 JSON 数组; 无轨迹为 NULL
  route_bounds TEXT,                      -- 抗尖峰包围盒 JSON (p2–p98); 无轨迹为 NULL
  route_km REAL,                          -- 清洗后轨迹长度 (公里); 无轨迹为 NULL

  -- 区间时长 (见下节「区间口径」)
  time_in_hr_zone TEXT,                   -- 本地 5 区心率秒数 JSON, 长度恒为 5; 由逐秒心率推导
  device_time_in_hr_zone TEXT,            -- 设备原始心率区间秒数 JSON; 边界方案随固件而变, 仅追溯
  time_in_power_zone TEXT,                -- 本地 5 区 %FTP 功率秒数 JSON, 长度恒为 5; 由逐秒功率推导
  device_time_in_power_zone TEXT,         -- 设备原始功率区间秒数 JSON; 绝对瓦数边界随 FTP 变, 仅追溯
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
```

> **activity_records 单位**：`distance` 为**公里**、`speed` 为 **km/h**（解析器 `lengthUnit=km`,
> `speedUnit=km/h`）；`altitude` 为米，`temperature` 为 °C。聚合/图表计算前按需换算为米/秒。
> 历史逐秒温度用 `npm run backfill:temp` 从 `.cache/fit` 回填（备份 DB、仅补 NULL、幂等）；
> 新活动随每日同步自动写入。
>
> **区间口径** (2026-10-27 修复): `activities.time_in_hr_zone` 存**本地 5 区模型**
> （`app/lib/hr-zones.ts`：Z1<70% / Z2<80% / Z3<87% / Z4<93% / Z5≥93% × `MAX_HR`）
> 的各区间秒数，JSON 数组长度恒为 5，由 `activity_records` 的**逐秒心率**推导，
> 覆盖全部活动（真实库 388/388）。设备原始 `time_in_zone` 数组另存
> `device_time_in_hr_zone` 仅供追溯 —— 它当时只有 140/348 条有值（现由 `fit-parser`
> 逐 session 写入，已覆盖 388/388，但**覆盖变全不等于可用**），且生产库实测 **23 套原始方案**（归一后 7 套）
> 不同边界方案，按索引跨活动相加没有物理含义。历史活动用 `npm run backfill:hr-zones`
> 回填（幂等，备份 DB）。写入侧口径由 `scripts/common/hr-zones.js`（TS 的 CJS 镜像，
> parity 测试守护）与 `fit-parser.js` 共同保证。
>
> **功率区间同一口径**：`activities.time_in_power_zone` 存**本地 5 区 %FTP 模型**
> （`app/lib/power-zones.ts`：Z1<65% / Z2<80% / Z3<90% / Z4<100% / Z5≥100%）的各区间
> 秒数，JSON 数组长度恒为 5，由 `activity_records` 的**逐秒功率**推导，覆盖真实库
> **271/271** 条有功率的活动。设备原始数组另存 `device_time_in_power_zone` 仅供追溯 ——
> 它只有 63/388 条有值（只有带功率计的活动才写），且是**绝对瓦数**上限（实测 18 套原始方案随 FTP 变化），按索引跨活动
> 相加没有物理含义。归一后 271/271 只有一套 `65/80/90/100/115 %FTP`，app 的 5 区取前
> 4 个边界，把设备 Z5(100–115%) 与 Z6(>115%) 合并进 Z5。历史活动用
> `npm run backfill:power-zones` 回填（幂等；**先 `ALTER` 再迁移再重算**，否则 53 条设备
> 原始数组会被重算直接覆盖）。写入侧口径由 `scripts/common/power-zones.js`（TS 的 CJS
> 镜像，parity 测试守护）与 `fit-parser.js` 共同保证。
>
> **课表列** (`workout_name` / `workout_steps`): `workout_steps` 是 FIT `workout_step`
> 消息的 JSON 数组，**多步课表不会被截断**（真实库 133/323 条 > 1 步，最多 20 步）。
> 单位按 FIT SDK 定义归一后落库：`duration_sec` 是**秒**（FIT 源 `duration_value` 是毫秒，
> `duration_type='time'`）、`distance_m` 是**米**（源是厘米）、`target_pace_sec_per_km`
> 是**秒/公里**（源 `custom_target_value_*` 是 mm/s，`target_type='speed'`）。
> 落库前 `duration_sec = 2400000` 而活动只有 2404 秒这类 1000 倍错误已修复；
> 历史行用 `npm run backfill:workout` 回填（只 UPDATE 两列，不重写逐秒记录，幂等）。
> 写入侧由 `scripts/garmin/fit-workout.js`（重扫原始字节）保证，
> 读取侧由 `app/lib/workout.ts` 判别新旧格式。
>
> **track 列** (路线轨迹): 存降采样后的 GPS 多段线 + 海拔剖面 + 包围盒 (JSON, ~≤40KB/条)。
> 由 `scripts/garmin/fit-parser.js` 的 `_extractTrack` 在 FIT 解析时生成, 经 `upsertActivity` 动态列写入。
> **start_lat/start_lng** 同步写入轨迹首点, 带 `(start_lat, start_lng)` 索引; 供活动 AI 的
> 「同起点」过滤直接走索引, 避免每次解析整条 track JSON。旧行未回填时读取层用
> `COALESCE(start_lat, json_extract(track,...))` 自动回退。
> 新活动随每日同步自动写入; 历史 310 条 FIT 用 `scripts/garmin/backfill-tracks.js` 一次性回填
> (读 `.cache/fit/{activity_id}`, 备份 DB + 幂等 + 无需重新鉴权)。查询: `db.getActivityTrack(id)` /
> `db.getActivityStartGeo(id)`。
>
> **route_cells / route_bounds / route_km** (路线签名): 由 `track` 派生，供跨名称「同路线」
> 聚类做 SQL 预筛 —— 用 `route_km` 索引按长度比（≤1.35）粗筛，再在 JS 层算 geohash-7 网格
> Jaccard（≥0.2），只对少量候选加载完整轨迹做 DTW 精判。这样「同一条环线从不同入口起跑」
> （起点 >1.5km）也能召回，而不必反序列化全库 track。
> - 写入: `fit-parser.js` 在解析 FIT 时调用 `scripts/common/route-signature.js` 的
>   `deriveRouteSignature`，随 `upsertActivity` 动态列落库；无轨迹写 NULL（不写空数组，
>   让 SQL 的 `IS NOT NULL` 过滤生效）。
> - 历史回填: `npm run backfill:routes`（读 `activities.track`，无需 FIT 缓存/鉴权；备份 DB、
>   幂等、`--force` 全量重算、`--dry-run` 只统计）。
> - 口径一致: TS 实现 `app/lib/route-shape.ts` 与 CJS 实现 `scripts/common/route-signature.js`
>   由 `tests/unit/lib/route-signature-parity.test.ts` 守护（网格/包围盒/长度逐项相等）。
> - 查询: `db.getRouteShapePeerActivities(id, cells, lengthKm, distanceKm, tol)`。

#### 时间域约定 (UTC 存储 + 本地墙钟, 2026-10-06 修复)

时间字段有两个域，**必须严格区分**，单一实现来源为 `app/lib/timezone.ts`：

| 列 / 语义 | 格式 | 用途 |
| --- | --- | --- |
| `start_time` | `2026-10-05T23:41:39.000Z`（UTC 绝对时刻） | 排序、区间过滤（精确时刻） |
| `start_time_local` | `2026-10-06T07:41:39.000`（本地墙钟，**无 Z**） | 日期分桶：月/日聚合、热力图、VDOT 趋势、ACWR |
| `start_tz_offset_min` | `480` | 审计；本地↔UTC 换算 |

**为什么本地时间不带 `Z` 很关键**：`substr(start_time_local,1,10)` 直接得到正确的本地日期；
`new Date(...)` 在任意环境时区下都按“本地分量”解析，故展示层 `getHours()` 恒等于墙钟小时，
不随服务器/浏览器时区漂移。

> **历史缺陷（已修复）**：`fit-parser.js` 曾误用 FIT 的 `session.timestamp` 填 `start_time_local`，
> 而它与 `session.start_time`（UTC）同值 → 全库 230/230 条本地时间实为 UTC，
> **38 条晨跑（本地 00:00–08:00）日期被算到前一天**。正确的本地时间在 `activity.local_timestamp`
> （Garmin 以本地墙钟编码）。回填：
> ```bash
> # 迁移前务必先备份 DB (脚本本身幂等, 但仍建议)
> node scripts/garmin/backfill-start-time-local.js --dry-run   # 预览
> node scripts/garmin/backfill-start-time-local.js             # 执行 (读 FIT 重算)
> ```
> 幂等：重复运行 `变更 0`；失败回退出码 1，供 CI/cron 察觉。

#### 时间基数约定 (`moving_time` vs `duration`, 2026-10-27 修复)

库里有三个时间列，**语义不同、不可混用**：

| 列 | FIT 来源 | 含义 | 真实库 |
| --- | --- | --- | --- |
| `moving_time` | `total_timer_time` | **计时器时间**（暂停时停表） | 388/388 有值；活动级 NOT NULL（0 = 缺失） |
| `duration` | `total_elapsed_time` | **经过时间**（含暂停，墙钟跨度） | 388/388 有值 |
| `elapsed_time` | 同 `total_elapsed_time` | 与 `duration` **同值**（388/388） | 内部记账用 |

**配速 / 速度 / 所有时长聚合的时间基数 = `moving_time`**：

- `average_pace` = `moving_time / (distance/1000)`（秒/公里）
- `average_speed` = `distance / (moving_time/3600)`（公里/小时），与 `average_pace` 严格互为倒数
- `getStats()` / `getPeriodStats()` 的 `totalDuration`、区间表 `total_duration` 与加权均值权重、
  `getVDOTTrend().total_duration`、TSS、`training_load` 全部同基数

口径唯一实现是 `app/lib/pace.ts`（`effectiveTimeSec` / `paceSecPerKm` / `speedKmh`），
写入侧用 CJS 镜像 `scripts/common/pace.js`，两者由
`tests/unit/scripts/pace-parity.test.ts` 逐值比对守护。

> **历史缺陷（已修复）**：`fit-parser.js` 曾用 `duration` 推导配速，于是同一个活动卡片
> 自相矛盾 —— `582132079` 6.63 km、卡片「时长」43.7 分（`moving_time`）、
> 「平均配速」却显示 **26:19/km**（配速×距离 = 174.4 分）。当时真实库 251 条有配速的活动里
> `average_pace` **253/253 严格等于 `duration/distance`**，跑步子集 19 条偏差 >10%。
> 回填：
> ```bash
> node scripts/garmin/backfill-pace.js --dry-run   # 预览
> node scripts/garmin/backfill-pace.js             # 执行 (纯 DB 重算, 不读 FIT)
> ```
> 生产实测变更活动 **93** 行、lap **162** 行；回填后跑步活动配速×距离与 `moving_time`
> 最大偏差 **0.0000%**，跑步 lap 的 `average_pace` 与 `average_moving_pace` 逐条相等
> （现在全库 3316/3316）。幂等：重复运行 `变更 0`；失败退出码 1。

#### laps 表

存储分段数据（真实 schema 为 `activity_laps`，47 列；完整列集合见
`scripts/common/db-manager.js` 的 `declaredColumns('activity_laps')`）。

```sql
CREATE TABLE activity_laps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  activity_id INTEGER NOT NULL,
  lap_index INTEGER NOT NULL,
  duration INTEGER NOT NULL,          -- 经过时间 = FIT total_elapsed_time (含暂停)
  cumulative_time INTEGER NOT NULL,   -- 累计秒数; lap 区间切片用 [prevCum, cum)
  moving_time INTEGER,                -- 计时器时间 = FIT total_timer_time (可空)
  distance REAL NOT NULL,             -- 距离 (米, 注意不是公里)
  average_pace REAL,                  -- 配速 (秒/公里), 时间基数 = moving_time
  average_moving_pace REAL,           -- 历史冗余列, 修复时间基数后与 average_pace 逐条相等
  average_speed REAL,                 -- 速度 (公里/小时)
  average_heart_rate INTEGER,
  max_heart_rate INTEGER,
  total_ascent REAL,
  total_descent REAL,
  average_power INTEGER,
  max_power INTEGER,                  -- 逐秒瞬时峰值, 不参与任何派生
  average_cadence INTEGER,
  max_cadence INTEGER,                -- 设备钳制在 250 spm, 不是传感器尖峰
  average_stride_length REAL,
  average_ground_contact_time REAL,
  average_gct_balance REAL,
  average_vertical_oscillation REAL,
  average_vertical_ratio REAL,
  avg_grade REAL,
  time_in_hr_zone TEXT,               -- 本地 5 区心率秒数 JSON, 长度恒为 5
  time_in_power_zone TEXT,            -- 本地 5 区 %FTP 功率秒数 JSON, 长度恒为 5
  device_time_in_hr_zone TEXT,        -- 设备原始数组, 仅追溯
  device_time_in_power_zone TEXT,     -- 设备原始数组, 仅追溯
  device_time_in_speed_zone TEXT,     -- 设备原始数组; app 无速度 5 区模型
  device_time_in_cadence_zone TEXT,   -- 设备原始数组; app 无步频 5 区模型
  lap_trigger TEXT,                   -- 设备切段方式 (distance/time/session_end/manual)
  start_time TEXT,
  calories INTEGER,
  average_temperature REAL,
  total_cycles INTEGER,               -- 总计数: 游泳=本段划水/跳绳=本段跳跃/爬楼=本段步数
  intensity TEXT,                     -- 设备记录的分段角色: warmup/interval/recovery/rest/cooldown/active
                                      --   覆盖 3376/3455 (97.7%); active 只表示「在计时」, 不是主课
  swim_stroke TEXT,                   -- 泳姿: freestyle/backstroke/breaststroke/butterfly/drill/mixed/im
                                      --   **session 级恒 255(无效), 只有 lap 级有真实值** (35/3455)
                                      --   mixed = 这一段混合了多种泳姿(真实取值), 不是「未知」
  -- 以下 10 列真实库 0/3455 全 NULL (设备不写或 profile 无对应字段, 见
  -- docs/features.md §4.3.1)。保留在 schema 里是为了「列集合 = 代码声明」的一致性,
  -- 不是在等实现:
  --   average_pace_gap, best_pace, average_power_to_weight, max_power_to_weight,
  --   average_step_rate_loss, average_step_rate_loss_percent,
  --   avg_pos_grade, avg_neg_grade, max_pos_grade, max_neg_grade
  FOREIGN KEY (activity_id) REFERENCES activities(activity_id)
);
```

> **配速与统计的时间基数 = `moving_time`（计时器时间）**，不是 `duration`（经过时间）。
> 详见下节「时间基数约定」。

#### records 表

存储记录点数据（每秒或每几秒一条）。

```sql
CREATE TABLE records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  activity_id INTEGER,
  timestamp TEXT,
  distance REAL,
  speed REAL,
  heart_rate INTEGER,
  cadence INTEGER,
  altitude REAL,
  position_lat REAL,
  position_long REAL,
  FOREIGN KEY (activity_id) REFERENCES activities(activity_id)
);
```

#### daily_wellness 表

Garmin 每日健康快照（**按天**，与当天有无训练无关）。由 `scripts/garmin/wellness-cdp.js` 写入，
读取入口是 MCP 工具 `get_daily_wellness` / `app/lib/db.ts` 的 `getDailyWellness()`。

```sql
CREATE TABLE daily_wellness (
  calendar_date TEXT PRIMARY KEY,              -- 本地日历日 YYYY-MM-DD
  resting_heart_rate INTEGER,                  -- 静息心率（当日）
  resting_hr_7d_avg INTEGER,                   -- 静息心率 7 日均值（趋势看这个）
  min_heart_rate INTEGER,
  max_heart_rate INTEGER,
  sleeping_seconds INTEGER,                    -- 睡眠时长（**秒**）
  sleep_score INTEGER,                         -- 0-100
  sleep_deep_seconds INTEGER,
  sleep_rem_seconds INTEGER,
  sleep_light_seconds INTEGER,
  sleep_awake_seconds INTEGER,
  sleep_avg_stress INTEGER,
  sleep_avg_heart_rate INTEGER,
  sleep_spo2_avg REAL,
  sleep_respiration_avg REAL,
  avg_stress_level INTEGER,
  max_stress_level INTEGER,
  body_battery_at_wake INTEGER,                -- 起床时 0-100
  body_battery_lowest INTEGER,
  body_battery_highest INTEGER,
  total_steps INTEGER,
  total_distance_meters INTEGER,
  active_kilocalories INTEGER,
  hrv_last_night_avg INTEGER,                  -- 夜间 HRV（ms）
  hrv_weekly_avg INTEGER,                      -- HRV 周均值（ms）
  hrv_last_night_5min_high INTEGER,
  hrv_status TEXT,                             -- BALANCED / LOW / UNBALANCED / HIGH
  hrv_baseline_low INTEGER,
  hrv_baseline_high INTEGER,
  hrv_feedback TEXT,
  source TEXT NOT NULL DEFAULT 'garmin-cdp',
  fetched_at TEXT NOT NULL
);
```

**为什么单独成表**：`activities.resting_heart_rate_fit` 只在训练日有值（覆盖率约 61%），
休息日全空。判断「基线是否上移 / 是否生病 / 是否恢复完成」必须用这张按天表。

**单位纪律**：睡眠全部是**秒**；心率 bpm；HRV 毫秒；缺失是 `NULL` 不是 `0`。

#### 统计类分析（实时计算）

心率区间分布、VDOT 趋势、配速区间等统计**不依赖预计算缓存表**：
查询时由 `app/lib/db.ts` 基于 `activities` + `activity_laps` 实时聚合（周/月维度），
新数据同步入库后分析页即自动更新。历史版本的 `hr_zone_stats_cache` / `vdot_trend_cache`
缓存表已废弃，不再读写。

---

## 常见问题

### Q1: 同步失败，提示 "Garmin authentication failed"

**原因**: Token 过期或配置错误。

**解决方案**:

```bash
# 重新获取 Token
python3 scripts/garmin/get_garmin_token.py

# 更新 .env 和 GitHub Secrets
```

### Q2: 某些活动没有 VDOT 数据

**原因**: VDOT 计算需要距离 > 1000 米且心率数据有效。

**解决方案**:

- 确保 Garmin 设备在跑步时记录了心率数据
- 短距离活动 (<1000m) 不计算 VDOT

### Q3: 同步速度很慢

**原因**: 需要下载大量 FIT 文件。

**优化方案**:

- 首次同步使用 `--limit` 限制数量
- FIT 文件会缓存在 `.cache/fit/` 目录，避免重复下载
- GitHub Actions 每日增量同步，不会重复下载已有数据

### Q4: 数据库文件变大怎么办？

**方案**:

```bash
# 清理旧数据 (保留最近 1 年)
node scripts/common/db-manager.js --clean --keep-days 365

# 压缩数据库
node scripts/common/db-manager.js --vacuum
```

### Q5: 如何导出数据？

```bash
# 导出为 CSV
sqlite3 app/data/activities.db "SELECT * FROM activities" -csv > activities.csv

# 导出为 JSON
sqlite3 app/data/activities.db "SELECT json_group_array(json_object('id', activity_id, 'name', activity_name)) FROM activities" > activities.json
```

### Q6: 支持其他运动类型吗？

**支持，且写入与读取是两套口径**（见 `docs/features.md` §1.1）。

**写入（同步）**：默认 `node scripts/sync-garmin.js` 只拉跑步类活动
（`onlyRunning`，过滤 `running` / `treadmill_running` / `track_running`；
列表元数据缺 `typeKey` 时不预过滤，入库时以 FIT 的 sport 为准）。
加 `--all-types` 拉取**全部**运动类型：

```bash
# 只同步跑步 (默认)
node scripts/sync-garmin.js

# 同步全部运动类型 (篮球/游泳/力量训练/爬楼…)
node scripts/sync-garmin.js --all-types
```

`scripts/garmin/sync-cn.sh` 的两种模式（CDP 直连 / 本地 FIT 导入）**都带 `--all-types`**，
因此国区自部署的生产库里是全类型活动（实测 388 条：跑步 271、力量训练 61、爬楼 30、
室内有氧 9、游泳 4、篮球 3、跳绳 3、HIIT 3、乒乓 2、羽毛球 1、室内骑行 1）。

> 无心率的活动会被跳过（`no_heart_rate`）：VDOT / 训练负荷 / 心率区间都依赖心率，
> 缺心率的行会让统计口径不一致。

**读取（应用层）**：全类型入库不代表全类型参与统计。所有读取归入两种口径之一：

| 口径 | 覆盖接口 | 说明 |
|------|---------|------|
| **表现分析（只取跑步）** | 统计、心率/配速区间、VDOT、个人纪录、跑姿、长跑、训练负荷、每日里程、洞察对比、同路线/同距离/同位置对比 | 配速/步频/心率区间只在跑步内部可比 |
| **活动日志（全类型）** | `/api/activities`、`/api/activities/months`（`/list` 页） | 列表带 `activity_type` 筛选器，月度「N 公里 / N 次」与展开卡片严格一致 |

跑步类型集合由 `db.runningTypeClause(alias)` / `db.isRunningType(type)` 单点定义。
非跑步活动**仍保留**自己的分段/心率区间/个人指标（例如泳池游泳有 28 个 lap、
3 个心率区间），只是不参与配速排名与跑力统计。

**为什么必须分开**（2026-10-27 审计实测；当前库量级同向）：若把全类型混进表现分析，
`/stats` 平均配速会从 369 s/km 变成 989 s/km（16:29/km），心率 Z1 总时长从 698 s
变成 91221 s（AI 会被告知「轻松跑占比 66%」，实际 4%），跑姿步频下限从 100 掉到 8。
明细与修复范围见 `CHANGELOG.md` 的「跨运动类型污染」条目。

---

## 下一步

- 查看 [部署指南](deployment.md) 了解如何部署到 Vercel
- 查看 [API 参考](api-reference.md) 了解如何使用 API
- 查看 [VDOT 计算说明](vdot-calculation.md) 了解跑力计算原理

---

如有其他问题，请在 [GitHub Issues](https://github.com/xuandao/pbRun/issues) 中提出。
