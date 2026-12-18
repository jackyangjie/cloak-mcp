import "dotenv/config";

export interface EipConfig {
  url: string;
  username: string;
  password: string;
  enabled: boolean;
}

export interface AppConfig {
  licenseKey?: string;
  proxy?: string;
  viewport: { width: number; height: number };
  waitMs: number;
  solveTimeoutMs: number;
  maxRotations: number;
  rotateOnFail: boolean;
  eip: EipConfig;
}

function numberFromEnv(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function loadConfig(): AppConfig {
  return {
    licenseKey: process.env.CLOAKBROWSER_LICENSE_KEY || undefined,
    proxy: process.env.CLOAK_PROXY || undefined,
    viewport: {
      width: numberFromEnv(process.env.CLOAK_VIEWPORT_WIDTH, 1440),
      height: numberFromEnv(process.env.CLOAK_VIEWPORT_HEIGHT, 1000),
    },
    waitMs: numberFromEnv(process.env.CLOAK_WAIT_MS, 12_000),
    solveTimeoutMs: numberFromEnv(process.env.CLOAK_SOLVE_TIMEOUT_MS, 120_000),
    maxRotations: numberFromEnv(process.env.CLOAK_MAX_ROTATIONS, 3),
    rotateOnFail: (process.env.CLOAK_ROTATE_ON_FAIL ?? "true") !== "false",
    eip: {
      url: (process.env.EIP_CONSOLE_URL ?? "").replace(/\/+$/, ""),
      username: process.env.EIP_CONSOLE_USER ?? "",
      password: process.env.EIP_CONSOLE_PASSWORD ?? "",
      enabled: (process.env.EIP_ROTATION_ENABLED ?? "false") === "true",
    },
  };
}
