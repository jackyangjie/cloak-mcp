import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { getCfClearance } from "./clearance.js";
import { fetchPage } from "./fetch-page.js";
import { rememberClearanceUserAgent } from "./ua-cache.js";

const server = new McpServer({
  name: "cloak-clearance",
  version: "0.1.0",
});

server.registerTool(
  "get_cf_clearance",
  {
    title: "Get Cloudflare clearance",
    description:
      "Open a URL in CloakBrowser, solve a Cloudflare Turnstile challenge if present, and return cf_clearance, all cookies, and the User-Agent. The returned proxy is masked for display; do not pass it to fetch_page. For fetch_page, omit proxy to reuse CLOAK_PROXY.",
    inputSchema: {
      url: z.string().describe("Target URL (http/https)"),
      proxy: z.string().optional().describe("Proxy URL; defaults to CLOAK_PROXY"),
      rotate_on_fail: z
        .boolean()
        .optional()
        .describe("Rotate the EIP and retry when the challenge fails (requires EIP rotation config)"),
      max_rotations: z.number().int().min(0).max(10).optional().describe("Maximum EIP rotations, default 3"),
      timeout_seconds: z.number().int().min(30).max(600).optional().describe("Per-attempt solve timeout, default 120"),
      include_html: z
        .boolean()
        .optional()
        .describe("Include the rendered page HTML in the result, capped at 2MB"),
    },
  },
  async (args) => {
    try {
      const result = await getCfClearance({
        url: args.url,
        proxy: args.proxy,
        rotateOnFail: args.rotate_on_fail,
        maxRotations: args.max_rotations,
        timeoutSeconds: args.timeout_seconds,
        includeHtml: args.include_html,
      });
      rememberClearanceUserAgent(result.cf_clearance, result.user_agent);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
      };
    } catch (error) {
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              { ok: false, error: error instanceof Error ? error.message : String(error) },
              null,
              2,
            ),
          },
        ],
      };
    }
  },
);

server.registerTool(
  "fetch_page",
  {
    title: "Fetch page with cf_clearance",
    description:
      "Fetch a page with a cf_clearance cookie. Use the same proxy and user_agent that produced the clearance. By default uses plain HTTP; set render=true to run JavaScript in headless Chrome via Playwright (does not consume a CloakBrowser license). Returns raw HTML or extracted text, plus status and response metadata.",
    inputSchema: {
      url: z.string().describe("Target URL (http/https)"),
      cf_clearance: z
        .string()
        .min(1)
        .describe("cf_clearance value, or a full Cookie header containing cf_clearance"),
      user_agent: z
        .string()
        .optional()
        .describe("User-Agent used to obtain the clearance; defaults to the cached CloakBrowser UA"),
      proxy: z
        .string()
        .optional()
        .describe(
          "Optional real proxy URL. Omit it to use CLOAK_PROXY; do not pass the masked proxy returned by get_cf_clearance",
        ),
      format: z
        .enum(["html", "text"])
        .optional()
        .describe("Return raw HTML or extracted plain text, default html"),
      render: z
        .boolean()
        .optional()
        .describe("Render JavaScript in headless Chrome via Playwright instead of plain HTTP; default false and slower"),
      wait_ms: z
        .number()
        .int()
        .min(0)
        .max(30_000)
        .optional()
        .describe("Extra wait after page load in render mode, default 2000"),
      timeout_seconds: z.number().int().min(1).max(120).optional().describe("Request timeout, default 30"),
      max_bytes: z
        .number()
        .int()
        .min(1_000)
        .max(5_000_000)
        .optional()
        .describe("Maximum response body size, default 512000"),
    },
  },
  async (args) => {
    try {
      const result = await fetchPage({
        url: args.url,
        cfClearance: args.cf_clearance,
        userAgent: args.user_agent,
        proxy: args.proxy,
        format: args.format,
        render: args.render,
        waitMs: args.wait_ms,
        timeoutSeconds: args.timeout_seconds,
        maxBytes: args.max_bytes,
      });
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
      };
    } catch (error) {
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              { ok: false, error: error instanceof Error ? error.message : String(error) },
              null,
              2,
            ),
          },
        ],
      };
    }
  },
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error("[cloak-clearance] fatal:", error);
  process.exit(1);
});
