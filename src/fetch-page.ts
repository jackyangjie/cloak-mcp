import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext } from "playwright-core";
import { assertPublicHttpUrl } from "./clearance.js";
import { loadConfig, type AppConfig } from "./config.js";
import {
  clearanceValue,
  getCachedUserAgent,
  rememberClearanceUserAgent,
} from "./ua-cache.js";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

export interface FetchPageArgs {
  url: string;
  cfClearance: string;
  userAgent?: string;
  proxy?: string;
  format?: "html" | "text";
  timeoutSeconds?: number;
  maxBytes?: number;
  render?: boolean;
  waitMs?: number;
}

export interface FetchPageResult {
  ok: boolean;
  url: string;
  final_url: string;
  status: number | null;
  content_type: string;
  title?: string;
  user_agent: string;
  proxy?: string;
  format: "html" | "text";
  mode: "http" | "browser";
  bytes: number;
  truncated: boolean;
  elapsed_ms: number;
  body: string;
}

interface FetchOptions {
  proxy?: string;
  format: "html" | "text";
  timeoutSeconds: number;
  maxBytes: number;
  userAgent: string;
}

function maskProxy(proxy?: string): string | undefined {
  if (!proxy) return undefined;
  try {
    const parsed = new URL(proxy);
    if (parsed.username) parsed.username = "***";
    if (parsed.password) parsed.password = "***";
    return parsed.toString();
  } catch {
    return proxy;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function isMaskedProxy(proxy: string): boolean {
  if (proxy.includes("***")) return true;
  try {
    const parsed = new URL(proxy);
    return parsed.username === "***" || parsed.password === "***";
  } catch {
    return false;
  }
}

function buildCookieHeader(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new Error("cf_clearance is required");
  if (/[\r\n]/.test(trimmed)) throw new Error("cf_clearance must not contain newlines");
  if (/(?:^|;\s*)cf_clearance=/i.test(trimmed)) return trimmed;
  return `cf_clearance=${trimmed}`;
}

function resolveUserAgent(args: FetchPageArgs): string {
  if (args.userAgent?.trim()) return args.userAgent.trim();
  const cached = getCachedUserAgent(args.cfClearance);
  if (cached) return cached;
  return process.env.CLOAK_USER_AGENT || DEFAULT_USER_AGENT;
}

function decodeEntities(value: string): string {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
  };

  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code: string) => {
    if (code.startsWith("#")) {
      const hex = code[1]?.toLowerCase() === "x";
      const number = Number.parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(number)) return whole;
      try {
        return String.fromCodePoint(number);
      } catch {
        return whole;
      }
    }
    return named[code.toLowerCase()] ?? whole;
  });
}

function extractTitle(html: string): string | undefined {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return undefined;
  const title = decodeEntities(match[1].replace(/\s+/g, " ").trim());
  return title || undefined;
}

function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6]|tr|section|article|header|footer)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/[ \t\f\v]+/g, " ")
      .replace(/\n\s*\n+/g, "\n\n")
      .trim(),
  );
}

function capUtf8(text: string, maxBytes: number): { body: string; truncated: boolean } {
  const buffer = Buffer.from(text, "utf8");
  if (buffer.length <= maxBytes) return { body: text, truncated: false };
  return { body: buffer.subarray(0, maxBytes).toString("utf8"), truncated: true };
}

function runCurl(args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      "curl",
      args,
      { encoding: "utf8", maxBuffer: 1_000_000, timeout: 130_000 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr.trim();
          const reason = error.killed ? "timeout" : detail || `exit ${error.code ?? "unknown"}`;
          reject(new Error(`curl failed: ${reason}`));
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
}

async function readCapped(path: string, maxBytes: number): Promise<{
  body: string;
  bytes: number;
  truncated: boolean;
}> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes + 1, 0);
    const truncated = bytesRead > maxBytes;
    const used = Math.min(bytesRead, maxBytes);
    return {
      body: buffer.subarray(0, used).toString("utf8"),
      bytes: used,
      truncated,
    };
  } finally {
    await handle.close();
  }
}

