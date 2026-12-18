import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import { z } from "zod";
import { getCfClearance } from "./clearance.js";
import { fetchPage } from "./fetch-page.js";
import { openapi } from "./openapi.js";

const ClearanceBody = z.object({
  url: z.string().url(),
  proxy: z.string().optional(),
  rotate_on_fail: z.boolean().optional(),
  max_rotations: z.number().int().min(0).max(10).optional(),
  timeout_seconds: z.number().int().min(30).max(600).optional(),
  include_html: z.boolean().optional(),
});

const FetchBody = z.object({
  url: z.string().url(),
  cf_clearance: z.string().min(1),
  user_agent: z.string().optional(),
  proxy: z.string().optional(),
  format: z.enum(["html", "text"]).optional(),
  render: z.boolean().optional(),
  wait_ms: z.number().int().min(0).max(30_000).optional(),
  timeout_seconds: z.number().int().min(1).max(120).optional(),
  max_bytes: z.number().int().min(1_000).max(5_000_000).optional(),
});

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;

  const message = parsed.error.issues
    .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
    .join("; ");
  throw Object.assign(new Error(message), { statusCode: 400 });
}

const docsHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Cloak Cloudflare API</title>
  <style>
    body { max-width: 920px; margin: 40px auto; padding: 0 20px; font: 15px/1.6 system-ui, sans-serif; color: #1f2937; }
    code, pre { background: #f3f4f6; border-radius: 6px; }
    code { padding: 2px 5px; }
    pre { padding: 14px; overflow: auto; }
    table { width: 100%; border-collapse: collapse; margin: 16px 0; }
    th, td { border-bottom: 1px solid #e5e7eb; padding: 8px; text-align: left; }
    h1, h2 { color: #111827; }
    .muted { color: #6b7280; }
  </style>
</head>
<body>
  <h1>Cloak Cloudflare API</h1>
  <p class="muted">Cloudflare Turnstile clearance + page fetch service.</p>
  <p>OpenAPI: <a href="/openapi.json">/openapi.json</a> · Health: <a href="/health">/health</a></p>

  <h2>Endpoints</h2>
  <table>
    <tr><th>Method</th><th>Path</th><th>说明</th></tr>
    <tr><td>GET</td><td>/health</td><td>健康检查</td></tr>
    <tr><td>POST</td><td>/v1/clearance</td><td>用 CloakBrowser 解 Cloudflare，返回 cf_clearance / cookies / UA</td></tr>
    <tr><td>POST</td><td>/v1/fetch</td><td>用 cf_clearance 抓页面；render=true 用 Playwright 执行 JS</td></tr>
    <tr><td>GET</td><td>/openapi.json</td><td>OpenAPI 3.1 文档</td></tr>
  </table>

  <h2>curl 示例</h2>
  <pre>curl -s http://127.0.0.1:8790/v1/clearance \\
  -H 'content-type: application/json' \\
  -d '{"url":"https://www.clingendael.org/publications"}'</pre>
  <pre>curl -s http://127.0.0.1:8790/v1/fetch \\
  -H 'content-type: application/json' \\
  -d '{"url":"https://www.clingendael.org/publications","cf_clearance":"..."}'</pre>
  <pre>curl -s http://127.0.0.1:8790/v1/fetch \\
  -H 'content-type: application/json' \\
  -d '{"url":"https://example.com/spa","cf_clearance":"...","render":true,"format":"text"}'</pre>

  <h2>认证</h2>
  <p>设置 <code>CLOAK_API_TOKEN</code> 后，<code>/v1/*</code> 需要请求头：</p>
  <pre>Authorization: Bearer &lt;token&gt;</pre>
  <p class="muted">默认监听 127.0.0.1:8790；跨机器访问时设置 CLOAK_API_HOST=0.0.0.0 并启用 token。</p>
</body>
</html>`;

const app = Fastify({ logger: true, requestTimeout: 600_000 });
await app.register(cors, { origin: true });

const token = process.env.CLOAK_API_TOKEN?.trim();

app.addHook("onRequest", async (request, reply) => {
  if (!token || !request.url.startsWith("/v1/")) return;
  if (request.headers.authorization !== `Bearer ${token}`) {
    return reply.code(401).send({ ok: false, error: "unauthorized" });
  }
});

app.setErrorHandler((error, request, reply) => {
  request.log.error({ err: error }, "request failed");
  const message = error instanceof Error ? error.message : String(error);
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  reply
    .code(typeof statusCode === "number" ? statusCode : 500)
    .send({ ok: false, error: message });
});

app.get("/health", async () => ({
  ok: true,
  service: "cloak-api",
  version: "0.1.0",
  uptime_s: Math.round(process.uptime()),
}));

app.get("/openapi.json", async () => openapi);

app.get("/docs", async (_request, reply) => {
  reply.type("text/html; charset=utf-8").send(docsHtml);
});

app.get("/", async (_request, reply) => reply.redirect("/docs"));

app.post("/v1/clearance", async (request) => {
  const body = parseBody(ClearanceBody, request.body);
  return getCfClearance({
    url: body.url,
    proxy: body.proxy,
    rotateOnFail: body.rotate_on_fail,
    maxRotations: body.max_rotations,
    timeoutSeconds: body.timeout_seconds,
    includeHtml: body.include_html,
  });
});

app.post("/v1/fetch", async (request) => {
  const body = parseBody(FetchBody, request.body);
  return fetchPage({
    url: body.url,
    cfClearance: body.cf_clearance,
    userAgent: body.user_agent,
    proxy: body.proxy,
    format: body.format,
    render: body.render,
    waitMs: body.wait_ms,
    timeoutSeconds: body.timeout_seconds,
    maxBytes: body.max_bytes,
  });
});

const port = Number(process.env.CLOAK_API_PORT ?? "8790");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`CLOAK_API_PORT 不合法: ${process.env.CLOAK_API_PORT}`);
}
const host = process.env.CLOAK_API_HOST ?? "127.0.0.1";

await app.listen({ port, host });
console.log(`[cloak-api] listening on http://${host}:${port}/docs`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    app.close().finally(() => process.exit(0));
  });
}
