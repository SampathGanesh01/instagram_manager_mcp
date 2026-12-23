import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";
import { IMAGE_URL, json, setup, TOKEN, VIDEO_URL } from "./helpers.js";

const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
});

async function connect() {
  const context = await setup();
  const server = createServer(context.service, { secrets: [TOKEN], pollSeconds: 10 });
  const client = new Client({ name: "test", version: "1.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await client.connect(clientSide);
  clients.push(client);

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text: string }>;
    expect(content).toHaveLength(1);
    expect(content[0]!.type).toBe("text");
    const text = content[0]!.text;
    return { isError: result.isError === true, text, body: JSON.parse(text) };
  };
  return { ...context, client, call };
}

describe("MCP end to end", () => {
  it("lists exactly the seven tools with their input fields", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    const fields = Object.fromEntries(tools.map((t) => [t.name, Object.keys(t.inputSchema.properties ?? {}).sort()]));
    expect(fields).toEqual({
      instagram_get_account: [],
      instagram_prepare_photo: ["caption", "image_url"],
      instagram_prepare_reel: ["caption", "share_to_feed", "video_url"],
      instagram_list_pending_posts: ["include_published"],
      instagram_get_publish_status: ["post_id"],
      instagram_publish_approved_post: ["approval_phrase", "post_id"],
      instagram_get_insights: ["limit", "media_id"],
    });
  });

  it("goes from prepare to publish", async () => {
    const { call, meta } = await connect();
    expect((await call("instagram_get_account")).body).toMatchObject({ username: "test_account" });

    const prepared = await call("instagram_prepare_photo", { image_url: IMAGE_URL, caption: "Hi" });
    expect(prepared.isError).toBe(false);
    expect(prepared.body).toMatchObject({ publishing_status: "pending", media_type: "IMAGE" });
    const post_id = prepared.body.post_id as string;
    expect(post_id).toMatch(/^post_/);
    expect(meta.publishCalls()).toHaveLength(0);

    const listed = await call("instagram_list_pending_posts");
    expect(listed.body).toMatchObject({ count: 1, posts: [{ post_id }] });

    const status = await call("instagram_get_publish_status", { post_id });
    expect(status.body).toMatchObject({ processing_status: "FINISHED", publishing_status: "pending" });

    const refused = await call("instagram_publish_approved_post", { post_id, approval_phrase: "ok" });
    expect(refused.isError).toBe(true);
    expect(refused.body.error.code).toBe("APPROVAL_REQUIRED");

    const published = await call("instagram_publish_approved_post", { post_id, approval_phrase: "PUBLISH" });
    expect(published.isError).toBe(false);
    expect(published.body).toMatchObject({ post_id, publishing_status: "published", media_id: "media_999" });
    expect(meta.publishCalls()).toHaveLength(1);

    expect((await call("instagram_list_pending_posts")).body).toMatchObject({ count: 0, posts: [] });
    expect((await call("instagram_list_pending_posts", { include_published: true })).body.count).toBe(1);
  });

  it("prepares a reel with share_to_feed", async () => {
    const { call, meta } = await connect();
    const result = await call("instagram_prepare_reel", { video_url: VIDEO_URL, caption: "R", share_to_feed: false });
    expect(result.body).toMatchObject({ media_type: "REELS", share_to_feed: false });
    expect(meta.calls[0]!.form.get("share_to_feed")).toBe("false");
  });

  it("2.2 reports an invalid token as code 190 without the token in the output", async () => {
    const { call, meta } = await connect();
    meta.handlers.accounts = () =>
      json({ error: { message: `Bad token ${TOKEN}`, type: "OAuthException", code: 190 } }, 401);
    const result = await call("instagram_get_account");
    expect(result.isError).toBe(true);
    expect(result.body.error).toMatchObject({ code: 190, message: expect.any(String) });
    expect(result.text).not.toContain(TOKEN);
  });

  it("returns structured errors for unknown ids and bad URLs", async () => {
    const { call } = await connect();
    const missing = await call("instagram_get_publish_status", { post_id: "post_missing" });
    expect(missing.isError).toBe(true);
    expect(missing.body.error.code).toBe("NOT_FOUND");
    const bad = await call("instagram_prepare_photo", { image_url: "https://localhost/a.jpg", caption: "x" });
    expect(bad.isError).toBe(true);
    expect(bad.body.error.code).toBe("INVALID_INPUT");
  });
});
