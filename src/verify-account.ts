import { loadConfig, loadDotenv } from "./config.js";
import { MetaApiError } from "./errors.js";
import { redact } from "./logger.js";
import { MetaInstagramClient } from "./meta/client.js";

async function main(): Promise<void> {
  loadDotenv();
  const config = loadConfig();
  const accounts = await new MetaInstagramClient(config).getAssignedAccounts();
  const print = (line: string) => console.log(redact(line, [config.accessToken]));

  if (accounts.length === 0) {
    print("No Instagram accounts are assigned to this token. Assign the account to the system user.");
  }
  for (const account of accounts) print(`username: ${account.username}  id: ${account.id}`);

  const matches = accounts.some((account) => account.id === config.igUserId);
  print(`INSTAGRAM_USER_ID ${config.igUserId}: ${matches ? "matches an assigned account" : "DOES NOT MATCH"}`);
  if (!matches) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const token = process.env.INSTAGRAM_ACCESS_TOKEN?.trim() ?? "";
  const lines = [`Verification failed: ${error instanceof Error ? error.message : String(error)}`];
  if (error instanceof MetaApiError) {
    for (const [key, value] of Object.entries(error.details)) {
      if (value !== undefined) lines.push(`  ${key}: ${value}`);
    }
  }
  console.error(redact(lines.join("\n"), [token]));
  process.exitCode = 1;
});
