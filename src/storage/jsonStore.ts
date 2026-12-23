import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { PostError } from "../errors.js";
import type { Post, PostStore } from "../types.js";

const LOCK_TIMEOUT_MS = 10_000;

export class JsonPostStore implements PostStore {
  private readonly lockPath: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly filePath: string) {
    this.lockPath = `${filePath}.lock`;
  }

  async insert(post: Post): Promise<void> {
    const record = toRecord(post);
    await this.locked(async () => {
      const posts = await this.read();
      if (posts.some((p) => p.id === record.id)) throw new Error(`Post already exists: ${record.id}`);
      await this.write([...posts, record]);
    });
  }

  async get(id: string): Promise<Post | undefined> {
    return (await this.read()).find((p) => p.id === id);
  }

  // Reads need no lock: rename() means readers see either the old file or the new one.
  async list(): Promise<Post[]> {
    return this.read();
  }

  async update(id: string, mutate: (current: Post) => Post): Promise<Post> {
    return this.locked(async () => {
      const posts = await this.read();
      const index = posts.findIndex((p) => p.id === id);
      const current = posts[index];
      if (!current) throw new PostError("NOT_FOUND", `Post not found: ${id}`);
      const next = toRecord(mutate({ ...current }));
      if (next.id !== id) throw new Error(`Post id cannot be changed: ${id}`);
      posts[index] = next;
      await this.write(posts);
      return next;
    });
  }

  private async read(): Promise<Post[]> {
    let text: string;
    try {
      text = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      // The parser's message quotes file contents, so it is deliberately dropped.
      throw this.corrupt();
    }
    if (!isStoreFile(data)) throw this.corrupt();
    return data.posts;
  }

  private corrupt(): Error {
    return new Error(
      `Post store is corrupt or has an unsupported format: ${this.filePath}. ` +
        "It was left untouched; repair or move it before retrying.",
    );
  }

  private async write(posts: Post[]): Promise<void> {
    const tempPath = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      const file = await open(tempPath, "wx", 0o600);
      try {
        await file.writeFile(`${JSON.stringify({ version: 1, posts }, null, 2)}\n`, "utf8");
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(tempPath, this.filePath);
    } finally {
      await rm(tempPath, { force: true });
    }
  }

  /** Runs `task` while holding both the in-process queue and the cross-process lock. */
  private locked<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      await this.acquireLock();
      try {
        return await task();
      } finally {
        await rm(this.lockPath, { force: true });
      }
    });
    this.queue = result.catch(() => undefined);
    return result;
  }

  /**
   * A lock is never broken automatically. Checking the owner and then unlinking is not atomic,
   * so two waiters could remove each other's fresh locks and both proceed, risking a double
   * publish. A lock left by a crashed process is reported for manual removal instead.
   */
  private async acquireLock(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    for (;;) {
      try {
        const file = await open(this.lockPath, "wx", 0o600);
        try {
          await file.writeFile(String(process.pid));
        } catch (error) {
          await rm(this.lockPath, { force: true });
          throw error;
        } finally {
          await file.close();
        }
        return;
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
      }
      if (Date.now() >= deadline) throw await this.lockTimeout();
      await sleep(20 + Math.random() * 30);
    }
  }

  private async lockTimeout(): Promise<Error> {
    const pid = Number(await readFile(this.lockPath, "utf8").catch(() => ""));
    let owner = "owner unknown";
    if (Number.isInteger(pid) && pid > 0) {
      owner = `pid ${pid}, ${isAlive(pid) ? "still running" : "no longer running"}`;
    }
    return new Error(
      `Timed out waiting for the post store lock: ${this.lockPath} (${owner}). ` +
        "If no other server instance is running, delete this file and retry.",
    );
  }
}

/** Copies only Post fields, so extra properties (such as a token) never reach disk. */
function toRecord(post: Post): Post {
  // The mapped type makes this fail to compile if a field is added to Post but not here.
  const fields: { [K in keyof Required<Post>]: Post[K] } = {
    id: post.id,
    igUserId: post.igUserId,
    mediaType: post.mediaType,
    caption: post.caption,
    mediaUrl: post.mediaUrl,
    shareToFeed: post.shareToFeed,
    containerId: post.containerId,
    processingStatus: post.processingStatus,
    publishingStatus: post.publishingStatus,
    createdAt: post.createdAt,
    updatedAt: post.updatedAt,
    publishedAt: post.publishedAt,
    mediaId: post.mediaId,
    lastError: post.lastError,
  };
  return fields;
}

function isStoreFile(data: unknown): data is { version: 1; posts: Post[] } {
  if (typeof data !== "object" || data === null) return false;
  const { version, posts } = data as { version?: unknown; posts?: unknown };
  return (
    version === 1 &&
    Array.isArray(posts) &&
    posts.every((p: unknown) => typeof p === "object" && p !== null && typeof (p as { id?: unknown }).id === "string")
  );
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
}
