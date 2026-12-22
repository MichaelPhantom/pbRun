/**
 * CDP 数据源 — 直连国区 Garmin 浏览器 (Chrome DevTools Protocol), 零依赖。
 *
 * 拓扑 (2026-12-22): u2 本机 `http://127.0.0.1:9994` snap Chromium 中已登录
 * garmin.cn 的既有页签。本模块在**该 Garmin 业务页签**内用浏览器上下文 fetch
 * gc-api, 复用同源 cookie/指纹/CSRF。旧的 sxf 9995 反向隧道已退役, 不再是默认/备用。
 *
 * 安全边界: 这是与其他管线共享的 Chromium, 只允许连接 connect.garmin.cn /
 * sso.garmin.cn 页签; 找不到就失败, 绝不回退到任意 page 或默认上下文。
 * 不创建/关闭浏览器或页签。日常生产由 cft/garmin 导出 + local 导入, 本源仅应急。
 *
 * 实现: Node >= 22 原生 fetch + WebSocket (undici), 无需 npm 依赖。
 * 协议细节与 cft/cdp/cdp_client.py 的页面内 fetch 约定对齐:
 *   - 列表: /gc-api/activitylist-service/activities/search/activities
 *   - 下载: /gc-api/download-service/files/activity/{id}
 *   - 头:  NK: NT, Connect-Csrf-Token: <meta[name=csrf-token]>
 *   - 会话失效: HTTP 0/302/401/403 → SESSION_FAIL
 */

const { normalizeFitBuffer, normalizeActivityMeta } = require('./base');

const BASE = 'https://connect.garmin.cn';
const DEFAULT_CDP_URL = 'http://127.0.0.1:9994';
const GARMIN_PAGE_HOSTS = new Set(['connect.garmin.cn', 'sso.garmin.cn']);

