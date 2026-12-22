# 运维手册（本机生产环境）

面向**自有服务器部署**（systemd + Nginx）场景：服务管理、构建陷阱、磁盘清理、数据备份与异地副本。
如果你部署到 Vercel，请看 [部署指南](deployment.md)。

## 目录

- [架构速览](#架构速览)
- [构建陷阱](#构建陷阱)
- [磁盘清理白名单](#磁盘清理白名单)
- [数据库备份与恢复](#数据库备份与恢复)
- [异地副本（OCI 对象存储）](#异地副本oci-对象存储)
- [故障速查](#故障速查)

---

## 架构速览

| 组件 | 说明 |
|------|------|
| 服务 | `pbRun.service`（systemd **user** 单元）：`next start -p 3996 -H 127.0.0.1`；生产不启动/不加载 Playwright，见 [浏览器依赖与运行边界](browser-runtime.md) |
| 访问 | Nginx 门户 `/pbrun/` → `127.0.0.1:3996`（仅本机监听，不暴露公网） |
| 数据库 | `app/data/activities.db`；`app/data` 是指向块存储 `/mnt/oci-block/pbrun-data` 的**符号链接** |
| 数据同步 | cft cron（每日 08:30 / 13:30 / 22:30）直接写 DB，**不重启服务** |
| MCP | 运行 `mcp-server/dist/`，改源码后须 `npm run build:mcp` 否则跑旧逻辑 |
| hermes skill | `skills/pbrun-coaching/`（**仓库内唯一副本**），由 `~/.hermes/skills/leisure/pbrun-coaching` 软链指向它 |

### hermes skill 的单一来源（2026-11 修复）

`~/.hermes/skills/leisure/pbrun-coaching` **必须是指向本仓库的软链**：

```bash
ls -la ~/.hermes/skills/leisure/pbrun-coaching
# pbrun-coaching -> /home/ubuntu/project/pbRun/skills/pbrun-coaching
```

**为什么**：这个 skill 是三大交付面（Web / MCP / skill）之一，但 2026-11 之前它
只存在于 `~/.hermes` 下，**不在版本控制里、没有任何机器守卫**。实测已漂移出四处
错误，全部会直接污染 AI 给出的训练建议：

| 断言 | 曾写 | 真实情况 | 后果 |
|------|------|---------|------|
| HRV 阈值 | `>100ms` 恢复好 / `<60ms` 需减载 | `>100` 命中 **0/20**、`<60` 命中 **20/20**（当时 20 条；现 38 条为 0/38 与 38/38） | 每次活动都被判「需减载」 |
| 区间数组 | `[低于Z1, Z1..Z5]` 6 项 | **5 项，索引 0 = Z1** | 区间占比整体错位一格 |
| Z3/Z4 边界 | `~85-90%` / `~90-95%` maxHR | `Z3 <87%` / `Z4 <93%` | 与页面区间对不上 |
| 力量课平均心率 | `73–129` | **68–129** | 漏掉最低值那条 |

**重建软链**（重装 hermes / 换机后必做）：

```bash
rm -rf ~/.hermes/skills/leisure/pbrun-coaching
ln -s /home/ubuntu/project/pbRun/skills/pbrun-coaching \
      ~/.hermes/skills/leisure/pbrun-coaching
```

**守护**：`tests/unit/docs/skill-doc-contract.test.ts` 把 skill 里的数字断言与
`app/lib/hr-zones.ts`（`HR_ZONE_BOUNDS`）、`app/lib/sport.ts`
（`RUNNING_ACTIVITY_TYPES`）和真实库覆盖率对撞。skill 若被移出仓库，该测试直接
失败（**不允许「文件不在就静默跳过」**）。

### 日常命令

```bash
# 非登录 shell（脚本/远程会话）下 systemctl --user 需要显式 runtime 目录
export XDG_RUNTIME_DIR=/run/user/$(id -u)

systemctl --user status pbRun            # 服务状态
journalctl --user -u pbRun -f            # 跟踪日志
bash scripts/deploy-prod.sh              # 部署：pull + 依赖检查 + 停服 + build + 起服 + 健康检查
bash scripts/deploy-prod.sh --verify     # 仅健康检查（首页 200 + 主 CSS 200）
curl -fsS http://127.0.0.1:3996/pbrun     # 首页应为 200
```

---

## 构建陷阱

### 1. `app/data` 是越界软链，Turbopack 拒绝构建

```
Symlink app/data/activities.db is invalid, it points out of the filesystem root
```

`app/data` → `/mnt/oci-block/pbrun-data` 跨出了项目根，Turbopack 会 panic。
`scripts/deploy-prod.sh` 已处理（构建前把软链换成真实空目录、构建后恢复，
且恢复失败会拒绝启动服务）。**手动构建须复用该脚本**，详见
[部署指南 §5](deployment.md)。

### 2. 构建/下载进程输出 `Killed`：cgroup 内存上限（不是整机内存不足）

**现象**：`next build` 跑到一半打印 `Killed`（退出码 137），或 `oci os object get`
下载 GB 级对象时进程消失；此时 `free -h` 显示内存还很充裕。

**根因**：进程所在的 systemd 单元 cgroup 有硬上限。本机 `opencode.service` 的
`memory.limit_in_bytes = 1572864000`（1.5 GiB），Turbopack 构建一超就在**该 cgroup 内**
被 OOM kill，整机 OOM killer 根本不会介入。

**诊断**：

```bash
cat /proc/self/cgroup                    # 当前 shell 属于哪个 cgroup
journalctl -k --since "2 hours ago" | grep -i oom
# 关键行: oom_memcg=/system.slice/opencode.service
#         Memory cgroup out of memory: Killed process ... (node)
```

**解法**：把重活甩进临时 scope（落在 `user.slice`，无内存上限）：

```bash
systemd-run --user --scope -- bash scripts/deploy-prod.sh
# 后台跑并留日志
setsid nohup systemd-run --user --scope -- bash scripts/deploy-prod.sh \
  > /tmp/deploy.log 2>&1 < /dev/null &
```

> `scripts/deploy-prod.sh` 已内置此防护：构建步骤自动经
> `systemd-run --user --scope`（`MemoryMax` 默认 8G，可用 `PB_BUILD_SCOPE_MEM`
> 覆盖）落到 `user.slice`，仅在用户 systemd 不可用时才回退直接构建并告警。
> 手动跑其他重活（如 `oci` 大对象上传下载）时仍需自行套 scope。

> 判别要点：日志里出现 `oom_memcg=<某个单元>` 就是 cgroup 限额问题——
> 跟整机 OOM（`dmesg` 里无 `oom_memcg` 或指向 `/`）是两回事，加内存条/清缓存都救不了，
> 必须换 cgroup 跑。

### 2.1 换 cgroup 之后仍失败：Turbopack 的 PostCSS worker 超时（2 核机器）

把构建挪进 `user.slice` 解决了 memcg OOM，但本机只有 **2 核**。Turbopack 给
PostCSS/Tailwind worker 的是**固定 wall-clock deadline**，冷缓存构建会撞上：

```
Error [TurbopackInternalError]: Failed to write app endpoint /page
  - app/globals.css [app-client] (css)
  - failed to receive message / reading packet length
  - timeout while receiving message from process / deadline has elapsed
```

这**不是代码错误**（同一提交在 4 核 CI 上 `npm run build` 通过），而是构建工具的
超时与 CPU 核数耦合。`scripts/deploy-prod.sh` 的处理：

1. 先用 Turbopack（默认，快）；
2. 失败则 **`rm -rf .next` 清掉半成品**，再用 `next build --webpack` 重试 ——
   webpack 没有这个 deadline。半成品必须清：残缺 `.next` 会让 `next start`
   静默 500（与 2026-10-26 生产事故同一形态）。
3. 想直接跳过 Turbopack：`PB_BUILD_WEBPACK=1 bash scripts/deploy-prod.sh`。

> **本机（2 核）建议直接设 `PB_BUILD_WEBPACK=1`**：实测 Turbopack 在这台机器上
> **每次都超时**（冷缓存 100% 复现，已连续 6 次），先失败一次再回退等于每次白等
> 1–2 分钟。CI 是 4 核，`npm run build` 走 Turbopack 正常，不需要改。
> `scripts/testing/e2e-build.sh` 已内置同一套防护（scope + webpack 回退），
> 本机跑 `npm run test:e2e` 同样建议 `PB_BUILD_WEBPACK=1`。清理过浏览器缓存的 u2 须先按 [浏览器依赖与运行边界](browser-runtime.md) **显式** `npm run e2e:install`（只装 Chromium）或 `npx playwright install chromium firefox webkit`；测试不会自动下载，CI 仍在临时 runner 安装三引擎。

### 2.2 两类“校验器本身写错”的部署陷阱

| 陷阱 | 表现 | 根因 |
|------|------|------|
| `XDG_RUNTIME_DIR` 未导出 | `systemctl --user stop/start` 报 `Failed to connect to bus`，构建成功但**服务没重启** | 自动化环境（cron / CI / 非登录 shell）里该变量为空；旧脚本只在构建函数内部局部 export。现统一在脚本入口 export |
| 健康检查写死 Turbopack 的产物路径 | 构建成功、页面 200，校验却报「页面未输出 CSS 引用」 | 校验 grep 的是 `/pbrun/_next/static/chunks/*.css`；webpack 把 CSS 放在 `/pbrun/_next/static/css/*.css`。校验器与被测实现耦合 → 回退 webpack 后**永远失败**。现匹配任意 `/pbrun/_next/*.css`，两种构建工具都成立 |

> 与 `docs/features.md` §4.3.4「校验器必须真的能失败」是同一族纪律的反面：
> 校验器不能**永远失败**，也不能与被测实现的内部布局耦合。


---

### 3. 部署的四个硬边界（失败也不能让站点下线）

2026-10-29：一次构建被 kill 的部署让服务停了 **17 小时 48 分**，且脚本留下的
`app/data.link.bak` 让站点看门狗全程静默。之后 `scripts/deploy-prod.sh` 补成：

| 边界 | 实现 | 为什么 |
|------|------|--------|
| 互斥 | `flock -n .deploy.lock`（停服前拿锁） | 两个会话同时部署会互相 `mv .next/.next.prev`，把半成品当成「上一版」备份 |
| 残留哨兵 | 持锁后若 `app/data.link.bak` 存在则先恢复 `app/data` | 被 SIGKILL 的部署留下哨兵，下次部署会把新软链覆盖上去 |
| 哨兵时间戳 | `stash_data_link` 里 `touch -h` | `mv` 不更新 mtime（软链 mtime = 创建时刻），不打戳会让看门狗的年龄判据永远显示几十天前 |
| 全窗口兜底 | 停服后立即 `trap deploy_guard EXIT` | 旧实现只在构建失败分支兜底；stash / 软链阶段失败会让服务一直停着 |

看门狗侧（cft `base/monitor/site-watchdog.sh`）对应：哨兵存在 > 30 分钟视为残留，
恢复正常巡检并留痕；部署进程同理（`etimes` 超过 30 分钟视为卡死）。

---

## 磁盘清理白名单

实测一次完整清理：根分区 **90% → 76%**（可用 4.8G → 11G）。

### 可安全删除（可再生 / 无效）

| 路径 | 实测大小 | 再生方式 |
|------|----------|----------|
| `.next/cache/`（webpack + swc） | 242M | 下次 `next build` 自动生成；**不影响运行中的服务** |
| `.next/dev/` | 90M | dev server 未运行即可删，`npm run dev` 重建 |
| `coverage/` | 6.4M | `npm run test:coverage` |
| `/tmp/next-panic-*.log` | ~6K | Next panic 日志，排完障即弃 |
| `~/.npm`（含 `_npx`） | 642M | `npm cache clean --force`；`_npx` 删后下次 npx 重下 |
| `~/.cache/pip` | 1.9G | `pip cache purge` |
| `app/data/.backups/` 旧份 | 347M | 见下文保留策略 |
| `app/data/activities.db.bak.<旧时间戳>` | 37M | 同上 |
| `~/.cache/ms-playwright/<engine>-<revision>/` | 2026-12-22 已回收 1,258.9 MiB | 仅 Playwright 测试/截图缓存，**不是生产运行依赖**；u2 已回收目录，需要本地 E2E 时按 [浏览器依赖与运行边界](browser-runtime.md) 显式重装，勿删 npm/Python 包或 `.links` |

### 不可删除

| 路径 | 原因 |
|------|------|
| `app/data`（软链本体） | 指向真实 DB，删了服务即挂 |
| `.cache/fit/`（~60M / 316 个） | `sync.js`、`backfill-*.js` 直接读它作 FIT 缓存，删了要重新鉴权拉取 |
| `tests/fixtures/activities.db` | CI / e2e 夹具库，删了测试跑不起来 |
| `mcp-server/dist/` | MCP 进程正在运行的产物 |
| `.next/`（除 `cache/`、`dev/` 外） | 生产服务正在使用的构建产物 |

> ⚠️ **判定"无效文件"前先校验**：`u1rescue-20260914.tar.gz.part-*`（3.4G）名字像
> 断掉的分卷，但 `cat 两卷 | gzip -t` 通过、`tar -tzf -` 能列出 198,965 条记录，
> 是**完整有效**的归档；对应的 `/mnt/rescue`、`/mnt/u1rescue` 挂载点已清空，
> 该归档是唯一副本。凭文件名删大文件前，务必先做完整性校验（见下节）。

---

## 数据库备份与恢复

### 1. 每日滚动备份 `app/data/.backups/`

- 形如 `activities-YYYYMMDD-HHMMSS.db.gz`（约 25MB/份），**仅在有新增活动时**由 `sync_cn_daily.sh` 生成
- **脚本保留策略：最近 14 份**（`ls -1t | tail -n +15 | xargs rm`）
- 实测 14 份约 420M；块存储盘 `/mnt/oci-block`（49G 仅用 4%），清它**不省根盘空间**。空间紧张时可手工降到最近 3 份（释放约 347M）

```bash
# 恢复（先停服）
export XDG_RUNTIME_DIR=/run/user/$(id -u)
systemctl --user stop pbRun
gunzip -c app/data/.backups/activities-<timestamp>.db.gz > app/data/activities.db
systemctl --user start pbRun
curl -fsS http://127.0.0.1:3996/pbrun   # 确认 200
```

### 2. 脚本级 `.bak.<ts>`

`init:data` / `backfill-*.js` 等破坏性脚本会**先备份再改写**，回滚命令见
[部署指南 Q8](deployment.md)。

---

## 异地副本（OCI 对象存储）

### 凭证与桶

| 项 | 值 |
|----|----|
| CLI | `~/.local/bin/oci`（`oci-cli` 3.89.0） |
| 配置 | `~/.oci/config`，两个 profile：`flz`（ap-singapore-1）、`cdj`（us-phoenix-1） |
| 私钥 | `~/.ssh/flz.pem`（flz）、`~/.ssh/cdj.pem`（cdj） |
| 命名空间 | `axuk2xcglcwj` |

`flz` profile 下的桶（按存储用量计费，桶本身 $0）：

| 桶 | 内容 | 当前用量 |
|----|------|----------|
| `cft-backup` | ubtu1 整机救援归档 | 3.4G / 2 对象 |
| `garmin-fit-backup` | FIT 原始文件 | 82M / 328 对象 |
| `wlj-data-backup` | 数据导出 | 444M / 1 对象 |

### ubtu1 救援归档（`u1rescue-20260914/`）

- **对象**：`u1rescue-20260914/u1rescue-20260914.tar.gz.part-aa`（2,147,483,648 B）
  与 `...part-ab`（1,386,156,097 B），共 3.4G，创建于 2026-09-14
- **内容**：主机 `ubtu1` 的快照（`/etc/hostname=ubtu1`、`machine-id=1eb31ae6…`，
  与本机 `ubtu2` 不同），含 `/home` `/root` `/etc` `/var` 共 198,965 条记录
- **校验值**：本机 `~/u1rescue-20260914.sha256`
  （`part-aa` = `edb91c1d…4de5317`，`part-ab` = `13f9cfda…ae8754e6`）
  上传后做过全量回读校验，云上副本逐位一致

```bash
OCI=~/.local/bin/oci
for p in aa ab; do
  "$OCI" os object get --profile flz -ns axuk2xcglcwj --bucket-name cft-backup \
    --name "u1rescue-20260914/u1rescue-20260914.tar.gz.part-$p" \
    --file "/home/ubuntu/u1rescue-20260914.tar.gz.part-$p"
done
sha256sum -c ~/u1rescue-20260914.sha256   # 清单即按上述绝对路径记录，可直接校验
cat /home/ubuntu/u1rescue-20260914.tar.gz.part-a{a,b} | tar -xzf - -C /restore/target
```

> ⚠️ GB 级对象的上传/下载必须在 scope 里跑（`oci` 读大对象吃内存，
> 会被 `opencode.service` 的 1.5G 限额杀掉），见 [构建陷阱 §2](#2-构建下载进程输出-killedcgroup-内存上限不是整机内存不足)：
>
> ```bash
> setsid nohup systemd-run --user --scope -- bash upload.sh > /tmp/upload.log 2>&1 &
> ```

### 费用

- 计费只看**存储用量**，新建桶不额外收费（新建 vs 放现有，成本一样）
- Always Free 额度：Standard + Infrequent Access + Archive **合计 20G 免费**
  （付费/试用账户标准层 10G 免费）
- 当前合计约 3.8G → **$0**；超出后约 $0.026/GB/月

---

## 故障速查

| 症状 | 排查方向 |
|------|----------|
| `/pbrun` 返回 401/502 | 401 是门户鉴权；502 说明上游没起 → `systemctl --user status pbRun` |
| 全站无样式 / 布局乱 | 上次构建后未重启服务（内存产物与磁盘不一致）→ `deploy-prod.sh --verify` |
| 构建报 `Symlink ... invalid` | [构建陷阱 §1](#1-appdata-是越界软链turbopack-拒绝构建) |
| 构建/下载输出 `Killed` | [构建陷阱 §2](#2-构建下载进程输出-killedcgroup-内存上限不是整机内存不足) |
| 根分区 90%+ | [磁盘清理白名单](#磁盘清理白名单)；大头通常在 `~/.hermes`、`~/.cache`、`/usr`、`/snap` |
| 页面数据是旧的 | 同步只写 DB、无需重启；确认同步完成 → `/api/health?deep=1`，同步细节见 [数据同步说明](data-sync.md) |
| 改了代码但 MCP 行为没变 | `mcp-server/dist` 未重建 → `npm run build:mcp` |
| 部署报「另一个部署正在进行」 | `flock` 拒绝对并发部署；确认没有真部署再重试（锁随进程退出自动释放，不用手删） |
| 部署中途被 kill 后服务没起来 | 看门狗 ~10 分钟内会推企微；重跑 `deploy-prod.sh` 会自动修复残留哨兵并恢复站点 |

---

返回 [文档中心](README.md)。
