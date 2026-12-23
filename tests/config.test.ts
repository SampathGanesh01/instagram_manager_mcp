import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { TOKEN } from "./helpers.js";

const env = { INSTAGRAM_ACCESS_TOKEN: TOKEN, INSTAGRAM_USER_ID: "123" };

describe("loadConfig", () => {
  it("applies defaults", () => {
    const config = loadConfig({ ...env });
    expect(config).toMatchObject({ accessToken: TOKEN, igUserId: "123", apiVersion: "v27.0", pollSeconds: 10 });
    expect(config.storePath).toMatch(/\.instagram-mcp[\\/]pending\.json$/);
  });

  it("reads overrides", () => {
    const config = loadConfig({
      ...env,
      INSTAGRAM_API_VERSION: "v28.0",
      PUBLISH_POLL_SECONDS: "30",
      INSTAGRAM_MCP_STORE_PATH: "/tmp/example/store.json",
    });
    expect(config).toMatchObject({ apiVersion: "v28.0", pollSeconds: 30, storePath: "/tmp/example/store.json" });
  });

  it.each<Record<string, string>>([
    { INSTAGRAM_ACCESS_TOKEN: "" },
    { INSTAGRAM_USER_ID: "" },
    { INSTAGRAM_USER_ID: "abc" },
    { INSTAGRAM_API_VERSION: "27" },
    { PUBLISH_POLL_SECONDS: "0" },
    { PUBLISH_POLL_SECONDS: "ten" },
  ])("rejects %j", (override) => {
    expect(() => loadConfig({ ...env, ...override })).toThrow();
  });

  it("does not echo a malformed token", () => {
    expect(() => loadConfig({ ...env, INSTAGRAM_ACCESS_TOKEN: "secret value" })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("secret value") }),
    );
  });
});
