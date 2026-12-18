# cloak-mcp

用 CloakBrowser 打开目标 URL，处理 Cloudflare Turnstile，返回 `cf_clearance`、全部 Cookie 和 User-Agent，供 Scrapy / requests 复用；可选同时返回渲染后的页面 HTML。

另提供 `fetch_page`：传入 `url + cf_clearance` 即可复用 clearance 抓取页面 HTML 或纯文本；`render=true` 时用 Playwright + 系统 Chrome 执行 JavaScript，支持动态页面，且不消耗 CloakBrowser license。

同时提供 REST API，普通程序可以不接 MCP 直接调用；完整接口文档见 [API.md](./API.md)。

## 工作方式

1. `get_cf_clearance` 启动有头 Chromium（Xvfb），走指定代理和 CloakBrowser license。
2. 打开 URL，等待 12 秒让 Turnstile 控件就绪。
3. 在 `challenges.cloudflare.com` frame 里点击复选框（`x+26, y+h/2`）。
4. 轮询 `cf_clearance` Cookie，最长 120 秒。
5. 导出 Cookie + UA（可选渲染后的 HTML），关闭浏览器。
6. 如果开启 EIP 轮换且失败，调 EIP 控制台换 IP 后重试。
7. `fetch_page` 默认不启动浏览器，直接用 `cf_clearance` + UA + 代理通过 curl 抓取页面；`render=true` 时用 Playwright + 系统 Chrome 执行 JavaScript。

## 依赖

- Node.js >= 22.12
- pnpm（项目根目录）
- `Xvfb`（`get_cf_clearance` 有头模式必须有显示）
- `curl`（`fetch_page` 默认模式）
- Google Chrome / Chromium（`fetch_page render=true` 使用）
- CloakBrowser license key（仅 `get_cf_clearance` 使用）
- 可用的出口代理

## 安装

```bash
cd /path/to/cloak-mcp
pnpm install
pnpm build
```

## 配置

```bash
cp .env.example .env
```

编辑 `.env`：

| 变量 | 说明 |
|---|---|
| `CLOAKBROWSER_LICENSE_KEY` | CloakBrowser license，1 个 key = 1 并发 |
| `CLOAK_PROXY` | 默认代理，必须和后续 Scrapy/requests 用的代理一致 |
| `CLOAK_USER_AGENT` | 可选，`fetch_page` 没有缓存 UA 时使用的回退 UA |
| `CLOAK_RENDER_EXECUTABLE` | 可选，渲染用 Chrome/Chromium 路径；默认自动找系统 Chrome |
| `CLOAK_RENDER_HEADLESS` | 渲染是否无头，默认 `true`；有头模式需要 DISPLAY/Xvfb |
| `CLOAK_API_HOST` | REST 监听地址，默认 `127.0.0.1` |
| `CLOAK_API_PORT` | REST 端口，默认 `8790` |
| `CLOAK_API_TOKEN` | 可选，设置后 `/v1/*` 需要 Bearer Token |
| `CLOAK_VIEWPORT_WIDTH` / `HEIGHT` | 默认 `1440x1000`，不要改成 1280 宽 |
| `CLOAK_WAIT_MS` | 点击前等待，默认 12000 |
| `CLOAK_SOLVE_TIMEOUT_MS` | 单次解验证超时，默认 120000 |
| `CLOAK_MAX_ROTATIONS` | 失败后最多换几次 EIP，默认 3 |
| `CLOAK_ROTATE_ON_FAIL` | 是否允许失败自动换 EIP，默认 true |
| `EIP_ROTATION_ENABLED` | 只有代理出口就是这个 EIP 时才开 |
| `EIP_CONSOLE_URL` | EIP 控制台地址 |
| `EIP_CONSOLE_USER` / `PASSWORD` | EIP 控制台 Basic Auth |

`.env` 已被 `.gitignore` 忽略，不要提交。

## 运行

```bash
cd /path/to/cloak-mcp
./run.sh
```

`run.sh` 会加载 `.env`，启动独立 Xvfb，再启动 stdio MCP 服务。不要用 `xvfb-run` 包住 MCP 服务：它会把 stderr 合并到 stdout，污染 JSON-RPC 协议。

## REST API

普通程序可以直接走 HTTP，不需要 MCP 客户端：

```bash
pnpm build
pnpm start:http
```

默认地址 `http://127.0.0.1:8790`：

- 文档：`GET /docs`
- OpenAPI：`GET /openapi.json`
- 健康检查：`GET /health`
- 获取 clearance：`POST /v1/clearance`（可传 `include_html=true` 同时返回页面 HTML）
- 抓取页面：`POST /v1/fetch`

```bash
curl -s http://127.0.0.1:8790/v1/fetch \
  -H 'content-type: application/json' \
  -d '{"url":"https://example.com/","cf_clearance":"..."}'
```

