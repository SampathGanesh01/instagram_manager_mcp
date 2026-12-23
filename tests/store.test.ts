import { readFile, stat, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { JsonPostStore } from "../src/storage/jsonStore.js";
import type { Post } from "../src/types.js";
import { IG_USER_ID, IMAGE_URL, tempStorePath, TOKEN } from "./helpers.js";

const makePost = (id: string): Post => ({
  id,
  igUserId: IG_USER_ID,
  mediaType: "IMAGE",
  caption: "c",
  mediaUrl: IMAGE_URL,
  containerId: "container_1",
  processingStatus: "UNKNOWN",
  publishingStatus: "pending",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

describe("JsonPostStore", () => {
  it.each([
    "{not json",
    "",
    "[]",
    '{"version":2,"posts":[]}',
    '{"version":1,"posts":[null]}',
  ])("does not overwrite a corrupt store (%j)", async (content) => {
    const path = await tempStorePath();
    await writeFile(path, content);
    const store = new JsonPostStore(path);
    await expect(store.list()).rejects.toThrow(/corrupt/);
    await expect(store.insert(makePost("post_a"))).rejects.toThrow(/corrupt/);
    await expect(store.update("post_a", (p) => p)).rejects.toThrow(/corrupt/);
    expect(await readFile(path, "utf8")).toBe(content);
  });

  it("keeps every insert from two instances writing concurrently", async () => {
    const path = await tempStorePath();
    const stores = [new JsonPostStore(path), new JsonPostStore(path)];
    await Promise.all(Array.from({ length: 20 }, (_, i) => stores[i % 2]!.insert(makePost(`post_${i}`))));
    await expect(new JsonPostStore(path).list()).resolves.toHaveLength(20);
  });

  it("writes nothing when mutate throws, and releases the lock", async () => {
    const path = await tempStorePath();
    const store = new JsonPostStore(path);
    await store.insert(makePost("post_a"));
    const before = await readFile(path, "utf8");
    await expect(
      store.update("post_a", () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await readFile(path, "utf8")).toBe(before);
    await expect(store.update("post_a", (p) => ({ ...p, caption: "d" }))).resolves.toMatchObject({ caption: "d" });
  });

  it("throws NOT_FOUND for an unknown id", async () => {
    const store = new JsonPostStore(await tempStorePath());
    await expect(store.update("post_missing", (p) => p)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("drops unknown properties and restricts file permissions", async () => {
    const path = await tempStorePath();
    await new JsonPostStore(path).insert({ ...makePost("post_a"), accessToken: TOKEN } as Post);
    expect(await readFile(path, "utf8")).not.toContain(TOKEN);
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
  });
});