/** 仅认精确的 Garmin 国区业务/SSO 主机; 防子串、伪造域名、非 page 目标串台。 */
function isGarminPage(tab) {
  if (!tab || tab.type !== 'page' || typeof tab.url !== 'string') return false;
  try {
    const url = new URL(tab.url);
    return (url.protocol === 'https:' || url.protocol === 'http:') && GARMIN_PAGE_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}
const LIST_API = '/gc-api/activitylist-service/activities/search/activities';
const DOWNLOAD_API = '/gc-api/download-service/files/activity/';

/**
 * 页面内 fetch 包装: 统一用 arrayBuffer + base64 传输, 避免 CDP returnByValue
 * 传输中文文本时的 UTF-8 编码损坏 (U+FFFD)。与 cft/garmin/cdp_client.py 对齐。
 * 网络异常返回 {s:0, b:String(e)}。
 */
const FETCH_SCRIPT = (url) => `(async () => {
  try {
    const csrf = (document.querySelector('meta[name=csrf-token]') || {}).content || '';
    const r = await fetch(${JSON.stringify(url)}, {
      credentials: 'include',
      headers: { 'NK': 'NT', 'Connect-Csrf-Token': csrf }
    });
    const buf = new Uint8Array(await r.arrayBuffer());
    let bin = ''; const CH = 0x8000;
    for (let i = 0; i < buf.length; i += CH) bin += String.fromCharCode.apply(null, buf.subarray(i, i + CH));
    return JSON.stringify({ s: r.status, ct: (r.headers.get('content-type') || ''), b64: btoa(bin) });
  } catch (e) {
    return JSON.stringify({ s: 0, b: String(e) });
  }
})()`;

/** 会话失效判定: HTTP 0(网络)/302(SSO 重定向)/401/403 */
function isSessionFailStatus(status) {
  return status === 0 || status === 302 || status === 401 || status === 403;
}

class CDPClient {
  constructor(cdpUrl, tabMatch = 'garmin', home = null) {
    this.cdpUrl = cdpUrl;
    this.tabMatch = tabMatch; // 保留构造签名兼容; 实际选择只认 isGarminPage 的主机白名单
    this.home = home;
    this.ws = null;
    this.mid = 0;
    this.pending = new Map();
  }

  /** 只选择 Garmin 业务页 (connect 优先于 sso); 没有就 fail-closed。 */
  async _pickTab() {
    const res = await fetch(`${this.cdpUrl}/json`, { signal: AbortSignal.timeout(8000) });
    if (res.ok === false) throw new Error(`CDP ${this.cdpUrl} /json HTTP ${res.status}`);
    const tabs = await res.json();
    const pages = Array.isArray(tabs) ? tabs.filter(isGarminPage) : [];
    const tab = pages.find((t) => new URL(t.url).hostname.toLowerCase() === 'connect.garmin.cn') || pages[0];
    if (!tab) {
      throw new Error(`CDP ${this.cdpUrl} 无 Garmin 页签 (只允许 connect.garmin.cn / sso.garmin.cn, 不接管其他服务标签)`);
    }
    return tab;
  }

  async ensureReady() {
    const tab = await this._pickTab();
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error(`CDP WebSocket 连接失败: ${tab.webSocketDebuggerUrl}`));
    });
    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.id != null && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP error: ${JSON.stringify(msg.error)}`));
        else resolve(msg.result);
      }
    };
    // WebSocket 关闭/错误时立即拒绝所有挂起请求 —— 否则它们会各自等到 120s 超时,
    // 一次隧道掉线会让整个同步卡死数分钟。
    const failAll = (reason) => {
      for (const [id, { reject }] of this.pending) {
        this.pending.delete(id);
        reject(new Error(reason));
      }
    };
    ws.onclose = () => failAll('CDP WebSocket 已关闭 (隧道/标签页断开)');
    ws.onerror = () => failAll('CDP WebSocket 错误');
    this.ws = ws;
    this.tab = tab;
    // 若选中 tab 不在 connect.garmin 业务域, 导航回 home 等待会话恢复 (cookie 在则自动登录)
    if (!/connect\.garmin/.test(tab.url || '') && this.home) {
      await this._send('Page.navigate', { url: this.home });
      await new Promise((r) => setTimeout(r, 6000));
    }
  }

  _send(method, params = {}, timeoutMs = 120000) {
    const id = ++this.mid;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} 超时 (${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** 在页面上下文求值 async 表达式, awaitPromise 取回结果对象 */
  async evalAsync(expression, timeoutMs = 120000) {
    const result = await this._send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      timeoutMs
    );
    if (result.exceptionDetails) {
      throw new Error(`页面执行异常: ${JSON.stringify(result.exceptionDetails).slice(0, 300)}`);
    }
    return result.result && result.result.value;
  }

  /** 浏览器上下文 GET JSON (base64 传输, 安全解码 UTF-8) */
  async fetchJson(url, params = {}, timeoutMs = 120000) {
    const qs = new URLSearchParams(params).toString();
    const full = `${url}${qs ? `?${qs}` : ''}`;
    const raw = await this.evalAsync(FETCH_SCRIPT(full), timeoutMs);
    let parsed;
    try {
      parsed = JSON.parse(raw || '{}');
    } catch {
      // 页面求值结果不可解析 (异常页/上下文丢失): 归类为会话失败而非崩溃。
      return { ok: false, status: 0, parseError: true };
    }
    if (parsed.s !== 200) return { ok: false, status: parsed.s };
    const text = parsed.b64 ? Buffer.from(parsed.b64, 'base64').toString('utf-8') : (parsed.b || '');
    try {
      return { ok: true, status: parsed.s, data: JSON.parse(text) };
    } catch {
      // 200 但非 JSON: 多为登录/拦截 HTML 页 —— 标记 nonJson, 由调用方按会话失效处理。
      return { ok: false, status: parsed.s, nonJson: true, raw: text.slice(0, 200) };
    }
  }

  /** 浏览器上下文下载 → 裸 Buffer (base64 传输, 传输安全) */
  async download(url, timeoutMs = 120000) {
    const raw = await this.evalAsync(FETCH_SCRIPT(url), timeoutMs);
    const parsed = JSON.parse(raw || '{}');
    if (parsed.s !== 200) return { ok: false, status: parsed.s };
    const buf = parsed.b64 ? Buffer.from(parsed.b64, 'base64') : Buffer.alloc(0);
    return { ok: true, status: parsed.s, buffer: buf };
  }

  close() {
    if (this.ws) {
      try { this.ws.close(); } catch { /* ignore */ }
      this.ws = null;
    }
  }
}

class CdpSource {
  constructor(options = {}) {
    this.name = 'cdp';
    this.label = '国区 CDP';
    this.cdpUrl = options.cdpUrl || process.env.GARMIN_CN_CDP || DEFAULT_CDP_URL;
    this.batchSize = options.batchSize || 50;
    this.pauseMs = (options.pauseMs ?? 1500) + Math.random() * 500;
    this.timeoutMs = options.timeoutMs || 120000;
    this.client = null;
  }

  async checkAuth() {
    try {
      this.client = new CDPClient(this.cdpUrl, 'garmin', BASE + '/app/home');
      await this.client.ensureReady();
      // 导航后若被重定向到 SSO 登录页, 说明国区会话过期
      const loc = await this.client.evalAsync('window.location.href');
      if (loc && /sso\.garmin/.test(loc)) {
        console.error('\n⚠ 国区会话已过期 (重定向到 SSO 登录页)。\n  请在 u2 运行 cft/garmin/ws_login.py http://127.0.0.1:9994 cn 重登, 或由每日同步的会话自愈处理。\n');
        return false;
      }
      const r = await this.client.fetchJson(BASE + LIST_API, { start: 0, limit: 1 });
      if (r.nonJson) {
        console.error('\n⚠ 国区接口返回非 JSON (疑似登录/拦截页), 会话可能已过期。\n  请在 u2 运行 cft/garmin/ws_login.py http://127.0.0.1:9994 cn 重登后再试。\n');
        return false;
      }
      return r.ok;
    } catch (e) {
      console.error(`CDP 连接失败: ${e.message}`);
      return false;
    } finally {
      if (this.client) { this.client.close(); this.client = null; }
    }
  }

  async _ensure() {
    if (!this.client) {
      this.client = new CDPClient(this.cdpUrl, 'garmin', BASE + '/app/home');
      await this.client.ensureReady();
    }
  }

  async listActivities() {
    await this._ensure();
    const all = [];
    let start = 0;
    // 硬上限: 防止服务端忽略 start / 永远返回满页导致无限循环。
    const MAX_PAGES = 500;
    let pages = 0;
    while (pages++ < MAX_PAGES) {
      const r = await this.client.fetchJson(BASE + LIST_API, { start, limit: this.batchSize }, this.timeoutMs);
      if (!r.ok) {
        // 200-非-JSON (登录页) 亦视作会话失效 —— 否则会被误判为"空列表"而静默当成
        // 同步成功 (0 条), 用户以为已同步实则会话过期。
        if (r.nonJson || isSessionFailStatus(r.status)) {
          throw new SESSION_FAIL_ERROR(`国区会话失效 (${r.nonJson ? '非 JSON 响应' : `HTTP ${r.status}`})`);
        }
        throw new Error(`活动列表 HTTP ${r.status}`);
      }
      const acts = r.data || [];
      if (acts.length === 0) break;
      for (const a of acts) all.push(normalizeActivityMeta(a));
      if (acts.length < this.batchSize) break;
      start += this.batchSize;
      await new Promise((res) => setTimeout(res, this.pauseMs));
    }
    if (pages > MAX_PAGES) {
      console.warn(`[cdp-source] 活动列表超过 ${MAX_PAGES} 页上限, 已停止`);
    }
    return all;
  }

  async downloadFit(activityId) {
    // 防御: activityId 会被拼进页面 fetch URL, 非数字值 (含引号) 可能破坏页面脚本。
    if (!/^\d+$/.test(String(activityId))) {
      throw new Error(`非法活动 ID: ${activityId}`);
    }
    await this._ensure();
    const r = await this.client.download(BASE + DOWNLOAD_API + activityId, this.timeoutMs);
    if (!r.ok) {
      // 会话在列表拉取后失效: 必须抛 SESSION_FAIL (而非 null), 否则 sync 会逐个
      // 失败到底且仍报 success, 无法触发重登。
      if (isSessionFailStatus(r.status)) {
        throw new SESSION_FAIL_ERROR(`国区会话失效 (HTTP ${r.status})`);
      }
      return null; // 该活动确无 FIT 等非会话类失败
    }
    return normalizeFitBuffer(r.buffer);
  }

  async close() {
    if (this.client) { this.client.close(); this.client = null; }
  }
}

/** 国区会话失效专用异常, 供编排脚本捕获后触发重登 */
class SESSION_FAIL_ERROR extends Error {
  constructor(message) {
    super(message);
    this.name = 'SESSION_FAIL_ERROR';
    this.sessionFail = true;
  }
}

module.exports = { CdpSource, CDPClient, SESSION_FAIL_ERROR, DEFAULT_CDP_URL, isGarminPage };
