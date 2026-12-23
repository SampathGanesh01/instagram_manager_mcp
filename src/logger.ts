export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.replaceAll(secret, "[REDACTED]").replaceAll(encodeURIComponent(secret), "[REDACTED]");
  }
  return out
    .replace(/(access_token(?:=|%3D|["']?\s*:\s*["']?))[^&\s"',}]+/gi, "$1[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/|=-]+/gi, "Bearer [REDACTED]");
}

export function createLogger(secrets: string[]) {
  const write = (level: string, message: string): void => {
    process.stderr.write(`${new Date().toISOString()} ${level} ${redact(message, secrets)}\n`);
  };
  return {
    info: (message: string) => write("INFO", message),
    warn: (message: string) => write("WARN", message),
    error: (message: string) => write("ERROR", message),
  };
}
