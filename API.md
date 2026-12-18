# Cloak Cloudflare REST API

用普通 HTTP 调用 CloakBrowser 的 Cloudflare 验证和页面抓取能力，不依赖 MCP 客户端。

- 默认地址：`http://127.0.0.1:8790`
- 文档：`GET /docs`
- OpenAPI：`GET /openapi.json`

## 启动

```bash
cd /path/to/cloak-mcp
pnpm build
pnpm start:http
```

`run-http.sh` 会加载 `.env`、启动独立 Xvfb，再启动 HTTP 服务。开发模式：

```bash
pnpm --filter cloak-mcp dev:http
```

## 配置

在 `.env` 中设置：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `CLOAK_API_HOST` | `127.0.0.1` | 监听地址；跨机器访问用 `0.0.0.0` |
| `CLOAK_API_PORT` | `8790` | 监听端口 |
| `CLOAK_API_TOKEN` | 空 | 设置后 `/v1/*` 需要 Bearer Token |
| `CLOAK_PROXY` | 空 | 默认代理，获取 clearance 和抓页面都要一致 |
| `CLOAK_USER_AGENT` | 空 | `fetch_page` 没有缓存 UA 时的回退 UA |
| `CLOAK_RENDER_EXECUTABLE` | 自动查找 | `render=true` 使用的 Chrome/Chromium 路径 |
| `CLOAK_RENDER_HEADLESS` | `true` | `render=true` 是否无头；有头需要 DISPLAY/Xvfb |

同时设置 `CLOAK_API_TOKEN` 和 `CLOAK_API_HOST=0.0.0.0` 时才建议暴露到局域网/公网。

## 认证

不设置 `CLOAK_API_TOKEN` 时不需要认证。设置后：

```http
Authorization: Bearer <token>
```

`/health`、`/docs`、`/openapi.json` 不需要认证。

## 接口

### `GET /health`

```json
{
  "ok": true,
  "service": "cloak-api",
  "version": "0.1.0",
  "uptime_s": 12
}
```

### `POST /v1/clearance`

用 CloakBrowser 解 Cloudflare Turnstile，返回 `cf_clearance`、全部 Cookie 和 User-Agent；传 `include_html=true` 时同时返回渲染后的页面 HTML。

请求：

```json
{
  "url": "https://www.clingendael.org/publications",
  "proxy": "http://user:pass@host:10801",
  "rotate_on_fail": false,
  "max_rotations": 3,
  "timeout_seconds": 120,
  "include_html": false
}
```

`url` 必填，其余可选。`rotate_on_fail=true` 时失败会尝试轮换 EIP，可能释放旧 IP。

| 参数 | 必填 | 说明 |
|---|---|---|
| `url` | 是 | 目标 URL |
| `proxy` | 否 | 覆盖 `CLOAK_PROXY` |
| `rotate_on_fail` | 否 | 失败后是否换 EIP |
| `max_rotations` | 否 | 最多换几次，0–10 |
| `timeout_seconds` | 否 | 单次解验证超时，30–600 |
| `include_html` | 否 | 同时返回 CloakBrowser 渲染后的 HTML，最多 2MB |

响应示例：

```json
{
  "ok": true,
  "url": "https://www.clingendael.org/publications",
  "final_url": "https://www.clingendael.org/publications",
  "status": 403,
  "title": "Publications | Clingendael",
  "user_agent": "Mozilla/5.0 ... Chrome/158.0.0.0 Safari/537.36",
  "proxy": "http://***:***@host:10801/",
  "cf_clearance": "Cq8SZp...",
  "cookies": [
    {
      "name": "cf_clearance",
      "value": "Cq8SZp...",
      "domain": ".clingendael.org",
      "path": "/",
      "httpOnly": true,
      "secure": true,
      "sameSite": "None"
    }
  ],
  "html": "<!DOCTYPE html>...",
  "elapsed_ms": 79115,
  "rotations": 0,
  "eip_changes": []
}
```

`include_html=true` 时才会有 `html` 字段。

注意：

- 初始 `status` 可能仍是 403（Cloudflare 挑战页），以 `ok`、`cf_clearance` 和 `title` 判断成功。
- 某些站点会返回 `ok: true`、`cf_clearance: null`，但浏览器已经加载出页面。此时使用 `include_html=true` 返回的 `html`，不要调用 `/v1/fetch`。

