import { randomUUID } from "node:crypto";
import { PostError, MetaApiError } from "./errors.js";
import { redact } from "./logger.js";
import type { MediaSource } from "./media/source.js";
import type { Config, InstagramApi, MediaItem, MediaType, Metrics, Post, PostStore, ProcessingStatus } from "./types.js";

const APPROVAL_PHRASE = "PUBLISH";
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CAPTION_CHARS = 2200;
const MAX_HASHTAGS = 30;
const MAX_MENTIONS = 20;

export class PublishingService {
  private readonly api: InstagramApi;
  private readonly store: PostStore;
  private readonly media: MediaSource;
  private readonly config: Config;
  private readonly now: () => Date;

  constructor(deps: { api: InstagramApi; store: PostStore; media: MediaSource; config: Config; now?: () => Date }) {
    this.api = deps.api;
    this.store = deps.store;
    this.media = deps.media;
    this.config = deps.config;
    this.now = deps.now ?? (() => new Date());
  }

  async getAccount(): Promise<{ username: string; instagramUserId: string }> {
    const accounts = await this.api.getAssignedAccounts();
    const account = accounts.find((a) => a.id === this.config.igUserId);
    if (!account) {
      throw new PostError(
        "ACCOUNT_MISMATCH",
        `The configured Instagram user ID ${this.config.igUserId} is not among the accounts assigned to this access token.`,
      );
    }
    return { username: account.username, instagramUserId: account.id };
  }

  /** Read-only. A post or account metric that Meta refuses is reported in place, not as a failure of the whole call. */
  async getInsights(input: { limit?: number; mediaId?: string } = {}) {
    const profile = await this.api.getProfile();

    let dailyReach: { endTime: string; value: number }[] | undefined;
    let reachError: string | undefined;
    try {
      dailyReach = await this.api.getAccountReach();
    } catch (error) {
      reachError = this.insightsError(error);
    }

    const media: MediaItem[] = input.mediaId
      ? [{ id: input.mediaId }]
      : await this.api.getRecentMedia(input.limit ?? 5);
    const posts: (MediaItem & { metrics?: Metrics; error?: string })[] = [];
    for (const item of media) {
      try {
        posts.push({ ...item, metrics: await this.api.getMediaInsights(item.id) });
      } catch (error) {
        posts.push({ ...item, error: this.insightsError(error) });
      }
    }
    return { fetchedAt: this.now().toISOString(), profile, dailyReach, reachError, posts };
  }

  /** Only Meta's own refusals are reported in place; anything else is a real failure. */
  private insightsError(error: unknown): string {
    if (!(error instanceof MetaApiError)) throw error;
    const hint = error.details.hint ? ` ${error.details.hint}` : "";
    return `${this.describe(error)}${hint}`;
  }

  async preparePhoto(input: { imageUrl: string; caption: string }): Promise<Post> {
    validateCaption(input.caption);
    const imageUrl = await this.media.resolve(input.imageUrl, "IMAGE");
    const { containerId } = await this.api.createPhotoContainer({ imageUrl, caption: input.caption });
    return this.savePrepared("IMAGE", input.caption, imageUrl, containerId);
  }

  async prepareReel(input: { videoUrl: string; caption: string; shareToFeed?: boolean }): Promise<Post> {
    validateCaption(input.caption);
    const videoUrl = await this.media.resolve(input.videoUrl, "REELS");
    const shareToFeed = input.shareToFeed ?? true;
    const { containerId } = await this.api.createReelContainer({ videoUrl, caption: input.caption, shareToFeed });
    return this.savePrepared("REELS", input.caption, videoUrl, containerId, shareToFeed);
  }

