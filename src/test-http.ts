import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";

const port = Number(process.env.CLOAK_TEST_PORT ?? "8791");
const base = `http://127.0.0.1:${port}`;
const cwd = join(import.meta.dirname, "..");

function log(step: string, message: string): void {
  console.log(`[${step}] ${message}`);
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${base}${path}`, {
    ...init,
    signal: AbortSignal.timeout(60_000),
  });
}

async function waitForHealth(child: ChildProcess, output: () => string): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`service exited early (${child.exitCode})\n${output()}`);
    }
    try {
      const response = await request("/health");
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`service did not become healthy\n${output()}`);
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, 5_000)),
  ]);
  if (child.exitCode === null) child.kill("SIGKILL");
}

const child = spawn("./run-http.sh", [], {
  cwd,
  env: {
    ...process.env,
    CLOAK_API_PORT: String(port),
    CLOAK_API_HOST: "127.0.0.1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});

let output = "";
child.stdout?.on("data", (chunk: Buffer) => {
  output += chunk.toString();
});
child.stderr?.on("data", (chunk: Buffer) => {
  output += chunk.toString();
});

try {
  log("1/4", `starting HTTP service on ${base}`);
  await waitForHealth(child, () => output);

  log("2/4", "checking health, docs and OpenAPI");
  const health = (await (await request("/health")).json()) as { ok?: boolean };
  if (health.ok !== true) throw new Error("health check failed");

  const docs = await request("/docs");
  const docsBody = await docs.text();
  if (!docs.ok || !docsBody.includes("Cloak Cloudflare API")) {
    throw new Error("docs page check failed");
  }

  const spec = (await (await request("/openapi.json")).json()) as {
    paths?: Record<string, unknown>;
  };
  if (!spec.paths?.["/v1/clearance"] || !spec.paths?.["/v1/fetch"]) {
    throw new Error("OpenAPI paths are missing");
  }

  log("3/4", "checking fetch_page HTTP mode");
  const httpResult = (await (
    await request("/v1/fetch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: "https://example.com/",
        cf_clearance: "dummy",
        format: "text",
        max_bytes: 5_000,
      }),
    })
  ).json()) as { ok?: boolean; mode?: string; status?: number };
  if (!httpResult.ok || httpResult.mode !== "http" || httpResult.status !== 200) {
    throw new Error(`HTTP mode failed: ${JSON.stringify(httpResult)}`);
  }

  log("4/4", "checking fetch_page render mode (JavaScript)");
  const renderResult = (await (
    await request("/v1/fetch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: "https://quotes.toscrape.com/js/",
        cf_clearance: "dummy",
        render: true,
        format: "text",
        wait_ms: 1_000,
        max_bytes: 20_000,
      }),
    })
  ).json()) as { ok?: boolean; mode?: string; status?: number; body?: string };

  if (
    !renderResult.ok ||
    renderResult.mode !== "browser" ||
    renderResult.status !== 200 ||
    !renderResult.body?.includes("The world as we have created it")
  ) {
    throw new Error(`render mode failed: ${JSON.stringify(renderResult).slice(0, 500)}`);
  }

  log("done", "HTTP API test passed");
} catch (error) {
  console.error(output);
  throw error;
} finally {
  await stop(child);
}
