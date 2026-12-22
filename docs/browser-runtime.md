# 浏览器依赖与运行边界

> 本机 u2 的现行口径，2026-12-22 核对并落盘。适用仓库：pbRun（Next.js）及其与 cft/garmin 的供数边界。

## 结论：生产不启动浏览器，Playwright 只服务测试与手工工具

| 层面 | 实际依赖 | 是否属于生产请求/同步路径 |
|------|----------|--------------------------|
| `pbRun.service` | `next start -p 3996 -H 127.0.0.1`，Next.js 16.1.6，Node 服务端读取 SQLite | **不依赖** Playwright/Chromium/Firefox/WebKit |
| Garmin 日常采集 | cft/garmin `sync_cn_daily.sh`：本机 CDP 取数 → FIT → pbRun `sync.js --source local` 写库 | 采集器需要 CDP；pbRun 导入只读 FIT/写 SQLite，不驱动浏览器 |
| pbRun 自带 Garmin CDP 源/健康源 | Node >= 22 原生 `fetch` + `WebSocket`，直接发 CDP JSON-RPC | 不用 Playwright；`cdp` 仅应急，生产 cron 实际走 `local` |
| E2E 回归 | `@playwright/test`，浏览器夹具 + axe + trace/截图 | 仅开发/CI；**不得连接生产共享 Chromium `9994`** |
| `scripts/take-screenshots.js` | `require('playwright')` + `chromium.launch()` | 手工开发工具；回收后需显式安装浏览器才能运行 |

`package.json` 的 `dependencies` 不含 Playwright；`playwright` / `@playwright/test` / `@axe-core/playwright` 在 `devDependencies`，版本由锁文件钉住（Playwright 1.62.0）。**不加载的包不等于没有安装**：u2 的 `node_modules` 与 Python Playwright 包都保留，回收的只是本地引擎二进制。

实测（回收前）`pbRun.service` 的 Node 主进程 `/proc/<pid>/maps` 中 Playwright 条目 **0**、`~/.cache/ms-playwright` 条目 **0**；回收后同一 PID / `NRestarts=0` 仍 active，回环 `/pbrun` 返回 HTTP 200。生产 HTTP 服务没有因删除测试浏览器而重建或重启。

## 国区 Garmin CDP 的现行端点与隔离边界

- Node 数据源默认值、CLI `--cdp` 帮助注释和环境模板统一为 **`http://127.0.0.1:9994`**：u2 本机 snap Chromium（共享服务 `chromium-headed-cdp.service`）。优先级：显式构造参数 / `--cdp` > `GARMIN_CN_CDP` > 默认。已退役的 sxf `9995` 反向隧道不再是源码、脚本或文档示例的默认值。
- 应急源码只复用共享浏览器中**已存在**的 `connect.garmin.cn` / `sso.garmin.cn` page 目标（按 URL hostname 精确白名单），业务页优先；找不到就失败。它不再回退到「第一个任意 page」，避免把 imicom 等服务的标签当成 Garmin 执行脚本；不新建、不关闭浏览器或页签。
- 应急直连仍是共享既有 Garmin 页签的轻量客户端，不等同于 imicom 的原生隔离 `browserContext`，运行中可能导航 SSO 页回流。**日常生产不要为了 pbRun 改回 `--source cdp`**：由 cft 负责登录/导出与备份，pbRun 导入 `local`，职责与爆炸半径更小。会话失效由 cft 既有同步自愈；手工止损见 [数据同步](data-sync.md)。
- 健康数据 `wellness-cdp.js` 同样走 Node 原生 WebSocket/CDP，不属于 Playwright，也不属于活动 E2E。

## 本地 E2E：CI 跑矩阵，需要时显式安装

`.github/workflows/test.yml` 仍为每次 CI 在临时 Ubuntu 24.04 runner 上按矩阵安装 Chromium、Firefox、WebKit；这套配置未改。三引擎各有价值（Blink/Gecko/WebKit，响应式与 axe 无障碍），不能因为生产只有 Chromium 就把它们删掉或改成裸 CDP。

