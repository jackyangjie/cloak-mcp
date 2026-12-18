import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { loadConfig } from "./config.js";

interface CookieInfo {
  name: string;
  value: string;
}

interface ClearancePayload {
  ok: boolean;
  title: string;
  user_agent: string;
  cf_clearance: string | null;
  cookies: CookieInfo[];
  elapsed_ms: number;
  rotations: number;
  error?: string;
}

interface FetchPayload {
  ok: boolean;
  status: number | null;
  bytes: number;
  truncated: boolean;
  title?: string;
  mode?: "http" | "browser";
  error?: string;
}

const DEFAULT_URL = "https://www.clingendael.org/publications";

interface CliOptions {
  url: string;
  proxy?: string;
  noCall: boolean;
  reuse: boolean;
  fetch: boolean;
  render: boolean;
}

function printUsage(): void {
  console.log(`Usage: pnpm --filter cloak-mcp test:mcp -- [URL] [--proxy URL] [--no-call] [--reuse] [--fetch] [--render]

  URL           Target URL (default: ${DEFAULT_URL})
  --proxy URL   Override CLOAK_PROXY for the browser and the cookie-reuse check
  --no-call     Only test initialize + tools/list (fast)
  --reuse       After a successful call, fetch the URL with the returned Cookie
  --fetch       Call fetch_page over plain HTTP
  --render      Call fetch_page with render=true (JavaScript)
`);
}

function parseCli(argv: string[]): CliOptions {
  let url: string | undefined;
  let proxy: string | undefined;
  const flags = new Set<string>();

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];

    if (arg === "--proxy") {
      const value = argv[++index];
      if (!value || value.startsWith("--")) throw new Error("--proxy requires a value");
      proxy = value;
      continue;
    }
    if (arg.startsWith("--proxy=")) {
      proxy = arg.slice("--proxy=".length);
      if (!proxy) throw new Error("--proxy requires a value");
      continue;
    }
    if (arg === "--no-call" || arg === "--reuse" || arg === "--fetch" || arg === "--render") {
      flags.add(arg);
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    }
    if (arg === "--") continue; // pnpm forwards the separator itself
    if (arg.startsWith("--")) throw new Error(`Unknown option: ${arg}`);
    if (url !== undefined) throw new Error(`Unexpected argument: ${arg}`);
    url = arg;
  }

  if (proxy && !/^(https?|socks5):\/\//i.test(proxy)) {
    throw new Error("--proxy must start with http://, https://, or socks5://");
  }

  return {
    url: url ?? DEFAULT_URL,
    proxy,
    noCall: flags.has("--no-call"),
    reuse: flags.has("--reuse"),
    fetch: flags.has("--fetch"),
    render: flags.has("--render"),
  };
}

function maskProxy(proxy: string): string {
  try {
    const parsed = new URL(proxy);
    if (parsed.username) parsed.username = "***";
    if (parsed.password) parsed.password = "***";
    return parsed.toString();
  } catch {
    return proxy;
  }
}

const { url, proxy, noCall, reuse, fetch: fetchEnabled, render: renderEnabled } =
  parseCli(process.argv.slice(2));

function log(step: string, message: string): void {
  console.log(`[${step}] ${message}`);
}

