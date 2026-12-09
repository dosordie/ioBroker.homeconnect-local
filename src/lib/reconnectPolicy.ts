export function isExpectedOfflineError(message: string): boolean {
  return [
    "EHOSTUNREACH",
    "ENETUNREACH",
    "EHOSTDOWN",
    "ETIMEDOUT",
    "ECONNREFUSED",
    "Timeout while connecting",
    "Duplicate connection to this deviceID detected",
  ].some(marker => message.includes(marker));
}

export function connectionFailureLogLevel(message: string, reconnectFailures: number): "info" | "warn" | "debug" {
  if (reconnectFailures > 1) return "debug";
  return isExpectedOfflineError(message) ? "info" : "warn";
}

export function connectionFailureLogMessage(haId: string, message: string, reconnectFailures: number): string {
  if (reconnectFailures > 1) return `${haId}: still offline, retrying: ${message}`;
  return isExpectedOfflineError(message) ? `${haId}: offline: ${message}` : `${haId}: connection failed: ${message}`;
}

// Retain the configured interval for appliances that normally go offline when switched off.
// Back off unexpected failures only, without exceeding five minutes (unless the configured
// base interval is already higher).
export function reconnectDelaySeconds(configured: unknown, failures: number, error?: string): number {
  const parsed = Number(configured ?? 30);
  const base = Number.isFinite(parsed) ? Math.max(5, parsed) : 30;
  if (!error || isExpectedOfflineError(error)) return base;
  return Math.min(Math.max(300, base), base * 2 ** Math.min(10, Math.max(0, failures - 1)));
}