u2 不再常驻 Playwright 浏览器缓存。在清理过的机器上，标准 `test:e2e` **不会静默下载**，必须先显式安装与锁文件同版的引擎：

```bash
# 推荐的本机冒烟：只装钉版 Chromium 相关产物到当前用户缓存
npm run e2e:install

# 只跑 Desktop Chromium 项目；CI 另保留 Firefox / WebKit 覆盖
npm run test:e2e -- --project=chromium

# 若要跑完整本地四项目（chromium / firefox / webkit / Mobile Chrome），另装其余引擎
npx playwright install chromium firefox webkit
npm run test:e2e
```

- 安装脚本用仓库已锁定的本地 Playwright CLI（`playwright install chromium`），不要升级到未经验证的新版本；Linux 缺系统库时由 CI 的 `--with-deps` 或管理员处理，普通用户不应盲加 sudo。
- 清理后的首次安装需要网络和数百 MiB 空间；它重建的是缓存，不是数据。安装/运行完本地 E2E 不会自动把目录提交到 git，也不会改变生产依赖。
- 这份浏览器缓存也曾被 Python imicom 的旧本地模式共享；其现役 native 与 Playwright-over-CDP 回退都不需要本地引擎。其他消费者若要使用本地引擎，须先按各自钉版显式重装，不能依赖这里曾经存在的目录。

## u2 缓存回收记录（2026-12-22 17:50 CST）

回收前提：生产路径已原生/无浏览器；经批准把 E2E 改为 CI 或显式按需安装；回收前逐进程检查 `/proc/*/maps`、可执行文件、工作目录与打开 fd，`~/.cache/ms-playwright` 在可读范围内 **0 持有者**，运行中的 Chrome 全部是 snap 的 `/snap/chromium/...`（不是 Playwright 缓存），无端口 3000 的 E2E 服务。

确认 `/home/ubuntu/.cache/ms-playwright` 是真实目录且非符号链接，只删除以下四个二进制目录（`du -sb` 逻辑字节）：

| 目录 | 逻辑字节 | 约合 |
|------|---------:|-----:|
| `chromium-1234` | 670,500,219 | 639.4 MiB |
| `chromium_headless_shell-1234` | 356,277,675 | 339.8 MiB |
| `firefox-1538` | 289,841,064 | 276.4 MiB |
| `ffmpeg-1011` | 3,398,414 | 3.2 MiB |
| **合计已回收** | **1,320,017,372** | **1,258.9 MiB（约 1.23 GiB）** |

- 根分区 `df -h /`：可用 **8.1G → 9.4G**、使用率 **82% → 80%**（45G 卷）；`df -B1` 可用字节差约 1,321,398,272，与逻辑字节的尾差属块分配/并发写入，不把差值包装成精确回收量。
- 保留缓存根下 `.links` 元数据（约 8 KiB）与全部 npm/Python 包：Python Playwright 包约 135 MiB，pbRun 的 `playwright`/`playwright-core`/`@playwright` 包保留供按需运行及 CI 对齐；**没有卸载任何一方的 Playwright 包**。未清理无关 npm/pip 缓存。
- 删除后缓存只剩 `.links`；`npm run e2e:install -- --dry-run` 能解析出钉版 Chromium/Headless Shell/ffmpeg 的目标目录与下载 URL 且未恢复任何目录。未在本轮重新下载引擎，所以不声称清理后已重跑整轮浏览器 E2E；单元测试与 CI 配置未依赖本地二进制。下一次真正要本地跑 E2E 时执行上面的安装命令。
- 回收未改任何服务单元、代理、共享 Chromium flags、数据库或 Garmin 凭据，也未重启共享 Chromium。回滚缓存=显式重跑安装器；回滚代码=通过 Git 恢复提交并用 `scripts/deploy-prod.sh` 构建，不要靠恢复浏览器缓存修服务。
