import type { EipConfig } from "./config.js";

export interface EipInfo {
  ip: string;
  status: string;
  bandwidth: string;
  allocation_id: string;
  charge_type: string;
}

export interface EipStatus {
  instance_name: string;
  instance_id: string;
  region: string;
  eip: EipInfo | null;
}

export interface EipStep {
  name: string;
  detail: string;
  ok: boolean;
}

export interface EipChangeResult {
  ok: boolean;
  steps: EipStep[];
  extra?: {
    old_ip?: string;
    new_ip?: string;
  };
}

/**
 * Client for the EIP console (Basic auth).
 * Only works when the proxy exits through the EIP controlled by this console.
 */
export class EipClient {
  private readonly auth: string;

  constructor(private readonly config: EipConfig) {
    this.auth = "Basic " + Buffer.from(`${config.username}:${config.password}`).toString("base64");
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    if (!this.config.url) throw new Error("EIP_CONSOLE_URL is not configured");
    const response = await fetch(`${this.config.url}${path}`, {
      ...init,
      headers: {
        Authorization: this.auth,
        Accept: "application/json",
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(240_000),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`EIP console ${path} returned ${response.status}: ${body.slice(0, 200)}`);
    }
    return (await response.json()) as T;
  }

  status(): Promise<EipStatus> {
    return this.request<EipStatus>("/api/status");
  }

  change(): Promise<EipChangeResult> {
    return this.request<EipChangeResult>("/api/change", {
      method: "POST",
      headers: { "X-Requested-With": "fetch" },
    });
  }

  async waitForIp(expectedIp: string, timeoutMs = 90_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const status = await this.status();
        if (status.eip?.ip === expectedIp) return true;
      } catch {
        // The console or the proxy may be briefly unavailable while the EIP changes.
      }
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
    return false;
  }
}