### `POST /v1/fetch`

用已有 `cf_clearance` 抓取页面。默认用 curl；`render=true` 用 Playwright + 系统 Chrome 执行 JavaScript，不消耗 CloakBrowser license。

请求：

```json
{
  "url": "https://www.clingendael.org/publications",
  "cf_clearance": "Cq8SZp...",
  "user_agent": "Mozilla/5.0 ... Chrome/158.0.0.0 Safari/537.36",
  "proxy": "http://user:pass@host:10801",
  "format": "html",
  "render": false,
  "wait_ms": 2000,
  "timeout_seconds": 30,
  "max_bytes": 512000
}
```

参数：

| 参数 | 必填 | 说明 |
|---|---|---|
| `url` | 是 | 目标 URL，仅 http/https，默认拒绝内网 |
| `cf_clearance` | 是 | clearance 值，或包含 `cf_clearance` 的完整 Cookie 头 |
| `user_agent` | 否 | 获取 clearance 时的 UA；不传用缓存/默认 UA |
| `proxy` | 否 | 默认 `CLOAK_PROXY`；必须和获取 clearance 时的出口 IP 一致。不要传 `/v1/clearance` 返回的脱敏 proxy（含 `***`），省略即可 |
| `format` | 否 | `html`（默认）或 `text` |
| `render` | 否 | `true` 使用 Playwright + 系统 Chrome 执行 JS |
| `wait_ms` | 否 | 渲染后额外等待，默认 2000 |
| `timeout_seconds` | 否 | 1–120，默认 30 |
| `max_bytes` | 否 | 1000–5000000，默认 512000 |

响应示例：

```json
{
  "ok": true,
  "url": "https://www.clingendael.org/publications",
  "final_url": "https://www.clingendael.org/publications",
  "status": 200,
  "content_type": "text/html; charset=UTF-8",
  "title": "Publications | Clingendael",
  "user_agent": "Mozilla/5.0 ... Chrome/158.0.0.0 Safari/537.36",
  "proxy": "http://***:***@host:10801/",
  "format": "html",
  "mode": "http",
  "bytes": 88172,
  "truncated": false,
  "elapsed_ms": 420,
  "body": "<!DOCTYPE html>..."
}
```

`mode` 为 `http` 或 `browser`。`ok` 只表示 HTTP 状态在 2xx/3xx；Cloudflare 403 会返回 `ok=false` 和页面正文。

## curl 示例

```bash
# 健康检查
curl -s http://127.0.0.1:8790/health

# 获取 clearance
curl -s http://127.0.0.1:8790/v1/clearance \
  -H 'content-type: application/json' \
  -d '{"url":"https://www.clingendael.org/publications","rotate_on_fail":false}'

# 获取 clearance 并同时返回浏览器 HTML
curl -s http://127.0.0.1:8790/v1/clearance \
  -H 'content-type: application/json' \
  -d '{"url":"https://www.cgdev.org/page/site-search","include_html":true}'

# 用 clearance 抓静态页面
curl -s http://127.0.0.1:8790/v1/fetch \
  -H 'content-type: application/json' \
  -d '{"url":"https://www.clingendael.org/publications","cf_clearance":"Cq8SZp..."}'

# 抓动态页面
curl -s http://127.0.0.1:8790/v1/fetch \
  -H 'content-type: application/json' \
  -d '{"url":"https://example.com/spa","cf_clearance":"Cq8SZp...","render":true,"format":"text"}'

# 带 token
curl -s http://127.0.0.1:8790/v1/fetch \
  -H 'authorization: Bearer $CLOAK_API_TOKEN' \
  -H 'content-type: application/json' \
  -d '{"url":"https://example.com/","cf_clearance":"..."}'
```

## 错误

| HTTP | 含义 |
|---|---|
| 400 | 请求参数不合法 |
| 401 | Token 缺失或错误 |
| 500 | 服务内部错误 |

错误响应：

```json
{
  "ok": false,
  "error": "invalid URL"
}
```

## 与 MCP 的关系

- REST：给普通程序、脚本、其他语言调用。
- MCP stdio：保留给已有 MCP 客户端集成，不需要改客户端。
- 两者共用同一套 `getCfClearance` / `fetchPage` 核心代码。
- `get_cf_clearance` 仍使用 CloakBrowser license；`fetch_page` 的 HTTP 和 render 模式都不使用 license。
