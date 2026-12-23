import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { PublicUrlMediaSource } from "../src/media/source.js";
import { MetaInstagramClient } from "../src/meta/client.js";
import { PublishingService } from "../src/service.js";
import { JsonPostStore } from "../src/storage/jsonStore.js";
import type { Config } from "../src/types.js";

export const TOKEN = "EAAGfakeTestToken1234567890abcdef";
export const IG_USER_ID = "17840000000000001";
export const BASE = "https://graph.facebook.com/v27.0";
export const IMAGE_URL = "https://cdn.example.com/photo.jpg";
export const VIDEO_URL = "https://cdn.example.com/reel.mp4";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

export async function tempStorePath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ig-mcp-test-"));
  dirs.push(dir);
  return join(dir, "pending.json");
}

export function makeConfig(storePath: string, overrides: Partial<Config> = {}): Config {
  return {
    accessToken: TOKEN,
    igUserId: IG_USER_ID,
    apiVersion: "v27.0",
    pollSeconds: 10,
    storePath,
    requestTimeoutMs: 2000,
    ...overrides,
  };
}

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export interface Call {
  url: string;
  method: string;
  headers: Headers;
  form: URLSearchParams;
}

type Handler = () => Response | Promise<Response>;

/** In-memory stand-in for the Graph API. Handlers are replaceable per test; no network is touched. */
export function fakeMeta() {
  const calls: Call[] = [];
  let containers = 0;
  const handlers: Record<"accounts" | "create" | "status" | "publish", Handler> = {
    accounts: () => json({ data: [{ id: IG_USER_ID, username: "test_account" }] }),
    create: () => json({ id: `container_${++containers}` }),
    status: () => json({ status_code: "FINISHED" }),
    publish: () => json({ id: "media_999" }),
  };

  const fetchFn = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, headers: new Headers(init?.headers), form: new URLSearchParams(String(init?.body ?? "")) });
    const path = new URL(url).pathname;
    if (path.endsWith("/me/assigned_instagram_accounts")) return handlers.accounts();
    if (method === "POST" && path.endsWith("/media_publish")) return handlers.publish();
    if (method === "POST" && path.endsWith("/media")) return handlers.create();
    if (method === "GET") return handlers.status();
    throw new Error(`Unexpected request: ${method} ${url}`);
  });

  return {
    calls,
    handlers,
    fetchFn,
    publishCalls: () => calls.filter((c) => new URL(c.url).pathname.endsWith("/media_publish")),
  };
}

export type FakeMeta = ReturnType<typeof fakeMeta>;

/** A service wired to real client, store and media source; only fetch is fake. */
export function makeService(meta: FakeMeta, storePath: string, overrides: Partial<Config> = {}, now?: () => Date) {
  const config = makeConfig(storePath, overrides);
  const store = new JsonPostStore(storePath);
  const service = new PublishingService({
    api: new MetaInstagramClient(config, meta.fetchFn),
    store,
    media: new PublicUrlMediaSource(),
    config,
    ...(now ? { now } : {}),
  });
  return { service, store, config };
}

export async function setup(overrides: Partial<Config> = {}, now?: () => Date) {
  const meta = fakeMeta();
  const storePath = await tempStorePath();
  return { meta, storePath, ...makeService(meta, storePath, overrides, now) };
}
