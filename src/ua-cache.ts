const MAX_ENTRIES = 100;
const userAgents = new Map<string, string>();

/** Extract the value from a bare cf_clearance or a full Cookie header. */
export function clearanceValue(input: string): string {
  const trimmed = input.trim();
  const match = trimmed.match(/(?:^|;\s*)cf_clearance=([^;]+)/i);
  return (match?.[1] ?? trimmed).trim();
}

/** Remember the UA that Cloudflare bound to a cf_clearance value. */
export function rememberClearanceUserAgent(
  cfClearance: string | null | undefined,
  userAgent: string | null | undefined,
): void {
  if (!cfClearance || !userAgent) return;
  const key = clearanceValue(cfClearance);
  if (!key) return;

  userAgents.set(key, userAgent);
  if (userAgents.size > MAX_ENTRIES) {
    const oldest = userAgents.keys().next().value;
    if (oldest) userAgents.delete(oldest);
  }
}

export function getCachedUserAgent(cfClearance: string): string | undefined {
  return userAgents.get(clearanceValue(cfClearance));
}