async function fetchHttp(
  args: FetchPageArgs,
  options: FetchOptions,
  cookieHeader: string,
): Promise<FetchPageResult> {
  const started = Date.now();
  const dir = await mkdtemp(join(tmpdir(), "cloak-fetch-"));
  const bodyPath = join(dir, "body");

  try {
    const curlArgs = [
      "--silent",
      "--show-error",
      "--location",
      "--max-redirs",
      "5",
      "--compressed",
      "--max-time",
      String(options.timeoutSeconds),
      "--user-agent",
      options.userAgent,
      "--header",
      `Cookie: ${cookieHeader}`,
      "--output",
      bodyPath,
      "--write-out",
      "%{http_code}\n%{url_effective}\n%{content_type}",
      args.url,
    ];
    if (options.proxy) curlArgs.unshift("--proxy", options.proxy);

    const { stdout } = await runCurl(curlArgs);
    const [statusText = "0", finalUrl = args.url, contentType = ""] = stdout
      .trimEnd()
      .split("\n");
    const status = Number.parseInt(statusText, 10) || 0;

    const raw = await readCapped(bodyPath, options.maxBytes);
    const body = options.format === "text" ? htmlToText(raw.body) : raw.body;

    return {
      ok: status >= 200 && status < 400,
      url: args.url,
      final_url: finalUrl,
      status,
      content_type: contentType,
      title: extractTitle(raw.body),
      user_agent: options.userAgent,
      proxy: maskProxy(options.proxy),
      format: options.format,
      mode: "http",
      bytes: Buffer.byteLength(body, "utf8"),
      truncated: raw.truncated,
      elapsed_ms: Date.now() - started,
      body,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function playwrightProxy(
  proxy?: string,
): { server: string; username?: string; password?: string } | undefined {
  if (!proxy) return undefined;
  try {
    const parsed = new URL(proxy);
    const username = parsed.username ? decodeURIComponent(parsed.username) : undefined;
    const password = parsed.password ? decodeURIComponent(parsed.password) : undefined;
    parsed.username = "";
    parsed.password = "";
    return {
      server: parsed.toString().replace(/\/$/, ""),
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
    };
  } catch {
    return { server: proxy };
  }
}

function resolveRenderExecutable(): string | undefined {
  const configured = process.env.CLOAK_RENDER_EXECUTABLE?.trim();
  if (configured) return configured;

  for (const candidate of [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ]) {
    if (existsSync(candidate)) return candidate;
  }

  const bundled = chromium.executablePath();
  return bundled && existsSync(bundled) ? bundled : undefined;
}

function renderHeadless(): boolean {
  return (process.env.CLOAK_RENDER_HEADLESS ?? "true") !== "false";
}

async function fetchRendered(
  args: FetchPageArgs,
  options: FetchOptions,
  config: AppConfig,
): Promise<FetchPageResult> {
  const started = Date.now();
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;

  try {
    const executablePath = resolveRenderExecutable();
    if (!executablePath) {
      throw new Error("No Chrome/Chromium executable found; set CLOAK_RENDER_EXECUTABLE");
    }

    browser = await chromium.launch({
      headless: renderHeadless(),
      executablePath,
      proxy: playwrightProxy(options.proxy),
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });

    context = await browser.newContext({
      viewport: config.viewport,
      locale: "en-US",
      timezoneId: "Europe/Amsterdam",
      userAgent: options.userAgent,
      ignoreHTTPSErrors: true,
    });

    const target = new URL(args.url);
    await context.addCookies([
      {
        name: "cf_clearance",
        value: clearanceValue(args.cfClearance),
        url: `${target.origin}/`,
        httpOnly: true,
        secure: target.protocol === "https:",
        sameSite: target.protocol === "https:" ? "None" : "Lax",
      },
    ]);

    const page = await context.newPage();
    const userAgent = await page.evaluate(() => navigator.userAgent).catch(() => options.userAgent);

    const response = await page.goto(args.url, {
      waitUntil: "domcontentloaded",
      timeout: options.timeoutSeconds * 1_000,
    });

    await page
      .waitForLoadState("networkidle", { timeout: Math.min(10_000, options.timeoutSeconds * 1_000) })
      .catch(() => undefined);

    const waitMs = clamp(args.waitMs ?? 2_000, 0, 30_000);
    if (waitMs > 0) await page.waitForTimeout(waitMs);

    const status = response?.status() ?? null;
    const contentType = response?.headers()["content-type"] ?? "";
    const title = await page.title().catch(() => "");
    const raw =
      options.format === "text"
        ? await page
            .locator("body")
            .innerText({ timeout: 5_000 })
            .catch(async () => htmlToText(await page.content()))
        : await page.content();

    const capped = capUtf8(raw, options.maxBytes);

    return {
      ok: status === null ? capped.body.length > 0 : status >= 200 && status < 400,
      url: args.url,
      final_url: page.url(),
      status,
      content_type: contentType,
      title: title || undefined,
      user_agent: userAgent,
      proxy: maskProxy(options.proxy),
      format: options.format,
      mode: "browser",
      bytes: Buffer.byteLength(capped.body, "utf8"),
      truncated: capped.truncated,
      elapsed_ms: Date.now() - started,
      body: capped.body,
    };
  } finally {
    await context?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
  }
}

export async function fetchPage(args: FetchPageArgs): Promise<FetchPageResult> {
  assertPublicHttpUrl(args.url);

  const config = loadConfig();
  const requestedProxy = args.proxy?.trim();
  const proxy =
    requestedProxy && !isMaskedProxy(requestedProxy)
      ? requestedProxy
      : config.proxy;
  if (requestedProxy && isMaskedProxy(requestedProxy) && !proxy) {
    throw new Error(
      "proxy is masked; omit it or pass a real proxy (CLOAK_PROXY is not configured)",
    );
  }
  const format = args.format ?? "html";
  const timeoutSeconds = clamp(args.timeoutSeconds ?? 30, 1, 120);
  const maxBytes = clamp(args.maxBytes ?? 512_000, 1_000, 5_000_000);
  const userAgent = resolveUserAgent(args);
  if (/[\r\n]/.test(userAgent)) throw new Error("user_agent must not contain newlines");

  const cookieHeader = buildCookieHeader(args.cfClearance);
  rememberClearanceUserAgent(clearanceValue(args.cfClearance), userAgent);

  const options: FetchOptions = { proxy, format, timeoutSeconds, maxBytes, userAgent };

  if (args.render) {
    return fetchRendered(args, options, config);
  }
  return fetchHttp(args, options, cookieHeader);
}