详细参数、响应和认证见 [API.md](./API.md)。MCP 入口保留，已有 MCP 客户端集成不需要改。

## Docker

在仓库根目录构建：

```bash
docker build -t cloak-mcp:local .
```

运行：

```bash
docker run --rm -p 8790:8790 \
  --env-file .env \
  -v cloakbrowser-cache:/root/.cloakbrowser \
  cloak-mcp:local
```

说明：

- 镜像包含 Node、Xvfb、curl、Chromium，HTTP 抓取和 `render=true` 可直接使用。
- CloakBrowser 的 Chromium 二进制没有打进镜像；首次 `get_cf_clearance` 会下载到 `/root/.cloakbrowser`，所以建议挂载 `cloakbrowser-cache` 卷。
- 代理、license、API token 通过 `--env-file` 注入，不要打进镜像。
- 镜像内默认 `CLOAK_API_HOST=0.0.0.0`、`CLOAK_API_PORT=8790`。
- 需要查看容器内 MCP stdio 模式时，可覆盖命令为 `./run.sh`，并用 `docker run -i`。

## 测试

```bash
# 只测 MCP 协议和工具注册（快）
pnpm test:mcp -- --no-call

# 完整测试：真实解一次验证，再用返回的 Cookie 请求页面，并调用 fetch_page
pnpm test:mcp -- --reuse --fetch

# 额外测试动态渲染（启动系统 Chrome 执行 JS）
pnpm test:mcp -- --reuse --fetch --render

# 指定 URL
pnpm test:mcp -- https://example.com --reuse --fetch --render

# 指定代理（同时用于浏览器、Cookie 复用和 fetch_page）
pnpm test:mcp -- --proxy 'http://user:pass@host:10801' --reuse --fetch --render

# 测试 REST API（自动启动临时服务，验证 docs/OpenAPI/HTTP/渲染）
pnpm test:http
```

不传 `--proxy` 时使用 `.env` 里的 `CLOAK_PROXY`。测试默认 `rotate_on_fail=false`，不会换 EIP；完整测试约 1–2 分钟。

## MCP 客户端配置

OpenCode 的本地 MCP 结构：

```json
{
  "mcp": {
    "cloak-clearance": {
      "type": "local",
      "command": [
        "/path/to/cloak-mcp/run.sh"
      ],
      "enabled": true
    }
  }
}
```

`run.sh` 已经加载 `.env`，客户端不需要再传环境变量。

## 工具

名称：`get_cf_clearance`

| 参数 | 类型 | 说明 |
|---|---|---|
| `url` | string | 目标 URL，仅 http/https，默认拒绝内网地址 |
| `proxy` | string? | 覆盖 `CLOAK_PROXY` |
| `rotate_on_fail` | boolean? | 失败是否换 EIP，默认读配置 |
| `max_rotations` | number? | 最多换几次，0–10 |
| `timeout_seconds` | number? | 单次解验证超时，30–600 |
| `include_html` | boolean? | 返回渲染后的页面 HTML，最多 2MB；适合不出 `cf_clearance` 的站点 |

返回示例：

