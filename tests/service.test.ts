import { readdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { MetaApiError } from "../src/errors.js";
import {
  BASE,
  IG_USER_ID,
  IMAGE_URL,
  json,
  makeService,
  setup,
  TOKEN,
  VIDEO_URL,
  type FakeMeta,
} from "./helpers.js";

const photo = { imageUrl: IMAGE_URL, caption: "Hello #world" };

/** Holds status responses until `count` of them are waiting, so callers race for the publish claim. */
function statusBarrier(meta: FakeMeta, count: number): void {
  let waiting = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  meta.handlers.status = async () => {
    if (++waiting === count) release();
    await gate;
    return json({ status_code: "FINISHED" });
  };
}

const metaError = (error: Record<string, unknown>, status: number) => () => json({ error }, status);

describe("1. account discovery", () => {
  it("1.1 returns the configured account using a Bearer header", async () => {
    const { service, meta } = await setup();
    await expect(service.getAccount()).resolves.toEqual({ username: "test_account", instagramUserId: IG_USER_ID });
    expect(meta.calls).toHaveLength(1);
    const call = meta.calls[0]!;
    expect(call.url).toBe(`${BASE}/me/assigned_instagram_accounts?fields=id,username`);
    expect(call.method).toBe("GET");
    expect(call.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(call.url).not.toContain(TOKEN);
  });

  it("1.2 rejects with ACCOUNT_MISMATCH when the configured id is not assigned", async () => {
    const { service } = await setup({ igUserId: "1234567890" });
    await expect(service.getAccount()).rejects.toMatchObject({ code: "ACCOUNT_MISMATCH" });
  });
});

describe("2. invalid access token", () => {
  it("2.1 surfaces code 190 without leaking the token", async () => {
    const { service, meta } = await setup();
    meta.handlers.accounts = metaError(
      { message: `Invalid OAuth access token: ${TOKEN}`, type: "OAuthException", code: 190, fbtrace_id: "trace1" },
      401,
    );
    const error: unknown = await service.getAccount().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MetaApiError);
    const metaErr = error as MetaApiError;
    expect(metaErr.details).toMatchObject({ code: 190, httpStatus: 401, outcomeUnknown: false });
    const rendered = [metaErr.message, metaErr.stack, JSON.stringify(metaErr.details), String(metaErr.cause)].join("\n");
    expect(rendered).not.toContain(TOKEN);
  });
});

describe("3. photo container creation", () => {
  it("3.1 posts a form-encoded container request and does not publish", async () => {
    const { service, meta, store } = await setup();
    const post = await service.preparePhoto(photo);

    expect(meta.calls).toHaveLength(1);
    const call = meta.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe(`${BASE}/${IG_USER_ID}/media`);
    expect(call.headers.get("content-type")).toContain("application/x-www-form-urlencoded");
    expect(Object.fromEntries(call.form)).toEqual({ image_url: IMAGE_URL, caption: "Hello #world" });
    expect(meta.publishCalls()).toHaveLength(0);

    expect(post.id).toMatch(/^post_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(post).toMatchObject({ mediaType: "IMAGE", containerId: "container_1", publishingStatus: "pending" });
    await expect(store.get(post.id)).resolves.toEqual(post);
  });

  it("3.2 rejects a bad URL or over-limit caption before calling Meta", async () => {
    const { service, meta, store } = await setup();
    const bad = [
      { imageUrl: "http://cdn.example.com/a.jpg", caption: "x" },
      { imageUrl: IMAGE_URL, caption: "a".repeat(2201) },
      { imageUrl: IMAGE_URL, caption: "#t ".repeat(31) },
      { imageUrl: IMAGE_URL, caption: "@u ".repeat(21) },
    ];
    for (const input of bad) {
      await expect(service.preparePhoto(input)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
    expect(meta.calls).toHaveLength(0);
    await expect(store.list()).resolves.toEqual([]);
  });

  it("3.3 stores nothing when Meta rejects the container", async () => {
    const { service, meta, store } = await setup();
    meta.handlers.create = metaError({ message: "Bad media", code: 100 }, 400);
    await expect(service.preparePhoto(photo)).rejects.toBeInstanceOf(MetaApiError);
    await expect(store.list()).resolves.toEqual([]);
  });
});

describe("4. reel container creation", () => {
  it("4.1 sends media_type=REELS with share_to_feed defaulting to true", async () => {
    const { service, meta } = await setup();
    const post = await service.prepareReel({ videoUrl: VIDEO_URL, caption: "Reel" });
    const call = meta.calls[0]!;
    expect(call.url).toBe(`${BASE}/${IG_USER_ID}/media`);
    expect(Object.fromEntries(call.form)).toEqual({
      media_type: "REELS",
      video_url: VIDEO_URL,
      caption: "Reel",
      share_to_feed: "true",
    });
    expect(post).toMatchObject({ mediaType: "REELS", shareToFeed: true, publishingStatus: "pending" });
    expect(meta.publishCalls()).toHaveLength(0);
  });

  it("4.2 honours share_to_feed=false", async () => {
    const { service, meta } = await setup();
    const post = await service.prepareReel({ videoUrl: VIDEO_URL, caption: "Reel", shareToFeed: false });
    expect(meta.calls[0]!.form.get("share_to_feed")).toBe("false");
    expect(post.shareToFeed).toBe(false);
  });
});

describe("5. container processing", () => {
  it("5.1 IN_PROGRESS blocks publishing and the post stays pending until FINISHED", async () => {
    const { service, meta, store } = await setup();
    const post = await service.preparePhoto(photo);
    meta.handlers.status = () => json({ status_code: "IN_PROGRESS" });

    await expect(service.getPublishStatus(post.id)).resolves.toMatchObject({
      processingStatus: "IN_PROGRESS",
      publishingStatus: "pending",
    });
    await expect(service.publishApprovedPost(post.id, "PUBLISH")).rejects.toMatchObject({ code: "NOT_FINISHED" });
    expect(meta.publishCalls()).toHaveLength(0);
    await expect(store.get(post.id)).resolves.toMatchObject({ publishingStatus: "pending" });

    meta.handlers.status = () => json({ status_code: "FINISHED" });
    await expect(service.publishApprovedPost(post.id, "PUBLISH")).resolves.toMatchObject({
      publishingStatus: "published",
    });
  });

  it("5.2 a failed status read before publishing leaves the post pending, not unknown", async () => {
    const { service, meta, store } = await setup();
    const post = await service.preparePhoto(photo);
    meta.handlers.status = () => {
      throw new TypeError("fetch failed");
    };
    const error: unknown = await service.publishApprovedPost(post.id, "PUBLISH").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MetaApiError);
    expect((error as MetaApiError).details.outcomeUnknown).toBe(false);
    expect(meta.publishCalls()).toHaveLength(0);
    await expect(store.get(post.id)).resolves.toMatchObject({ publishingStatus: "pending" });
  });
});

describe.each([
  { title: "6. failed media processing", n: 6, statusCode: "ERROR", final: "failed" },
  { title: "7. expired containers", n: 7, statusCode: "EXPIRED", final: "expired" },
])("$title", ({ n, statusCode, final }) => {
  it(`${n}.1 getPublishStatus marks ${statusCode} as ${final} and publishing is refused`, async () => {
    const { service, meta, store } = await setup();
    const post = await service.preparePhoto(photo);
    meta.handlers.status = () => json({ status_code: statusCode, status: "details from Meta" });

    await expect(service.getPublishStatus(post.id)).resolves.toMatchObject({
      publishingStatus: final,
      processingStatus: statusCode,
    });
    await expect(service.publishApprovedPost(post.id, "PUBLISH")).rejects.toMatchObject({ code: "NOT_PENDING" });
    await expect(store.get(post.id)).resolves.toMatchObject({ publishingStatus: final });
    expect(meta.publishCalls()).toHaveLength(0);
  });

  it(`${n}.2 ${statusCode} discovered at publish time is persisted without publishing`, async () => {
    const { service, meta, store } = await setup();
    const post = await service.preparePhoto(photo);
    meta.handlers.status = () => json({ status_code: statusCode });
    await expect(service.publishApprovedPost(post.id, "PUBLISH")).rejects.toMatchObject({ code: "NOT_PENDING" });
    await expect(store.get(post.id)).resolves.toMatchObject({ publishingStatus: final });
    expect(meta.publishCalls()).toHaveLength(0);
  });
});

describe("7. expired containers (local age)", () => {
  it("7.3 pending posts older than 24 hours are listed as expired", async () => {
    let time = Date.parse("2026-01-01T00:00:00Z");
    const { service } = await setup({}, () => new Date(time));
    const post = await service.preparePhoto(photo);
    time += 25 * 60 * 60 * 1000;
    const listed = await service.listPendingPosts();
    expect(listed).toEqual([expect.objectContaining({ id: post.id, publishingStatus: "expired" })]);
    await expect(service.publishApprovedPost(post.id, "PUBLISH")).rejects.toMatchObject({ code: "NOT_PENDING" });
  });
});

describe("8. publishing without approval", () => {
  it.each(["", "publish", "Publish", "PUBLISH ", " PUBLISH", "yes"])(
    "8.1 phrase %j is refused with no API call",
    async (phrase) => {
      const { service, meta, store } = await setup();
      const post = await service.preparePhoto(photo);
      meta.calls.length = 0;
      await expect(service.publishApprovedPost(post.id, phrase)).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
      expect(meta.calls).toHaveLength(0);
      await expect(store.get(post.id)).resolves.toEqual(post);
    },
  );
});

describe("9. invalid post id", () => {
  it.each(["post_00000000-0000-0000-0000-000000000000", "nope", ""])(
    "9.1 id %j yields NOT_FOUND with no API call",
    async (id) => {
      const { service, meta } = await setup();
      await expect(service.getPublishStatus(id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(service.publishApprovedPost(id, "PUBLISH")).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(meta.calls).toHaveLength(0);
    },
  );
});

describe("10. successful publishing", () => {
  it("10.1 checks status, publishes the container and records the media id", async () => {
    const { service, meta, store } = await setup();
    const post = await service.preparePhoto(photo);
    meta.calls.length = 0;
    const published = await service.publishApprovedPost(post.id, "PUBLISH");

    expect(published).toMatchObject({ publishingStatus: "published", mediaId: "media_999" });
    expect(published.publishedAt).toEqual(expect.any(String));
    expect(meta.calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    const call = meta.publishCalls()[0]!;
    expect(call.url).toBe(`${BASE}/${IG_USER_ID}/media_publish`);
    expect(Object.fromEntries(call.form)).toEqual({ creation_id: post.containerId });
    await expect(store.get(post.id)).resolves.toEqual(published);
    await expect(service.listPendingPosts()).resolves.toEqual([]);
    await expect(service.listPendingPosts(true)).resolves.toHaveLength(1);
  });

  it("10.2 refuses a post prepared for a different account", async () => {
    const { service, meta, storePath } = await setup();
    const post = await service.preparePhoto(photo);
    const other = makeService(meta, storePath, { igUserId: "555" }).service;
    await expect(other.publishApprovedPost(post.id, "PUBLISH")).rejects.toMatchObject({ code: "ACCOUNT_MISMATCH" });
    expect(meta.publishCalls()).toHaveLength(0);
  });
});

describe("11. duplicate publishing prevention", () => {
  it("11.1 a second sequential publish is refused", async () => {
    const { service, meta } = await setup();
    const post = await service.preparePhoto(photo);
    await service.publishApprovedPost(post.id, "PUBLISH");
    await expect(service.publishApprovedPost(post.id, "PUBLISH")).rejects.toMatchObject({ code: "NOT_PENDING" });
    expect(meta.publishCalls()).toHaveLength(1);
  });

  it.each([
    { label: "one service", separate: false },
    { label: "two store instances on the same file", separate: true },
  ])("11.2 concurrent publishes through $label call media_publish exactly once", async ({ separate }) => {
    const { service, meta, storePath } = await setup();
    const second = separate ? makeService(meta, storePath).service : service;
    const post = await service.preparePhoto(photo);
    statusBarrier(meta, 2);

    const results = await Promise.allSettled([
      service.publishApprovedPost(post.id, "PUBLISH"),
      second.publishApprovedPost(post.id, "PUBLISH"),
    ]);

    expect(meta.publishCalls()).toHaveLength(1);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(["NOT_PENDING", "PUBLISH_UNKNOWN"]).toContain((rejected.reason as { code: string }).code);
  });

  it.each([
    {
      label: "network failure",
      handler: (): Response => {
        throw new TypeError("socket hang up");
      },
    },
    {
      label: "timeout",
      handler: (): Response => {
        throw new DOMException("timed out", "TimeoutError");
      },
    },
    { label: "HTTP 500", handler: () => new Response("oops", { status: 500 }) },
    { label: "transient Meta error", handler: metaError({ message: "temp", code: 2, is_transient: true }, 400) },
    { label: "success response without id", handler: () => json({}) },
  ])("11.3 ambiguous outcome ($label) becomes publish_unknown and is never retried", async ({ handler }) => {
    const { service, meta, store, storePath } = await setup();
    const post = await service.preparePhoto(photo);
    meta.handlers.publish = handler;

    await expect(service.publishApprovedPost(post.id, "PUBLISH")).rejects.toMatchObject({ code: "PUBLISH_UNKNOWN" });
    await expect(store.get(post.id)).resolves.toMatchObject({ publishingStatus: "publish_unknown" });

    meta.handlers.publish = () => json({ id: "media_2" });
    const restarted = makeService(meta, storePath).service;
    await expect(restarted.publishApprovedPost(post.id, "PUBLISH")).rejects.toMatchObject({ code: "PUBLISH_UNKNOWN" });
    await restarted.getPublishStatus(post.id);
    await expect(store.get(post.id)).resolves.toMatchObject({ publishingStatus: "publish_unknown" });
    expect(meta.publishCalls()).toHaveLength(1);
  });

  it("11.4 a definite Meta rejection returns the post to pending and rethrows", async () => {
    const { service, meta, store } = await setup();
    const post = await service.preparePhoto(photo);
    meta.handlers.publish = metaError({ message: "Rate limit", code: 4 }, 400);
    await expect(service.publishApprovedPost(post.id, "PUBLISH")).rejects.toBeInstanceOf(MetaApiError);
    await expect(store.get(post.id)).resolves.toMatchObject({ publishingStatus: "pending" });
    expect(meta.publishCalls()).toHaveLength(1);
  });

  it("11.5 container status PUBLISHED reconciles an unknown outcome", async () => {
    const { service, meta } = await setup();
    const post = await service.preparePhoto(photo);
    meta.handlers.publish = () => new Response("", { status: 502 });
    await expect(service.publishApprovedPost(post.id, "PUBLISH")).rejects.toMatchObject({ code: "PUBLISH_UNKNOWN" });
    meta.handlers.status = () => json({ status_code: "PUBLISHED" });
    await expect(service.getPublishStatus(post.id)).resolves.toMatchObject({ publishingStatus: "published" });
    expect(meta.publishCalls()).toHaveLength(1);
  });
});

describe("12. persistence after restart", () => {
  it("12.1 a new store and service can publish a post prepared earlier", async () => {
    const { service, meta, storePath } = await setup();
    const post = await service.prepareReel({ videoUrl: VIDEO_URL, caption: "Later", shareToFeed: false });

    const restarted = makeService(meta, storePath);
    await expect(restarted.store.get(post.id)).resolves.toEqual(post);
    await expect(restarted.service.listPendingPosts()).resolves.toEqual([post]);
    await restarted.service.publishApprovedPost(post.id, "PUBLISH");

    const again = makeService(meta, storePath).service;
    await expect(again.publishApprovedPost(post.id, "PUBLISH")).rejects.toMatchObject({ code: "NOT_PENDING" });
    expect(meta.publishCalls()).toHaveLength(1);
  });

  it("12.2 the token never reaches disk, even via error text, and no temp or lock files remain", async () => {
    const { service, meta, storePath } = await setup();
    const post = await service.preparePhoto(photo);
    meta.handlers.publish = () => {
      throw new TypeError(`connect failed, Authorization: Bearer ${TOKEN}`);
    };
    const error: unknown = await service.publishApprovedPost(post.id, "PUBLISH").catch((e: unknown) => e);
    expect((error as Error).message).not.toContain(TOKEN);
    expect(await readFile(storePath, "utf8")).not.toContain(TOKEN);
    expect(await readdir(dirname(storePath))).toEqual(["pending.json"]);
  });
});
