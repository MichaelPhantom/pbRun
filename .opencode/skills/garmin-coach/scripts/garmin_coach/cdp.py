"""Minimal Chrome DevTools Protocol client for Garmin Connect CN.

The skill deliberately keeps its own tiny CDP layer instead of importing the
cft/garmin pipeline: the skill must stay runnable when that repository is not
on the machine.  It speaks the same language as `cft/cdp/cdp_client.py`
(base64 body transport, NK/CSRF headers, exact-host tab matching) but has no
project-specific dependencies.

Security / privacy:
  * no cookies are read or written;
  * requests execute inside the already-logged-in browser tab;
  * only GET requests are exposed.
"""
from __future__ import annotations

import base64
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional

try:  # websocket-client is the only third-party dependency
    from websocket import create_connection
except Exception:  # pragma: no cover - exercised only on misconfigured hosts
    create_connection = None


DEFAULT_CDP = "http://127.0.0.1:9994"
BUSINESS_HOSTS = ("connect.garmin.cn", "connect.garmin.com")
HOME_URL = "https://connect.garmin.cn/app/home"


class CDPError(RuntimeError):
    """Base error for the local browser bridge."""


class CDPUnavailable(CDPError):
    """The CDP endpoint itself is not reachable."""


class SessionExpired(CDPError):
    """A business tab exists but is sitting on SSO / login."""


class APIError(CDPError):
    """Garmin returned a non-200 response."""

    def __init__(self, status: int, path: str, body: str):
        self.status = status
        self.path = path
        self.body = body
        super().__init__("Garmin API %s -> HTTP %s: %s" % (path, status, body[:240]))


def _host(url: str) -> str:
    try:
        return urllib.parse.urlparse(url or "").netloc.lower().split(":", 1)[0]
    except Exception:
        return ""


def _host_matches(url: str, want: str) -> bool:
    host = _host(url)
    return host == want or host.endswith("." + want)


def _get_json(url: str, timeout: float = 8.0) -> Any:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return json.load(resp)
    except urllib.error.URLError as exc:
        raise CDPUnavailable("CDP endpoint %s is not reachable: %s" % (url, exc))
    except Exception as exc:
        raise CDPUnavailable("CDP endpoint %s returned invalid JSON: %s" % (url, exc))


def _open_tab(cdp_url: str, url: str) -> Optional[Dict[str, Any]]:
    """Open a new tab.  Chrome >= 111 requires PUT for /json/new."""
    target = cdp_url + "/json/new?" + urllib.parse.quote(url, safe="")
    for method in ("PUT", "GET"):
        try:
            req = urllib.request.Request(target, method=method)
            with urllib.request.urlopen(req, timeout=8) as resp:
                return json.load(resp)
        except Exception:
            continue
    return None