  async listPendingPosts(includePublished = false): Promise<Post[]> {
    const cutoff = this.now().getTime() - PENDING_TTL_MS;
    const isStale = (p: Post) => p.publishingStatus === "pending" && Date.parse(p.createdAt) < cutoff;
    const posts: Post[] = [];
    for (const post of await this.store.list()) {
      const current = isStale(post)
        ? await this.store.update(post.id, (p) =>
            isStale(p) ? this.touch(p, { publishingStatus: "expired", processingStatus: "EXPIRED" }) : p,
          )
        : post;
      if (includePublished || current.publishingStatus !== "published") posts.push(current);
    }
    return posts;
  }

  async getPublishStatus(postId: string): Promise<Post> {
    const post = await this.require(postId);
    if (post.publishingStatus === "published") return post;
    const { statusCode, status } = await this.api.getContainerStatus(post.containerId);
    return this.applyContainerStatus(postId, statusCode, status);
  }

  async publishApprovedPost(postId: string, approvalPhrase: string): Promise<Post> {
    if (approvalPhrase !== APPROVAL_PHRASE) {
      throw new PostError(
        "APPROVAL_REQUIRED",
        `Publishing requires the user's explicit approval of this exact post; the approval phrase must be exactly "${APPROVAL_PHRASE}".`,
      );
    }

    const post = await this.require(postId);
    if (post.publishingStatus === "publishing" || post.publishingStatus === "publish_unknown") {
      throw new PostError("PUBLISH_UNKNOWN", unknownOutcomeMessage(postId));
    }
    if (post.publishingStatus !== "pending") {
      throw new PostError("NOT_PENDING", `Post ${postId} is ${post.publishingStatus}, not pending.`);
    }
    if (post.igUserId !== this.config.igUserId) {
      throw new PostError(
        "ACCOUNT_MISMATCH",
        `Post ${postId} was prepared for a different Instagram account than the one configured.`,
      );
    }

    const { statusCode, status } = await this.checkBeforePublish(post.containerId);
    await this.applyContainerStatus(postId, statusCode, status);
    if (statusCode === "ERROR" || statusCode === "EXPIRED" || statusCode === "PUBLISHED") {
      throw new PostError("NOT_PENDING", `Post ${postId} cannot be published: its media container is ${statusCode}.`);
    }
    if (statusCode !== "FINISHED") {
      throw new PostError(
        "NOT_FINISHED",
        `Post ${postId} is still processing (${statusCode}). Check again in ${this.config.pollSeconds} seconds.`,
      );
    }

    // Claim before calling Meta so that concurrent calls (or processes) cannot publish twice.
    const claimed = await this.store.update(postId, (p) => {
      if (p.publishingStatus !== "pending") {
        throw new PostError("NOT_PENDING", `Post ${postId} is ${p.publishingStatus}, not pending.`);
      }
      return this.touch(p, { publishingStatus: "publishing" });
    });

    let mediaId: string;
    try {
      ({ mediaId } = await this.api.publishContainer(claimed.containerId));
    } catch (error) {
      return this.handlePublishFailure(postId, error);
    }

    try {
      return await this.store.update(postId, (p) =>
        this.touch(p, {
          publishingStatus: "published",
          processingStatus: "PUBLISHED",
          mediaId,
          publishedAt: this.now().toISOString(),
          lastError: undefined,
        }),
      );
    } catch (error) {
      throw new Error(
        `Post ${postId} WAS published to Instagram (media_id ${mediaId}), but saving the local record failed: ` +
          `${this.describe(error)}. Do not publish it again.`,
      );
    }
  }

  private async handlePublishFailure(postId: string, error: unknown): Promise<Post> {
    const definitelyNotPublished = error instanceof MetaApiError && error.details.outcomeUnknown === false;
    let saved: Post | undefined;
    try {
      saved = await this.store.update(postId, (p) =>
        p.publishingStatus === "publishing"
          ? this.touch(p, {
              publishingStatus: definitelyNotPublished ? "pending" : "publish_unknown",
              lastError: this.describe(error),
            })
          : p,
      );
    } catch {
      // The record stays "publishing", which is never retried. The publish error matters more than this one.
    }
    if (definitelyNotPublished) throw error;
    // A concurrent status check may already have confirmed the publish.
    if (saved?.publishingStatus === "published") return saved;
    throw new PostError("PUBLISH_UNKNOWN", `${unknownOutcomeMessage(postId)} Cause: ${this.describe(error)}`);
  }

