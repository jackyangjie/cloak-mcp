import { loadConfig, type AppConfig } from "./config.js";
import { EipClient } from "./eip.js";
import { solveOnce, type SolveResult } from "./solver.js";

export interface GetCfClearanceArgs {
  url: string;
  proxy?: string;
  rotateOnFail?: boolean;
  maxRotations?: number;
  timeoutSeconds?: number;
  includeHtml?: boolean;
}

export interface EipChangeInfo {
  old_ip?: string;
  new_ip?: string;
}

export interface ClearanceResult extends SolveResult {
  rotations: number;
  eip_changes: EipChangeInfo[];
}

class Mutex {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn, fn);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

const solveMutex = new Mutex();

export function assertPublicHttpUrl(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http/https URLs are supported");
  }
  if ((process.env.CLOAK_ALLOW_PRIVATE ?? "false") === "true") return;

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isPrivate =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "::1" ||
    host === "0.0.0.0" ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (isPrivate) {
    throw new Error("Refusing to fetch a private/loopback address (set CLOAK_ALLOW_PRIVATE=true to override)");
  }
}

function withOverrides(config: AppConfig, args: GetCfClearanceArgs): AppConfig {
  if (args.timeoutSeconds !== undefined) {
    config.solveTimeoutMs = Math.max(30, Math.min(600, args.timeoutSeconds)) * 1_000;
  }
  if (args.maxRotations !== undefined) {
    config.maxRotations = Math.max(0, Math.min(10, Math.floor(args.maxRotations)));
  }
  return config;
}

export async function getCfClearance(args: GetCfClearanceArgs): Promise<ClearanceResult> {
  assertPublicHttpUrl(args.url);
  const config = withOverrides(loadConfig(), args);
  const proxy = args.proxy ?? config.proxy;
  const rotateOnFail = (args.rotateOnFail ?? config.rotateOnFail) && config.eip.enabled;

  return solveMutex.run(async () => {
    const eipChanges: EipChangeInfo[] = [];
    const maxAttempts = rotateOnFail ? config.maxRotations : 0;
    let last: SolveResult | undefined;

    for (let attempt = 0; attempt <= maxAttempts; attempt++) {
      last = await solveOnce(args.url, proxy, config, args.includeHtml);
      if (last.ok) {
        return { ...last, rotations: eipChanges.length, eip_changes: eipChanges };
      }

      if (!rotateOnFail || attempt === maxAttempts) break;

      const eip = new EipClient(config.eip);
      try {
        const change = await eip.change();
        const oldIp = change.extra?.old_ip;
        const newIp = change.extra?.new_ip;
        if (!change.ok || !newIp) {
          last.error = `EIP change failed: ${change.steps.map((step) => `${step.name}=${step.ok}`).join(", ")}`;
          break;
        }
        const ready = await eip.waitForIp(newIp);
        eipChanges.push({ old_ip: oldIp, new_ip: newIp });
        if (!ready) {
          last.error = `EIP changed to ${newIp}, but it did not become active in time`;
          break;
        }
        // Give the proxy a moment to pick up the new outbound address.
        await new Promise((resolve) => setTimeout(resolve, 3_000));
      } catch (error) {
        last.error = `EIP rotation failed: ${error instanceof Error ? error.message : String(error)}`;
        break;
      }
    }

    return {
      ...(last as SolveResult),
      rotations: eipChanges.length,
      eip_changes: eipChanges,
    };
  });
}
