import { launch } from "cloakbrowser";
import type { Browser, BrowserContext, Cookie, Page } from "playwright-core";
import type { AppConfig } from "./config.js";

export interface CookieInfo {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string;
}

export interface SolveResult {
  ok: boolean;
  url: string;
  final_url: string;
  status: number | null;
  title: string;
  user_agent: string;
  proxy?: string;
  cf_clearance: string | null;
  cookies: CookieInfo[];
  html?: string;
  elapsed_ms: number;
  error?: string;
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

function toCookieInfo(cookie: Cookie): CookieInfo {
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path,
    expires: cookie.expires,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
    sameSite: cookie.sameSite,
  };
}

async function clickChallenge(page: Page, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const clicked = new Map<string, number>();

  while (Date.now() < deadline) {
    const cookies = await page.context().cookies();
    if (cookies.some((cookie) => cookie.name === "cf_clearance")) return;

    let title = "";
    try {
      title = await page.title();
    } catch {
      // The page may be navigating after a successful challenge.
    }

    const challengeFrames = page.frames().filter((frame) => frame.url().includes("challenges.cloudflare.com"));
    if (challengeFrames.length === 0 && !title.includes("Just a moment")) return;

    for (const frame of challengeFrames) {
      const key = frame.url();
      const lastClick = clicked.get(key) ?? 0;
      if (Date.now() - lastClick < 20_000) continue;

      try {
        const box = await frame.locator("body").boundingBox();
        if (!box) continue;

        const x = box.x + 26;
        const y = box.y + box.height / 2;
        await page.mouse.move(x, y, { steps: 15 });
        await page.waitForTimeout(400);
        await page.mouse.click(x, y);
        clicked.set(key, Date.now());
        await page.waitForTimeout(3_000);
      } catch {
        // The frame can detach while the challenge is being evaluated.
      }
    }

    await page.waitForTimeout(1_000);
  }
}

export async function solveOnce(
  url: string,
  proxy: string | undefined,
  config: AppConfig,
  includeHtml = false,
): Promise<SolveResult> {
  const started = Date.now();
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;

  try {
    browser = (await launch({
      headless: false,
      proxy,
      licenseKey: config.licenseKey,
      humanize: true,
    })) as Browser;

    context = await browser.newContext({
      viewport: config.viewport,
      locale: "en-US",
      timezoneId: "Europe/Amsterdam",
    });

    const page = await context.newPage();
    // Read the UA before navigating so a redirect cannot destroy the execution context.
    const userAgent = await page.evaluate(() => navigator.userAgent);
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
    const status = response?.status() ?? null;

    await page.waitForTimeout(config.waitMs);
    await clickChallenge(page, config.solveTimeoutMs);
    await page.waitForTimeout(2_000);
    await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => undefined);

    const cookies = await context.cookies();
    const clearance = cookies.find((cookie) => cookie.name === "cf_clearance")?.value ?? null;

    let title = "";
    try {
      title = await page.title();
    } catch {
      // Ignore navigation races.
    }

    const challengeStillPresent =
      title.includes("Just a moment") ||
      page.frames().some((frame) => frame.url().includes("challenges.cloudflare.com"));

    const html = includeHtml
      ? (await page.content().catch(() => "")).slice(0, 2_000_000)
      : undefined;

    return {
      ok: !challengeStillPresent,
      url,
      final_url: page.url(),
      status,
      title,
      user_agent: userAgent,
      proxy: maskProxy(proxy),
      cf_clearance: clearance,
      cookies: cookies.map(toCookieInfo),
      ...(html !== undefined ? { html } : {}),
      elapsed_ms: Date.now() - started,
      ...(challengeStillPresent
        ? { error: "Cloudflare challenge still present after solve" }
        : {}),
    };
  } catch (error) {
    return {
      ok: false,
      url,
      final_url: "",
      status: null,
      title: "",
      user_agent: "",
      proxy: maskProxy(proxy),
      cf_clearance: null,
      cookies: [],
      elapsed_ms: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    await context?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
  }
}