  /** A failed status read cannot have published anything, so never report its outcome as unknown. */
  private async checkBeforePublish(containerId: string): Promise<{ statusCode: ProcessingStatus; status?: string }> {
    try {
      return await this.api.getContainerStatus(containerId);
    } catch (error) {
      if (error instanceof MetaApiError) {
        throw new MetaApiError(error.message, { ...error.details, outcomeUnknown: false });
      }
      throw error;
    }
  }

  /** Decides from the CURRENT record, which may have changed while the status request was in flight. */
  private applyContainerStatus(postId: string, statusCode: ProcessingStatus, status?: string): Promise<Post> {
    return this.store.update(postId, (p) => {
      if (p.publishingStatus === "published") return p;
      if (statusCode === "PUBLISHED") {
        return this.touch(p, { publishingStatus: "published", processingStatus: statusCode, lastError: undefined });
      }
      if (p.publishingStatus === "publishing" || p.publishingStatus === "publish_unknown") return p;
      if (p.publishingStatus !== "pending") return this.touch(p, { processingStatus: statusCode });
      if (statusCode === "ERROR") {
        return this.touch(p, {
          publishingStatus: "failed",
          processingStatus: statusCode,
          lastError: redact(`Media container ERROR: ${status ?? "no details"}`, [this.config.accessToken]),
        });
      }
      if (statusCode === "EXPIRED") {
        return this.touch(p, { publishingStatus: "expired", processingStatus: statusCode });
      }
      return this.touch(p, { processingStatus: statusCode });
    });
  }

  private async savePrepared(
    mediaType: MediaType,
    caption: string,
    mediaUrl: string,
    containerId: string,
    shareToFeed?: boolean,
  ): Promise<Post> {
    const timestamp = this.now().toISOString();
    const post: Post = {
      id: `post_${randomUUID()}`,
      igUserId: this.config.igUserId,
      mediaType,
      caption,
      mediaUrl,
      ...(shareToFeed === undefined ? {} : { shareToFeed }),
      containerId,
      processingStatus: "UNKNOWN",
      publishingStatus: "pending",
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await this.store.insert(post);
    return post;
  }

  private async require(postId: string): Promise<Post> {
    const post = await this.store.get(postId);
    if (!post) throw new PostError("NOT_FOUND", `No post found with id ${postId}.`);
    return post;
  }

  private touch(post: Post, changes: Partial<Post>): Post {
    return { ...post, ...changes, updatedAt: this.now().toISOString() };
  }

  private describe(error: unknown): string {
    return redact(error instanceof Error ? error.message : String(error), [this.config.accessToken]);
  }
}

function unknownOutcomeMessage(postId: string): string {
  return (
    `The publish outcome for post ${postId} is unknown: it may or may not be live. ` +
    "Check the Instagram profile before doing anything else, and do not retry blindly."
  );
}

function validateCaption(caption: string): void {
  const length = [...caption].length;
  const hashtags = caption.match(/#[\p{L}\p{M}\p{N}_]+/gu)?.length ?? 0;
  const mentions = caption.match(/@[A-Za-z0-9_.]+/g)?.length ?? 0;
  const problems: string[] = [];
  if (length > MAX_CAPTION_CHARS) problems.push(`${length} characters (max ${MAX_CAPTION_CHARS})`);
  if (hashtags > MAX_HASHTAGS) problems.push(`${hashtags} hashtags (max ${MAX_HASHTAGS})`);
  if (mentions > MAX_MENTIONS) problems.push(`${mentions} @mentions (max ${MAX_MENTIONS})`);
  if (problems.length > 0) {
    throw new PostError("INVALID_INPUT", `Caption exceeds Instagram limits: ${problems.join(", ")}.`);
  }
}
