# 🏃 pbRun - 跑步数据分析工具

**专业的跑步数据分析工具，助力跑者实现 PB**

支持 **Garmin** 和 **Strava** 双数据源，通过专业的跑力（VDOT）分析、心率区间分布、配速趋势等多维度数据，为跑者提供科学的训练建议和数据洞察。

<div align="center">

[![GitHub License](https://img.shields.io/github/license/xuandao/pbRun)](LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-16-black)](https://nextjs.org/)
[![Vercel](https://img.shields.io/badge/Deploy-Vercel-black)](https://vercel.com)

[在线演示](https://pbrun.vercel.app) · [快速开始](#快速开始) · [文档](docs/README.md)

</div>

---

## 在线演示

<div align="center">

### 🌐 [立即体验 → pbrun.vercel.app](https://pbrun.vercel.app)

*完美适配桌面端和移动端，支持手机、平板、电脑访问*

**主要功能**：仪表盘首页 | 活动列表 | 路线地图 | VDOT 分析 | 心率区间 | 训练负荷 | 训练配速 | 统计数据 | 训练洞察（动态）| AI 综合教练

</div>

---

## 为什么选择这个项目？

### 💡 核心价值

- **双数据源支持**：同时支持 Garmin 和 Strava，一个工具管理所有跑步数据
- **专业的跑力分析**：基于 Jack Daniels 的 VDOT 理论，精确计算跑力值，追踪训练效果
- **心率区间优化**：分析每次训练的心率分布，帮助优化有氧/无氧训练配比
- **配速趋势洞察**：可视化配速变化，识别疲劳点和进步曲线
- **个人记录追踪**：自动识别和记录不同距离的 PB（个人最佳成绩）

### ✨ 技术优势

- **完全免费** 🎉 - 无需购买云数据库，零运营成本
- **一键部署** 🚀 - 部署到 Vercel，享受全球 CDN 加速
- **数据离线化** 💾 - SQLite 数据库随代码版本管理，数据永不丢失 *(本 fork: DB 超 GitHub 100MB 限制, 已移出 git, 改由本地 gzip 备份, 见文末「本机部署」)*
- **自动同步** 🔄 - 上游走 GitHub Actions（每 8 小时），本 fork 由 cft/garmin 流水线每日 3 次同步（08:30 / 13:30 / 22:30）
- **隐私安全** 🔒 - 数据存储在自己的 GitHub 仓库，完全掌控
- **移动端优化** 📱 - 完美适配手机端，随时随地查看数据

## 技术方案

```
步骤 1: 数据同步（每日自动）
┌─────────────────┐  ┌─────────────────┐
│  Garmin 国际区   │  │    Strava      │
│   运动数据       │  │   运动数据      │
│                 │  │                 │
└────────┬────────┘  └────────┬────────┘
         │ FIT 文件            │ API + GPX
         │                    │
         └──────────┬─────────┘
                    ▼
            ┌───────────────┐
            │ GitHub Actions│
            │ ・下载数据     │
            │ ・解析处理     │
            │ ・计算 VDOT    │
            └──────┬────────┘
                   │
步骤 2: 数据存储    │ 写入并提交
┌─────────────────┐│
│   GitHub 仓库    ││
│                 │◄┘
│ ・代码文件        │
│ ・SQLite 数据库   │
└────────┬────────┘
         │
         │ 自动部署
         ▼
步骤 3: 应用部署
┌─────────────────┐
│     Vercel      │
│  ・Next.js 应用  │
│  ・API Routes   │
│  ・SQLite 读取   │
└────────┬────────┘
         │
         │ HTTPS
         ▼
步骤 4: 用户访问
┌─────────────────┐
│   用户浏览器     │
│  ・查看数据      │
│  ・分析图表      │
└─────────────────┘

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
核心优势

✓ 双数据源     支持 Garmin FIT 文件和 Strava API 双渠道导入
✓ 完全免费     数据库文件随代码提交，无需购买云数据库 (本 fork 已改为本地备份)
✓ 数据安全     SQLite 文件存在自己的 GitHub 仓库
✓ 自动同步     上游 GitHub Actions 每 8 小时 (本 fork 由 cft/garmin 流水线每日 3 次同步)
✓ 全球加速     Vercel CDN 全球节点，响应 <100ms
✓ 版本管理     数据库支持 Git 版本控制，永不丢失
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
```

### 技术栈

- **数据同步**: Node.js + Garmin Connect API / Strava API
- **数据解析**: FIT SDK (Garmin) / GPX + Streams API (Strava)
- **数据存储**: SQLite (离线数据库，随代码部署)
- **Web 框架**: Next.js 16 (App Router + API Routes)
- **数据可视化**: ECharts (跑力趋势、心率区间、配速分析)
- **自动化**: 上游 GitHub Actions（每 8 小时同步 + 自动部署）；本 fork 由 cft/garmin cron 每日 3 次直写 DB
- **部署平台**: Vercel (零配置，全球 CDN)

## 快速开始

### 前置要求

- Node.js 18+
- Garmin 账号（**国际区或国区均可**）**或** Strava 账号
- GitHub 账号
- Vercel 账号 (可选，用于部署)

### 1. Fork 并克隆你的仓库

请先 [Fork 本仓库](https://github.com/xuandao/pbRun) 到你的 GitHub 账号，然后克隆**你 Fork 后的仓库**（不要直接 clone 上游仓库）：

```bash
# 将 YOUR_USERNAME 替换为你的 GitHub 用户名
git clone git@github.com:YOUR_USERNAME/pbRun.git
cd pbRun
npm install
```

> **macOS 用户**：若 `npm install` 时 better-sqlite3 编译报错（如 `climits file not found`），请先设置 SDK 路径再安装：
> ```bash
> SDKROOT=$(xcrun --sdk macosx --show-sdk-path) npm install
> ```

### 2. 选择并配置数据源

支持 **Garmin** 或 **Strava** 作为数据源，选择其一配置即可：

#### 方案 A: Garmin 数据源（推荐 Garmin 手表用户）

Garmin 数据源支持三种获取方式，按账号区域选择：

**A1. 国际区 API（原方案，需国际区账号）**

运行脚本获取 Token（需要输入 Garmin 账号密码）：

```bash
python3 scripts/garmin/get_garmin_token.py
# 按提示输入邮箱和密码
```

将输出的 **GARMIN_SECRET_STRING** 填入 `.env` 文件。

**A2. 国区本地目录（国区推荐，离线可用）**

若已有 cft/garmin 管线导出的 FIT 目录（`fit/*.fit` + `activities.json`），直接指向它即可，无需 API/Token：

```bash
# .env
GARMIN_SOURCE=local
GARMIN_CN_EXPORT_DIR=../cft/garmin/export/fit   # cft/garmin/cn_export.py 的导出目录
```

```bash
npm run sync:garmin:cn      # 增量同步（跳过已入库）
npm run init:cn             # 首次全量初始化
```

**A3. 国区 CDP 直连（国区，在线下载）**

应急直连 u2 本机 **`127.0.0.1:9994`** 的既有 snap Chromium 中已登录 Garmin 页签，实时拉取活动列表与 FIT 文件。它只用 Node >= 22 原生 `fetch`/`WebSocket`，不是 Playwright；旧 sxf `9995` 反向隧道已退役，不再是默认值。

```bash
# .env（仅手工应急；不用于生产 cron 或 E2E）
GARMIN_SOURCE=cdp
GARMIN_CN_CDP=http://127.0.0.1:9994    # 显式覆盖优先于内置默认；端点仍是同一回环地址
```

> **生产实际使用上面的 `local`**：cft/garmin 负责 CDP 取数与导出，pbRun 只导入 FIT。应急 `cdp` 仅接受已有 `connect.garmin.cn` / `sso.garmin.cn` 页签，找不到就失败，不会接管其他服务的标签。会话失效时由 cft 每日同步自愈；手工可在 u2 运行 `python3.12 ~/project/cft/garmin/ws_login.py http://127.0.0.1:9994 cn`，不要把 E2E 指向共享浏览器。
#### 方案 B: Strava 数据源（推荐 Strava 用户）

**Step 1: 创建 Strava OAuth 应用**

1. 访问 [Strava API Settings](https://www.strava.com/settings/api)
2. 创建应用，获取 `Client ID` 和 `Client Secret`

**Step 2: 运行授权脚本**

```bash
npm run auth:strava
```

按提示完成 OAuth 授权，将输出的 **Refresh Token** 填入 `.env` 文件。

> **Strava 数据源特点**:
> - 通过 Strava API 获取活动数据
> - 支持 GPX 轨迹文件下载
> - 自动同步心率、配速、步频等数据

### 3. 配置环境变量

在项目根目录创建 `.env` 文件（可参照 `.env.example`），根据你的数据源配置：

```bash
# ===== Garmin 数据源 (三选一, 不设 GARMIN_SOURCE 则自动探测) =====
# A1 国际区 API:
GARMIN_SECRET_STRING="your_garmin_token_here"
# A2 国区本地目录:
# GARMIN_SOURCE=local
# GARMIN_CN_EXPORT_DIR=../cft/garmin/export/fit
# A3 国区 CDP 应急直连（日常请用 A2 local）:
# GARMIN_SOURCE=cdp
# GARMIN_CN_CDP=http://127.0.0.1:9994

# 或 Strava 认证（方案 B 使用）
STRAVA_CLIENT_ID=your_strava_client_id
STRAVA_CLIENT_SECRET=your_strava_client_secret
STRAVA_REFRESH_TOKEN=your_strava_refresh_token

# 个人心率参数 (用于计算心率区间和 VDOT)
MAX_HR=190        # 最大心率
RESTING_HR=55     # 静息心率
```

### 4. 初始化数据

根据你选择的数据源执行对应命令：

**Garmin 数据源**

```bash
# 国际区 API: 一键同步所有历史数据
npm run init:data

# 国区本地目录: 全量初始化（推荐国区用户）
npm run init:cn

# 国区 CDP 直连: 全量初始化
npm run init:cn:cdp

# 或者手动测试同步最近 5 条记录
node scripts/garmin/sync.js --limit 5

# 指定数据源 / 目录 (CLI 覆盖 .env)
node scripts/garmin/sync.js --source local --fit-dir /path/to/export/fit
node scripts/garmin/sync.js --source cdp --cdp http://127.0.0.1:9994
```

**Strava 数据源**

```bash
# 同步最近 30 天跑步活动（默认）
npm run sync:strava

# 同步最近 5 次活动
node scripts/strava/sync.js --limit 5

# 同步指定日期范围的活动
node scripts/strava/sync.js --after 2024-01-01 --before 2024-12-31
```

### 5. 启动开发服务器

```bash
npm run dev
# 访问 http://localhost:3000
```

## 部署到 Vercel

详细部署指南请参考 [部署文档](docs/deployment.md)

### 快速部署步骤

1. **Fork 本仓库** 到你的 GitHub 账号（[点击 Fork](https://github.com/xuandao/pbRun)）。后续操作都在你 Fork 的仓库中进行，不要直接在上游仓库改配置。

2. **配置 GitHub Secrets**
   - 进入仓库 Settings > Secrets > Actions
   - 添加以下 Secrets（根据你的数据源选择配置）：

   | Secret | 说明 | 获取方式 |
   |--------|------|---------|
   | **Garmin 相关** |||
   | `GARMIN_SECRET_STRING` | Garmin 认证 Token | 运行 `python3 scripts/garmin/get_garmin_token.py` |
   | **Strava 相关** |||
   | `STRAVA_CLIENT_ID` | Strava App Client ID | [Strava API Settings](https://www.strava.com/settings/api) |
   | `STRAVA_CLIENT_SECRET` | Strava App Client Secret | 同上 |
   | `STRAVA_REFRESH_TOKEN` | Strava Refresh Token | 运行 `npm run auth:strava` |
   | **通用配置** |||
   | `MAX_HR` | 最大心率（可选）| 个人心率数据 |
   | `RESTING_HR` | 静息心率（可选）| 个人心率数据 |

3. **配置默认数据源（可选）**
   
   编辑 `.github/workflows/sync_running_data.yml` 修改默认数据源：
   ```yaml
   env:
     # 默认同步源 (push 和定时触发时使用)
     DEFAULT_SYNC_SOURCE: 'strava'  # 改为 'garmin' 或 'strava'
   ```

4. **连接 Vercel**
   - 登录 [Vercel](https://vercel.com)
   - 导入你 Fork 的仓库
   - 自动检测 Next.js 项目，一键部署

5. **启动自动同步**（上游方案）
   - GitHub Actions 每 8 小时自动运行（`0 */8 * * *`）
   - 需先配置 `STRAVA_*` 或 `GARMIN_SECRET_STRING` secrets，否则 `preflight` 会跳过同步作业
   - 支持手动触发并选择数据源（Garmin 或 Strava）
   - 同步数据后自动提交到仓库（本 fork 已把 DB 移出 git，改为本地 gzip 备份）
   - Vercel 检测到数据库更新后自动重新部署

> **本 fork 实况**：数据由 cft/garmin `sync_cn_daily.sh` 每日 08:30 / 13:30 / 22:30 直接写
> `app/data/activities.db`，不经过 Actions。见 [数据同步说明](docs/data-sync.md)。

## 主题与可视化约定 (2026-10-25)

- **三档主题**: 页眉右侧按钮循环 `跟随系统 → 亮色 → 暗色`, 落 `localStorage.pbrun.theme`;
  `layout.tsx` 的内联脚本在首屏前落地显式档 (免闪色), `auto` 刻意不写 `data-theme`
  交给 CSS 的 `prefers-color-scheme`。状态用 `data-theme-mode` + `useSyncExternalStore`
  读取 (无 effect-setState, 不会水合错位); ECharts 由 `useEchart` 监听 `data-theme` 自动重建。
- **色阶单一真源**: 年度热力图的图例与 ECharts `visualMap` 都从 `HEAT_BANDS`
  (`--seq-1..5`) 取色 —— 旧版图例手写 4 色、图表 5 档, 按图例读色会得到错误量级。
- **语义色**: 心率区间"超标"用 `crit`、"不足"用 `warn` (旧实现两个分支同色);
  轴标签用 `--fg-muted` 同值 (`#6f6d66` / `#96948d`, AA)。
- **路线图起点/终点**: 起点绿色圆点、终点**红色方块** (颜色+形状双区分, 不只靠色相),
  容器内固定图例; 地图 `role="application"` (可交互, 不是静态图片) 且可 Tab 聚焦。

## 功能特性

- ✅ **多数据源** - 支持 Garmin (国际区 API / 国区 CDP / 国区本地目录) 和 Strava API 导入
- ✅ **仪表盘首页** - 当前跑力 VDOT、5K/10K/半马/全马预测完赛时间、训练状态 (CTL/ATL/TSB)、年度里程热力图
- ✅ **路线地图** - 从 FIT 文件提取 GPS 轨迹, 离线 SVG 路线图 (含海拔剖面、起终点、鼠标定位)
- ✅ **活动列表** - 查看所有跑步记录，支持按月份筛选
- ✅ **活动详情** - 详细的配速、心率、海拔数据和分段信息
- ✅ **统计分析** - 月度/年度里程、跑量、个人记录
- ✅ **跑力分析** - VDOT 趋势图，追踪训练效果
- ✅ **训练负荷** - Banister EWMA 模型 (CTL/ATL/TSB) + ACWR 急慢性负荷比
- ✅ **心率区间** - 分析有氧/无氧训练占比
- ✅ **配速分布** - 识别舒适配速区间
- ✅ **训练建议** - 基于 Daniels 训练法的配速建议
- ✅ **AI 教练分析** - 活动详情页的**对话式**世界顶级 AI 教练：结合【跑者画像】
  （生涯跑量、个人纪录、跑力 VDOT 走势、近期跑量、**周环比**、**近 28 天强度分布**、
  **配速趋势**、疲劳度 TSB、跑步习惯）、本次活动数据，以及【本次表现与可比样本】
  （**同位置跨名称：起点通道 GPS + 网格通道 geohash 签名，再经 DTW 形状精判**、
  **同路线/同名 + 同起点校验**、**按距离分档的同距离**、
  **同类训练**的配速排名/组均/组最佳/心率差 + **温度/爬升/同温档环境可比性** +
  **Minetti 等价平路配速** + **逐秒温度漂移** + 分段角色/主课漂移/心率区间/逐秒解耦），
  按 6 大分析框架生成结构化专业解读。
  **单次分析以横向可比为主，长期趋势仅作背景**。支持**多轮追问**与
  **智能追问建议**（一键发起上下文相关问题）。支持 SSE 流式、思考过程折叠、
  停止/继续、复制/重生成（更精炼/更深入）、👍👎、固定白名单的模型选择（11 项，
  与**本机 opencode 的 freellm provider 逐项一致**；默认 DeepSeek Flash (QD)，
  另含 DeepSeek / GLM / MiniMax / Qwen / MiMo / Step / Space Bunny 各渠道）。调用本机 freellm 网关，主模型 90s 首字节看门狗 +
  限流/故障自动回退 `auto`。凭证见 `.env` 的 `FREELLMAPI_KEY`，故障排查见
  `docs/faq.md#11`。活动列表/仪表盘每张卡片均提供 AI 复盘入口（详情页锚点 `#ai-coach`）。

  <details>
  <summary>模型白名单（11 项，与 <code>~/.config/opencode/opencode.jsonc</code> 的 freellm provider 逐项一致）</summary>

| 模型 id | 显示名 | 分组 | 思考 | 下发 effort |
|---|---|---|---|---|
| `deepseek-flash-qd` | DeepSeek Flash (QD) | DeepSeek | 🧠 | 是 |
| `deepseek-v4.1-flash-trae` | DeepSeek V4.1 Flash (Trae) | DeepSeek | 🧠 | 是 |
| `deepseek-v4.1-flash-wb` | DeepSeek V4.1 Flash (WB) | DeepSeek | — | 否 |
| `glm-5.3-flash-qd` | GLM 5.3 Flash (QD) | GLM | 🧠 | 是 |
| `glm-5.3-flash-trae` | GLM 5.3 Flash (Trae) | GLM | 🧠 | 否 |
| `mimo-v2.6-flash-trae` | MiMo V2.6 Flash (Trae) | MiMo | 🧠 | 是 |
| `minimax-m3.1-flash-qd` | MiniMax M3.1 (QD) | MiniMax | — | 否 |
| `minimax-m3.1-flash-trae` | MiniMax M3.1 (Trae) | MiniMax | 🧠 | 否 |
| `qwen3.8-flash-qd` | Qwen3.8 Flash (QD) | Qwen | 🧠 | 否 |
| `space-bunny-wb` | Space Bunny (WB) | Space Bunny | — | 否 |
| `step-5-preview-wb` | Step 5 Preview (WB) | Step | — | 否 |

  列表顺序即下拉顺序；`thinking` 决定 🧠 标注，`下发 effort` 决定是否给该模型发送
  `reasoning_effort: low`（逐模型实测，见 `app/lib/model-curation.ts` 文件头）。
  2026-11-05 剔除 4 个已从网关目录消失的模型（`deepseek/deepseek-v4-flash-juzi` /
  `glm-5.3-flash-wb` / `hy3-wb` / `z.ai/glm-5.2-juzi`），旧选择会被服务端清洗回默认模型。
  </details>
- ✅ **训练洞察（动态）** - 独立「洞察」菜单：所有指标**请求时实时计算、无缓存表**，随数据同步自动更新。包含
  **跑力 VDOT 趋势**（线性拟合 + 平台期判定）、**训练负荷与周期**（ACWR 急慢性比 + 强度分布 + 周期化周 CTL/ATL/TSB）、
  **有氧效率**（长跑逐秒解耦 Pa:HR 漂移）、**跑姿技术趋势**（步频/触地/垂直比）、**配速-心率回归模型**（反推阈值配速），
  以及**训练类别对比**（阈值/间歇/长距离/节奏/VO₂max/轻松，时长加权 + 有氧效率）、**气温影响对比**（分档心率/配速/效率）、
  **常跑路线对比**（路线指纹聚合 + 配速趋势 + 最佳）、**周期化分析**。所有结论由 `findings` 引擎动态生成（严重度分级 + 可执行建议）
- ✅ **全局 AI 综合教练** - 首页/洞察页/分析页/统计页的**对话式**综合教练：把【跑者画像】+【所选区间的全局洞察指标】（跑力/负荷/结构/类别/气温/路线/解耦）
  整体喂给世界顶级教练框架，并加入**当前区间 vs 上一等长区间**的跑量/配速/跑力/负荷环比，
  给出区间内的能力演进、训练结构评估、优势短板与未来 2-4 周处方 + 3 个月规划。
  区间支持**近一周 / 近一月 / 近三月 / 近半年 / 全部**（统计页按周/月/年/全部自动映射）。
  与活动页 AI 同源（共享 SSE 流解析/模型选择/思考折叠/追问），端点 `POST /api/insight/coach`
- ✅ **活动详情深挖** - 活动详情页新增「深度分析」面板：**分段角色识别**（热身/主课/恢复/冷身）、
  **主课心率漂移**、**心率区间占比**、**逐秒有氧解耦**、**同路线/同距离历史对比**（配速排名 + 差值）

## 项目结构

```
pbRun/
├── app/                    # Next.js 应用
│   ├── api/               # API 路由 (RESTful)
│   ├── list/              # 活动列表页面
│   ├── analysis/          # 数据分析页面
│   ├── insight/           # 训练洞察页面 (动态指标 + 全局 AI 教练)
│   ├── stats/             # 统计页面
│   └── lib/               # 工具库 (数据库、格式化、AI 教练)
│       ├── db.ts                    # SQLite 数据访问
│       ├── insight.ts               # 洞察纯计算 (VDOT趋势/ACWR/解耦/跑姿/配速-HR)
│       ├── insight-compare.ts       # 洞察对比 (类别/气温/路线/周期化)
│       ├── insight-service.ts       # 洞察编排 (DB → 计算 → 响应)
│       ├── insight-coach.ts         # 洞察指标 → LLM 上下文文本块
│       ├── activity-insight.ts      # 活动深挖计算 (分段角色/漂移/同路线)
│       ├── activity-insight-service.ts # 活动深挖编排
│       ├── activity-coach-context.ts # 单次活动 AI 可比样本格式化 (纯函数)
│       ├── activity-coach-context-service.ts # 同路线/±10%同距离/同类取数编排
│       ├── llm.ts                   # AI prompt/请求体/全局教练消息/模型策展接入
│       ├── runner-profile.ts        # 跑者画像 (个人基础数据)
│       ├── model-curation.ts        # 模型清单 (固定白名单 11 项, 与 opencode freellm 对齐)
│       └── components/ai/           # AI 对话 UI (活动分析/全局教练/思考块/模型选择/SSE 解析)
├── scripts/               # 数据同步脚本
│   ├── common/            # 通用模块
│   │   ├── db-manager.js  # 数据库操作
│   │   ├── vdot-calculator.js # VDOT 计算
│   │   └── utils.js       # 工具函数
│   ├── garmin/            # Garmin 数据源
│   │   ├── sync.js        # 同步脚本 (统一数据源入口)
│   │   ├── client.js      # 国际区 API 客户端 (OAuth)
│   │   ├── fit-parser.js  # FIT 文件解析
│   │   ├── get_garmin_token.py # Token 获取 (国际区)
│   │   └── sources/       # 数据源抽象层
│   │       ├── base.js            # 契约 + ZIP 解压工具
│   │       ├── api-source.js      # 国际区 API 源
│   │       ├── local-dir-source.js # 国区本地目录源
│   │       ├── cdp-source.js      # 国区 CDP 直连源 (零依赖)
│   │       └── index.js           # 工厂 + 自动探测
│   └── strava/            # Strava 数据源
│       ├── sync.js        # Strava 同步脚本
│       ├── fetcher.py     # Strava API 数据拉取
│       ├── oauth_helper.py # OAuth 授权助手
│       └── gpx_generator.py # GPX 轨迹生成
├── mcp-server/            # MCP Server (AI 客户端接入, 19 tools)
│   ├── index.ts           # 入口 (stdio 传输)
│   ├── tools.ts           # 21 个 tool 定义与 handler
│   ├── analysis.ts        # 纯逻辑 (降采样/ACWR/跨期对比, 可单测)
│   └── README.md          # 配置与数据完整性契约
├── deploy/                # 本机部署 (systemd 单元等)
├── tests/                 # 单元/集成测试 (Jest + Playwright)
│   ├── unit/              # 单元测试
│   └── integration/       # 集成测试
├── .github/workflows/     # GitHub Actions
│   ├── test.yml               # 质量门禁: tsc + eslint + jest + build (2026-09-15 新增)
│   └── sync_running_data.yml  # 上游通用数据同步工作流 (本 fork 由 cft/garmin 流水线同步)
├── app/data/              # SQLite 数据库 (已移出 git, 本地备份)
│   └── activities.db
└── docs/                  # 文档
    ├── deployment.md      # 部署指南
    ├── data-sync.md       # 数据同步说明
    ├── api-reference.md   # API 接口文档
    ├── mcp-design.md      # MCP Server 设计
    ├── faq.md             # 常见问题
    └── ...
```

## API 接口

| 端点 | 说明 | 参数 |
|------|------|------|
| `GET /api/activities` | 获取活动列表 | `page`, `limit`, `type`, `startDate`, `endDate` |
| `GET /api/activities/[id]` | 获取活动详情 | - |
| `GET /api/activities/[id]/laps` | 获取分段数据 | - |
| `GET /api/activities/[id]/records` | 获取逐条记录（趋势图数据源） | - |
| `GET /api/activities/months` | 获取月度汇总 | `limit`, `offset` |
| `GET /api/stats` | 获取统计汇总 | `period` (week/month/year/total) |
| `GET /api/stats/personal-records` | 获取个人最佳成绩 | `period` (week/month/year/total/6months) |
| `GET /api/vdot` | 获取 VDOT 历史 | `limit` |
| `GET /api/analysis/hr-zones` | 心率区间分析 | `startDate`, `endDate`, `groupBy` |
| `GET /api/analysis/pace-zones` | 配速区间分析 | `startDate`, `endDate`, `vdot` |
| `GET /api/analysis/power-zones` | 功率区间分析 (%FTP 五区, 按各活动自身 FTP 归区) | `startDate`, `endDate` |
| `GET /api/analysis/vdot-trend` | 跑力趋势 | `startDate`, `endDate`, `groupBy` |
| `GET /api/insight` | 训练洞察 (动态: VDOT趋势/负荷/解耦/跑姿/配速-HR/类别/气温/路线/周期化) | `days` (7/30/90/180/365/0=全部) 或 `startDate`+`endDate` |
| `POST /api/insight/coach` | 全局 AI 综合教练/追问 (SSE 流式, 含模型回退头) | body: `{model?, question?, history?, days?}` |
| `GET /api/activities/[id]/insight` | 活动详情深挖 (分段角色/漂移/区间/解耦/同路线对比) | - |
| `POST /api/activities/[id]/analysis` | AI 教练分析/追问 (SSE 流式, 含模型回退头; 自动注入同路线/同距离/同类可比样本) | body: `{model?, question?, history?}` |
| `GET /api/llm/models` | 可用 LLM 模型列表 (固定白名单, 默认项标 `recommended`) | - |
| `GET /api/health` | 存活/就绪探针(2026-09-15 新增) | `deep=1` 校验 DB 可读 |

完整 API 文档: [docs/api-reference.md](docs/api-reference.md)

## 文档

- [功能接口总览](docs/features.md) - 按功能/接口组织的矩阵、AI 上下文契约与待办
- [部署指南](docs/deployment.md) - Vercel 部署和 GitHub Actions 配置
- [运维手册](docs/ops.md) - 服务器部署的服务管理、构建陷阱、磁盘清理与备份
- [浏览器依赖与运行边界](docs/browser-runtime.md) - 生产无浏览器运行、Garmin 应急 CDP 边界、E2E 按需安装与缓存回收实绩
- [数据同步说明](docs/data-sync.md) - Garmin 和 Strava 数据同步原理和配置
- [Strava 集成设计](docs/strava-integration-design.md) - Strava 数据源集成设计方案
- [API 参考](docs/api-reference.md) - 完整的 API 接口文档
- [VDOT 计算说明](docs/vdot-calculation.md) - 跑力计算公式和原理
- [MCP Server 说明](mcp-server/README.md) - AI 客户端接入的 MCP 服务 (21 个 tools)
- [Garmin Coach 计划 skill](docs/garmin-coach-skill.md) - 读取 Garmin 自适应计划 + P1 处方合并
- [常见问题](docs/faq.md) - 常见问题解答

## 贡献

欢迎提交 Issue 和 Pull Request！

### 开发指南

请先 [Fork 本仓库](https://github.com/xuandao/pbRun)，再克隆**你 Fork 的仓库**到本地：

```bash
# 将 YOUR_USERNAME 替换为你的 GitHub 用户名
git clone git@github.com:YOUR_USERNAME/pbRun.git
cd pbRun

# 安装依赖（macOS 若遇 better-sqlite3 编译错误，改用：SDKROOT=$(xcrun --sdk macosx --show-sdk-path) npm install）
npm install

# 安装 Python 依赖（用于 Strava 同步和 Garmin Token 获取）
pip3 install stravalib gpxpy requests garminconnect

# 启动开发服务器
npm run dev

# 运行测试
npm test

# 运行数据验证
node scripts/garmin/validate-data.js
```

## 开源协议

[MIT License](LICENSE)

---

## Star History

如果这个项目对你有帮助，请给一个 ⭐️ Star！

## 致谢

- [yihong0618/running_page](https://github.com/yihong0618/running_page) - 本项目实现参考该开源项目（Make your own running home page）
- [Jack Daniels' Running Formula](https://www.amazon.com/Daniels-Running-Formula-Jack-Tupper/dp/1450431836) - VDOT 理论基础
- [Garmin Connect](https://connect.garmin.com/) - Garmin 数据源
- [Strava](https://www.strava.com/) - Strava 数据源
- [Next.js](https://nextjs.org/) - Web 框架
- [Vercel](https://vercel.com/) - 部署平台

---

## 本机部署 (fork 定制: u2, systemd, 端口 3996)

> 上游为通用部署文档; 本 fork 在 u2 (Oracle Cloud ARM, Ubuntu 20.04) 上以 systemd 常驻部署,
> 数据源为佳明国区 (garmin.cn), 同步由 cft/garmin 流水线完成 (每日 08:30/13:30/22:30)。

### 服务单元

`deploy/pbRun.service` (user 级, 开机自启):

```bash
cp deploy/pbRun.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now pbRun.service
# 依赖 loginctl enable-linger ubuntu (已启用)
```

- 端口: **3996**, 仅监听 127.0.0.1 (不暴露公网)
- 访问: 经 u2 的 Nginx 门户反代 `http://hostip/pbrun/` (Basic Auth 保护)
- basePath: `/pbrun` (next.config.ts); next/link 自动加前缀, 手写 fetch 需手动拼 (见 ListClient/zone 页面)
- 数据同步: cft/garmin `sync_cn_daily.sh` 直接写 `app/data/activities.db` (SSR 页面 force-dynamic, 同步后即刻可见, 无需 rebuild)
- DB 不入 git: 超 GitHub 100MB 限制, 本地 gzip 备份 `app/data/.backups/` (14 份)
- 运行依赖边界: `next start` 不加载 Playwright；浏览器仅 E2E/截图手工工具使用，CI 临时安装，u2 本地缓存已按 [浏览器依赖与运行边界](docs/browser-runtime.md) 回收

### 更新部署 (改代码后)

```bash
cd ~/project/pbRun && git pull && npm ci && npx next build && systemctl --user restart pbRun.service
```

`npm ci` 与生产构建**不下载 Playwright 浏览器**；只有显式执行 E2E 安装或测试时才需要引擎缓存。Garmin 日常供数、应急 CDP 与本地 E2E 的边界见 [浏览器依赖与运行边界](docs/browser-runtime.md)。
