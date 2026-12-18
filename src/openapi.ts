export const openapi = {
  openapi: "3.1.0",
  info: {
    title: "Cloak Cloudflare API",
    version: "0.1.0",
    description:
      "Solve Cloudflare Turnstile with CloakBrowser, then reuse the returned cf_clearance with curl or Playwright.",
  },
  servers: [{ url: "http://127.0.0.1:8790", description: "Local service" }],
  security: [{ bearerAuth: [] }],
  paths: {
    "/health": {
      get: {
        summary: "Health check",
        security: [],
        responses: {
          "200": {
            description: "Service is running",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    ok: { type: "boolean" },
                    service: { type: "string" },
                    version: { type: "string" },
                    uptime_s: { type: "number" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/v1/clearance": {
      post: {
        summary: "Get cf_clearance",
        description:
          "Open a URL in CloakBrowser, solve Cloudflare Turnstile if present, and return cf_clearance, cookies and User-Agent.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ClearanceRequest" },
            },
          },
        },
        responses: {
          "200": {
            description:
              "Clearance result. Check `ok`; a failed challenge still returns a JSON body.",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ClearanceResponse" },
              },
            },
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "500": { $ref: "#/components/responses/ServerError" },
        },
      },
    },
    "/v1/fetch": {
      post: {
        summary: "Fetch a page with cf_clearance",
        description:
          "Fetch a page over HTTP (curl) or render JavaScript with Playwright + system Chrome. The proxy and User-Agent must match the clearance.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/FetchRequest" },
            },
          },
        },
        responses: {
          "200": {
            description: "Fetch result. Check `ok` and `status`.",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/FetchResponse" },
              },
            },
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "500": { $ref: "#/components/responses/ServerError" },
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        description: "Set CLOAK_API_TOKEN on the service and send `Authorization: Bearer <token>`.",
      },
    },
    responses: {
      BadRequest: {
        description: "Invalid request body",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
          },
        },
      },
      Unauthorized: {
        description: "Missing or invalid API token",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
          },
        },
      },
      ServerError: {
        description: "Server error",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
          },
        },
      },
    },
    schemas: {
      Error: {
        type: "object",
        required: ["ok", "error"],
        properties: {
          ok: { type: "boolean", const: false },
          error: { type: "string" },
        },
      },
      ClearanceRequest: {
        type: "object",
        required: ["url"],
        properties: {
          url: { type: "string", format: "uri", description: "Target URL (http/https)" },
          proxy: {
            type: "string",
            description: "Real proxy URL; defaults to CLOAK_PROXY",
          },
          rotate_on_fail: {
            type: "boolean",
            description: "Rotate the EIP and retry when the challenge fails",
          },
          max_rotations: { type: "integer", minimum: 0, maximum: 10, default: 3 },
          timeout_seconds: { type: "integer", minimum: 30, maximum: 600, default: 120 },
          include_html: {
            type: "boolean",
            description: "Include the rendered page HTML, capped at 2MB",
          },
        },
      },
      Cookie: {
        type: "object",
        properties: {
          name: { type: "string" },
          value: { type: "string" },
          domain: { type: "string" },
          path: { type: "string" },
          expires: { type: "number" },
          httpOnly: { type: "boolean" },
          secure: { type: "boolean" },
          sameSite: { type: "string" },
        },
      },
      ClearanceResponse: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          url: { type: "string" },
          final_url: { type: "string" },
          status: { type: ["integer", "null"] },
          title: { type: "string" },
          user_agent: { type: "string" },
          proxy: { type: "string" },
          cf_clearance: { type: ["string", "null"] },
          cookies: { type: "array", items: { $ref: "#/components/schemas/Cookie" } },
          html: {
            type: "string",
            description: "Rendered page HTML when include_html=true; capped at 2MB",
          },
          elapsed_ms: { type: "integer" },
          rotations: { type: "integer" },
          eip_changes: {
            type: "array",
            items: {
              type: "object",
              properties: {
                old_ip: { type: "string" },
                new_ip: { type: "string" },
              },
            },
          },
          error: { type: "string" },
        },
      },
      FetchRequest: {
        type: "object",
        required: ["url", "cf_clearance"],
        properties: {
          url: { type: "string", format: "uri", description: "Target URL (http/https)" },
          cf_clearance: {
            type: "string",
            description: "cf_clearance value or a full Cookie header containing cf_clearance",
          },
          user_agent: {
            type: "string",
            description: "UA used to obtain the clearance; defaults to the cached/CloakBrowser UA",
          },
          proxy: {
            type: "string",
            description:
              "Real proxy URL; must match the exit IP used to obtain cf_clearance. Omit it to use CLOAK_PROXY; never pass the masked proxy returned by /v1/clearance.",
          },
          format: { type: "string", enum: ["html", "text"], default: "html" },
          render: {
            type: "boolean",
            default: false,
            description: "Execute JavaScript with Playwright + system Chrome",
          },
          wait_ms: { type: "integer", minimum: 0, maximum: 30000, default: 2000 },
          timeout_seconds: { type: "integer", minimum: 1, maximum: 120, default: 30 },
          max_bytes: {
            type: "integer",
            minimum: 1000,
            maximum: 5000000,
            default: 512000,
          },
        },
      },
      FetchResponse: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          url: { type: "string" },
          final_url: { type: "string" },
          status: { type: ["integer", "null"] },
          content_type: { type: "string" },
          title: { type: "string" },
          user_agent: { type: "string" },
          proxy: { type: "string" },
          format: { type: "string", enum: ["html", "text"] },
          mode: { type: "string", enum: ["http", "browser"] },
          bytes: { type: "integer" },
          truncated: { type: "boolean" },
          elapsed_ms: { type: "integer" },
          body: { type: "string" },
        },
      },
    },
  },
};