```json
{
  "ok": true,
  "url": "https://www.clingendael.org/publications",
  "final_url": "https://www.clingendael.org/publications",
  "status": 403,
  "title": "Publications | Clingendael",
  "user_agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ... Chrome/158.0.0.0 Safari/537.36",
  "proxy": "http://***:***@proxy-host:10801/",
  "cf_clearance": "Cq8SZp...",
  "cookies": [
    {
      "name": "cf_clearance",
      "value": "Cq8SZp...",
      "domain": ".clingendael.org",
      "path": "/",
      "expires": 1827712023.77,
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

`include_html=true` 时才会有 `html` 字段。某些站点（例如 CGDev）浏览器能正常打开，但不会返回 `cf_clearance`；这时应使用 `ok`、`title` 和 `html` 判断，而不是强制要求 `cf_clearance`。

## 工具：`fetch_page`

用已有的 `cf_clearance` 抓取页面。默认走轻量 HTTP（curl）；需要执行 JavaScript 时传 `render=true`，改用 Playwright + 系统 Chrome。

| 参数 | 类型 | 说明 |
|---|---|---|
| `url` | string | 目标 URL，仅 http/https，默认拒绝内网地址 |
| `cf_clearance` | string | clearance 值，或包含 `cf_clearance` 的完整 Cookie 头 |
| `user_agent` | string? | 获取 clearance 时用的 UA；不传时使用缓存或 CloakBrowser 默认 UA |
| `proxy` | string? | 默认 `CLOAK_PROXY`；必须和获取 clearance 时的出口 IP 一致。不要传 `get_cf_clearance` 返回的脱敏 proxy（含 `***`），省略即可 |
| `format` | `html` \| `text`? | 默认 `html`；`text` 返回可见文本 |
| `render` | boolean? | `true` 时用 Playwright + 系统 Chrome 执行 JavaScript，默认 `false` |
| `wait_ms` | number? | `render=true` 时页面加载后的额外等待，默认 2000 |
| `timeout_seconds` | number? | 请求超时，1–120，默认 30 |
| `max_bytes` | number? | 返回体上限，1000–5000000，默认 512000 |

返回示例（`body` 已截断）：

```json
{
  "ok": true,
  "url": "https://www.clingendael.org/publications",
  "final_url": "https://www.clingendael.org/publications",
  "status": 200,
  "content_type": "text/html; charset=UTF-8",
  "title": "Publications | Clingendael",
  "user_agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ... Chrome/158.0.0.0 Safari/537.36",
  "proxy": "http://***:***@proxy-host:10801/",
  "format": "html",
  "mode": "http",
  "bytes": 88146,
  "truncated": false,
  "elapsed_ms": 420,
  "body": "<!DOCTYPE html>..."
}
```

注意：

- `fetch_page` 必须有 `cf_clearance`。如果 `get_cf_clearance` 返回 `cf_clearance: null` 但带有 `html`，直接使用 `html`，不要调用 `fetch_page`。
- `cf_clearance` 绑定 **出口 IP + User-Agent**。调用 `fetch_page` 时用的代理和 UA 必须与获取 clearance 时一致。
- 如果先调用了 `get_cf_clearance`，服务会缓存 clearance 对应的 UA，后续只传 `url + cf_clearance` 即可。
- 如果 clearance 已过期或 IP/UA 不匹配，Cloudflare 会返回 403 + `Just a moment...`；此时重新调用 `get_cf_clearance`。
- 页面超过 `max_bytes` 时只返回前 `max_bytes` 字节，`truncated=true`。

### 动态页面

`render=false`（默认）只拿服务器返回的 HTML，不执行 JavaScript。
`render=true` 会启动 Playwright + 系统 Chrome，注入 `cf_clearance`，加载页面并执行 JS，然后返回渲染后的 DOM 或可见文本。渲染不使用 CloakBrowser license，只有 `get_cf_clearance` 消耗 license。

```json
{
  "url": "https://example.com/spa",
  "cf_clearance": "Cq8SZp...",
  "render": true,
  "wait_ms": 3000,
  "format": "text"
}
```

注意：

- 浏览器模式默认 `headless=true`，依赖系统 Chrome/Chromium；可用 `CLOAK_RENDER_EXECUTABLE` 指定路径，或用 `CLOAK_RENDER_HEADLESS=false` 切到有头模式（需要 DISPLAY/Xvfb）。
- 浏览器模式不占用 CloakBrowser license；只有 `get_cf_clearance` 仍受 1 个 key = 1 并发限制。
- 浏览器模式通常比 HTTP 模式慢 3–15 秒。
- `wait_ms` 用于等待前端异步渲染完成；页面有轮询请求时不要设得过大。
- 浏览器模式仍使用同一个 `cf_clearance` / `user_agent` / `proxy`，三者不匹配会看到 Cloudflare 验证页。

## 复用 Cookie

必须同时使用返回的 **proxy + user_agent + cookies**，换 IP 或 UA 都会失效。

```bash
curl -x "$PROXY" \
  -A "$UA" \
  -H "Cookie: cf_clearance=$CF_CLEARANCE" \
  "https://www.clingendael.org/publications"
```

验证结果：列表 200 / 12 条，详情页 200 / 日期正常。

## 注意

- **初始 `status` 可能仍是 403**，这是 Cloudflare 挑战页的响应；以 `cf_clearance` 和 `title` 判断成功，不要只看 HTTP status。
- 返回里的 `proxy` 已脱敏（密码替换为 `***`）；调用 `fetch_page` 时省略 `proxy` 即可，不要传这个脱敏值。
- `get_cf_clearance` 需要 **Xvfb + 有头模式**，headless 过不了。
- `get_cf_clearance` 的视口必须约 `1440x1000`，1280 宽会点不中；点击前至少等 12 秒。
- CloakBrowser License 1 个 key 同时只能开 1 个会话；`get_cf_clearance` 内部用互斥锁串行化调用。
- EIP 轮换会**释放旧 IP，不可恢复**，只应在代理出口就是这个 EIP 时开启；每次换 IP 约 20 秒。
- Cloudflare 是按 IP 信誉概率性放行；换 IP 不保证一定成功，实测约 1/3。
- 单次调用约 20–120 秒；开启轮换可能到几分钟，MCP 客户端超时建议至少 5 分钟。
- 默认拒绝 localhost / 内网地址，确需访问时设 `CLOAK_ALLOW_PRIVATE=true`。