class GarminCDP:
    """A single long-lived websocket to a connect.garmin.cn tab."""

    def __init__(
        self,
        cdp_url: Optional[str] = None,
        tab_match: str = "connect.garmin.cn",
        timeout: float = 60.0,
        open_home: bool = True,
    ) -> None:
        if create_connection is None:
            raise CDPUnavailable(
                "websocket-client is not installed; run: python3 -m pip install websocket-client"
            )
        self.cdp_url = (
            cdp_url
            or os.environ.get("GARMIN_COACH_CDP")
            or os.environ.get("GARMIN_CN_CDP")
            or DEFAULT_CDP
        ).rstrip("/")
        self.tab_match = tab_match
        self.timeout = timeout
        self.ws = None  # type: Any
        self.mid = 0
        self.tab_url = ""
        self._connect(open_home=open_home)

    # ------------------------------------------------------------------ setup
    def _tabs(self) -> List[Dict[str, Any]]:
        tabs = _get_json(self.cdp_url + "/json")
        if not isinstance(tabs, list):
            raise CDPUnavailable("CDP /json did not return a list")
        return [t for t in tabs if t.get("type") == "page"]

    def _pick(self, tabs: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        for tab in tabs:
            if _host_matches(tab.get("url", ""), self.tab_match):
                return tab
        # connect.garmin.com is an acceptable fallback for the .cn reader
        for tab in tabs:
            if _host_matches(tab.get("url", ""), "connect.garmin.com"):
                return tab
        return None

    def _connect(self, open_home: bool = True) -> None:
        tabs = self._tabs()
        tab = self._pick(tabs)
        if tab is None and open_home:
            _open_tab(self.cdp_url, HOME_URL)
            deadline = time.time() + 12
            while time.time() < deadline:
                time.sleep(1.0)
                tab = self._pick(self._tabs())
                if tab is not None:
                    break
        if tab is None:
            raise SessionExpired(
                "No %s tab found at %s. Open Chrome, log in to connect.garmin.cn, "
                "then retry." % (self.tab_match, self.cdp_url)
            )
        url = tab.get("url", "")
        if "sso.garmin." in url or "/signin" in url:
            raise SessionExpired(
                "Garmin tab is on the login page (%s). Finish login in Chrome, then retry."
                % url[:120]
            )
        self.tab_url = url
        self.ws = create_connection(tab["webSocketDebuggerUrl"], timeout=self.timeout)

    # ------------------------------------------------------------------- rpc
    def call(self, method: str, params: Optional[Dict[str, Any]] = None, timeout: Optional[float] = None) -> Dict[str, Any]:
        if self.ws is None:
            raise CDPError("websocket is closed")
        self.mid += 1
        mid = self.mid
        self.ws.settimeout(timeout or self.timeout)
        self.ws.send(json.dumps({"id": mid, "method": method, "params": params or {}}))
        while True:
            try:
                message = json.loads(self.ws.recv())
            except Exception as exc:
                raise CDPError("CDP websocket failed during %s: %s" % (method, exc))
            if message.get("id") == mid:
                if "error" in message:
                    raise CDPError("CDP %s error: %s" % (method, message["error"]))
                return message.get("result", {})

    def eval_js(self, expression: str, timeout: Optional[float] = None) -> Any:
        result = self.call(
            "Runtime.evaluate",
            {"expression": expression, "awaitPromise": True, "returnByValue": True},
            timeout=timeout,
        )
        if result.get("exceptionDetails"):
            raise CDPError("JavaScript exception: %s" % result["exceptionDetails"].get("text", "unknown"))
        value = (result.get("result") or {}).get("value")
        if isinstance(value, str) and value[:1] in ("{", "["):
            try:
                return json.loads(value)
            except Exception:
                return value
        return value

    def csrf(self) -> str:
        value = self.eval_js(
            "document.querySelector('meta[name=csrf-token]') && "
            "document.querySelector('meta[name=csrf-token]').content"
        )
        return value or ""

    def fetch(self, url: str, method: str = "GET", headers: Optional[Dict[str, str]] = None, timeout: Optional[float] = None) -> Dict[str, Any]:
        """Fetch inside the browser and return {status, content_type, text}."""
        hdrs = dict(headers or {})
        hdrs.setdefault("NK", "NT")
        hdrs.setdefault("Connect-Csrf-Token", self.csrf())
        header_js = ",".join("%s:%s" % (json.dumps(k), json.dumps(v)) for k, v in hdrs.items())
        expression = """(async()=>{
          try {
            const r = await fetch(%s, {method:%s, credentials:'include', headers:{%s}});
            const buf = await r.arrayBuffer();
            const bytes = new Uint8Array(buf);
            let bin = '';
            const CH = 0x8000;
            for (let i = 0; i < bytes.length; i += CH) {
              bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
            }
            return JSON.stringify({s:r.status, ct:(r.headers.get('content-type')||''), b64:btoa(bin)});
          } catch(e) { return JSON.stringify({s:0, ct:'', b64:'', err:String(e)}); }
        })()""" % (json.dumps(url), json.dumps(method), header_js)
        raw = self.eval_js(expression, timeout=timeout)
        if not isinstance(raw, dict):
            raise CDPError("unexpected CDP fetch result: %r" % (raw,))
        if raw.get("err"):
            raise CDPError("browser fetch failed: %s" % raw["err"])
        text = ""
        if raw.get("b64"):
            text = base64.b64decode(raw["b64"]).decode("utf-8", errors="replace")
        return {"status": int(raw.get("s") or 0), "content_type": raw.get("ct") or "", "text": text}

    def get_json(self, url: str, timeout: Optional[float] = None) -> Any:
        response = self.fetch(url, timeout=timeout)
        if response["status"] != 200:
            raise APIError(response["status"], url, response["text"])
        try:
            return json.loads(response["text"])
        except Exception as exc:
            raise APIError(response["status"], url, "invalid JSON: %s" % exc)

    def close(self) -> None:
        try:
            if self.ws is not None:
                self.ws.close()
        finally:
            self.ws = None