async function verifyReuse(payload: ClearancePayload, proxyOverride?: string): Promise<void> {
  const config = loadConfig();
  const proxy = proxyOverride ?? config.proxy;
  if (!proxy) throw new Error("CLOAK_PROXY is not configured and --proxy was not provided");
  log("reuse", `proxy=${maskProxy(proxy)}`);

  const cookieHeader = payload.cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
  const dir = mkdtempSync(join(tmpdir(), "cloak-mcp-test-"));
  const bodyFile = join(dir, "body.html");

  try {
    const status = execFileSync(
      "curl",
      [
        "-sL",
        "--compressed",
        "--max-time",
        "60",
        "-x",
        proxy,
        "-A",
        payload.user_agent,
        "-H",
        `Cookie: ${cookieHeader}`,
        "-o",
        bodyFile,
        "-w",
        "%{http_code}",
        url,
      ],
      { encoding: "utf8" },
    );
    const body = readFileSync(bodyFile, "utf8");
    log("reuse", `status=${status} bytes=${body.length}`);
    if (status !== "200") throw new Error(`Cookie reuse returned HTTP ${status}`);
    if (body.length < 1_000) throw new Error("Cookie reuse returned an unexpectedly small body");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function verifyFetch(
  client: Client,
  payload: ClearancePayload,
  proxyOverride: string | undefined,
  render: boolean,
): Promise<void> {
  const label = render ? "fetch_page (render)" : "fetch_page (http)";
  log("fetch", `calling ${label} for ${url}`);
  const timeout = render ? 180_000 : 60_000;
  const result = await client.callTool(
    {
      name: "fetch_page",
      arguments: {
        url,
        cf_clearance: payload.cf_clearance,
        format: "html",
        ...(render ? { render: true } : {}),
        ...(proxyOverride ? { proxy: proxyOverride } : {}),
      },
    },
    undefined,
    { timeout, maxTotalTimeout: timeout },
  );

  const content = (result.content ?? []) as Array<{ type: string; text?: string }>;
  const textBlock = content.find((block) => block.type === "text");
  if (!textBlock?.text) throw new Error("fetch_page returned no text content");

  const data = JSON.parse(textBlock.text) as FetchPayload;
  log(
    "fetch",
    JSON.stringify({
      ok: data.ok,
      mode: data.mode,
      status: data.status,
      bytes: data.bytes,
      truncated: data.truncated,
      title: data.title,
      error: data.error,
    }),
  );
  if (!data.ok) throw new Error(`fetch_page failed: ${data.error ?? `HTTP ${data.status}`}`);
  if (data.status !== 200) throw new Error(`fetch_page returned HTTP ${data.status}`);
  if (data.mode !== (render ? "browser" : "http")) {
    throw new Error(`fetch_page returned unexpected mode: ${data.mode}`);
  }
  if (data.bytes < 1_000) throw new Error("fetch_page returned an unexpectedly small body");
}

async function main(): Promise<void> {
  const transport = new StdioClientTransport({
    command: "./run.sh",
    // src/ when run with tsx, dist/ when run from the build; both have run.sh one level up.
    cwd: join(import.meta.dirname, ".."),
    stderr: "pipe",
  });

  transport.stderr?.on("data", (chunk: Buffer) => {
    process.stderr.write(chunk);
  });

  const client = new Client({ name: "cloak-mcp-test", version: "0.1.0" });

  try {
    log("1/6", "connecting to MCP server (stdio)");
    await client.connect(transport);

    log("2/6", "listing tools");
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name);
    log("2/6", `tools: ${names.join(", ")}`);
    if (!names.includes("get_cf_clearance")) {
      throw new Error("get_cf_clearance is not registered");
    }
    if (!names.includes("fetch_page")) {
      throw new Error("fetch_page is not registered");
    }

    if (noCall) {
      log("3/6", "skipped tool call (--no-call)");
      log("4/6", "skipped cookie reuse");
      log("5/6", "skipped fetch_page HTTP");
      log("6/6", "skipped fetch_page render");
      log("done", "MCP service test passed");
      return;
    }

    if (proxy) log("3/6", `proxy override: ${maskProxy(proxy)}`);
    log("3/6", `calling get_cf_clearance for ${url} (this can take 1-2 minutes)`);
    const result = await client.callTool(
      {
        name: "get_cf_clearance",
        arguments: {
          url,
          rotate_on_fail: false,
          ...(proxy ? { proxy } : {}),
        },
      },
      undefined,
      { timeout: 300_000, maxTotalTimeout: 300_000 },
    );

    const content = (result.content ?? []) as Array<{ type: string; text?: string }>;
    const textBlock = content.find((block) => block.type === "text");
    if (!textBlock?.text) {
      throw new Error("tool returned no text content");
    }

    const payload = JSON.parse(textBlock.text) as ClearancePayload;
    log(
      "3/6",
      JSON.stringify({
        ok: payload.ok,
        title: payload.title,
        cf_clearance: payload.cf_clearance ? "present" : null,
        elapsed_ms: payload.elapsed_ms,
        rotations: payload.rotations,
        error: payload.error,
      }),
    );

    if (!payload.ok) throw new Error(`tool failed: ${payload.error ?? "unknown error"}`);
    if (!payload.cf_clearance) throw new Error("tool succeeded without cf_clearance");

    if (reuse) {
      log("4/6", "verifying cookie reuse with curl");
      await verifyReuse(payload, proxy);
    } else {
      log("4/6", "skipped cookie reuse (pass --reuse to enable)");
    }

    if (fetchEnabled) {
      log("5/6", "verifying fetch_page (http)");
      await verifyFetch(client, payload, proxy, false);
    } else {
      log("5/6", "skipped fetch_page HTTP (pass --fetch to enable)");
    }

    if (renderEnabled) {
      log("6/6", "verifying fetch_page (render)");
      await verifyFetch(client, payload, proxy, true);
    } else {
      log("6/6", "skipped fetch_page render (pass --render to enable)");
    }

    log("done", "MCP service test passed");
  } finally {
    await client.close().catch(() => undefined);
  }
}

main().catch((error) => {
  console.error("[failed]", error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
