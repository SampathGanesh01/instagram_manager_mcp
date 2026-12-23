import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import type { Config } from "./types.js";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const accessToken = env.INSTAGRAM_ACCESS_TOKEN?.trim();
  if (!accessToken) throw new Error("INSTAGRAM_ACCESS_TOKEN is required.");
  if (/\s/.test(accessToken) || !/^[\x21-\x7e]+$/.test(accessToken)) {
    throw new Error("INSTAGRAM_ACCESS_TOKEN contains whitespace or invalid characters.");
  }

  const igUserId = env.INSTAGRAM_USER_ID?.trim();
  if (!igUserId) throw new Error("INSTAGRAM_USER_ID is required.");
  if (!/^\d+$/.test(igUserId)) throw new Error("INSTAGRAM_USER_ID must contain digits only.");

  const apiVersion = env.INSTAGRAM_API_VERSION?.trim() || "v27.0";
  if (!/^v\d+\.\d+$/.test(apiVersion)) {
    throw new Error("INSTAGRAM_API_VERSION must look like v27.0.");
  }

  const poll = env.PUBLISH_POLL_SECONDS?.trim() || "10";
  const pollSeconds = Number(poll);
  if (!/^\d+$/.test(poll) || !Number.isSafeInteger(pollSeconds) || pollSeconds < 1) {
    throw new Error("PUBLISH_POLL_SECONDS must be a positive integer.");
  }

  return {
    accessToken,
    igUserId,
    apiVersion,
    pollSeconds,
    storePath: env.INSTAGRAM_MCP_STORE_PATH?.trim() || join(homedir(), ".instagram-mcp", "pending.json"),
    requestTimeoutMs: 30000,
  };
}

/** Loads .env from the project root (one level above src/ or dist/), independent of cwd. */
export function loadDotenv(): void {
  // quiet: stdout output would corrupt the MCP stdio transport.
  dotenv.config({ path: fileURLToPath(new URL("../.env", import.meta.url)), quiet: true });
}
