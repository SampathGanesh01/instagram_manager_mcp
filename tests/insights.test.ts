import { describe, expect, it } from "vitest";
import { PublicUrlMediaSource } from "../src/media/source.js";
import { MetaInstagramClient } from "../src/meta/client.js";
import { PublishingService } from "../src/service.js";
import { JsonPostStore } from "../src/storage/jsonStore.js";
import { json, makeConfig, TOKEN, tempStorePath } from "./helpers.js";

async function setup(mediaInsights: () => Response) {
  const methods: string[] = [];
  const fetchFn = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    methods.push(init?.method ?? "GET");
    const url = new URL(String(input));
    if (url.pathname.endsWith("/insights")) {
      return url.searchParams.get("period") === "day"
        ? json({ data: [{ name: "reach", values: [{ value: 3, end_time: "2026-01-01T08:00:00+0000" }] }] })
        : mediaInsights();
    }
    if (url.pathname.endsWith("/media")) return json({ data: [{ id: "111", like_count: 2 }] });
    return json({ username: "test_account", followers_count: 13 });
  }) as typeof fetch;
  const config = makeConfig(await tempStorePath());
  const service = new PublishingService({
    api: new MetaInstagramClient(config, fetchFn),
    store: new JsonPostStore(config.storePath),
    media: new PublicUrlMediaSource(),
    config,
  });
  return { service, methods };
}

describe("insights", () => {
  it("returns account and post metrics using GET only", async () => {
    const { service, methods } = await setup(() => json({ data: [{ name: "reach", values: [{ value: 509 }] }] }));
    const result = await service.getInsights();
    expect(result.profile.followersCount).toBe(13);
    expect(result.dailyReach).toEqual([{ endTime: "2026-01-01T08:00:00+0000", value: 3 }]);
    expect(result.posts).toMatchObject([{ id: "111", likeCount: 2, metrics: { reach: 509 } }]);
    expect(new Set(methods)).toEqual(new Set(["GET"]));
  });

  it("reports a permission error per post without leaking the token", async () => {
    const { service } = await setup(() => json({ error: { code: 10, message: `denied ${TOKEN}` } }, 400));
    const [post] = (await service.getInsights({ mediaId: "111" })).posts;
    expect(post?.error).toContain("instagram_manage_insights");
    expect(post?.error).not.toContain(TOKEN);
  });
});
