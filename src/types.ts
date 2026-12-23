/** Shared contract. All modules build against these types. */

export interface Config {
  accessToken: string;
  igUserId: string;
  apiVersion: string; // e.g. "v27.0"
  pollSeconds: number;
  storePath: string; // default ~/.instagram-mcp/pending.json
  requestTimeoutMs: number;
}

export type MediaType = "IMAGE" | "REELS";

/** Meta container status_code values, plus UNKNOWN when not yet checked. */
export type ProcessingStatus = "IN_PROGRESS" | "FINISHED" | "ERROR" | "EXPIRED" | "PUBLISHED" | "UNKNOWN";

/**
 * pending          -> may be published once FINISHED
 * publishing       -> claimed, media_publish call in flight
 * published        -> done
 * publish_unknown  -> media_publish outcome unknown; never retried automatically
 * failed           -> container ERROR
 * expired          -> container EXPIRED
 */
export type PublishingStatus = "pending" | "publishing" | "published" | "publish_unknown" | "failed" | "expired";

export interface Post {
  id: string; // "post_<uuid>"
  igUserId: string;
  mediaType: MediaType;
  caption: string;
  mediaUrl: string;
  shareToFeed?: boolean; // REELS only
  containerId: string;
  processingStatus: ProcessingStatus;
  publishingStatus: PublishingStatus;
  createdAt: string; // ISO 8601
  updatedAt: string;
  publishedAt?: string;
  mediaId?: string;
  lastError?: string;
}

export interface PostStore {
  insert(post: Post): Promise<void>;
  get(id: string): Promise<Post | undefined>;
  list(): Promise<Post[]>;
  /**
   * Atomic read-modify-write under a cross-process lock. `mutate` is synchronous and returns the new post.
   * If it throws, nothing is written and the error propagates. Throws PostError("NOT_FOUND") for unknown id.
   */
  update(id: string, mutate: (current: Post) => Post): Promise<Post>;
}

export interface Account {
  id: string;
  username: string;
}

export interface Profile {
  username: string;
  followersCount?: number;
  followsCount?: number;
  mediaCount?: number;
}

export interface MediaItem {
  id: string;
  mediaType?: string;
  timestamp?: string;
  permalink?: string;
  caption?: string;
  likeCount?: number;
  commentsCount?: number;
}

/** Lifetime values by Meta metric name, e.g. reach, views, saved, shares. */
export type Metrics = Record<string, number>;

export interface InstagramApi {
  /** Read-only. Needs instagram_basic. */
  getProfile(): Promise<Profile>;
  getRecentMedia(limit: number): Promise<MediaItem[]>;
  /** Both need instagram_manage_insights. */
  getMediaInsights(mediaId: string): Promise<Metrics>;
  getAccountReach(): Promise<{ endTime: string; value: number }[]>;
  /** GET me/assigned_instagram_accounts?fields=id,username */
  getAssignedAccounts(): Promise<Account[]>;
  createPhotoContainer(input: { imageUrl: string; caption: string }): Promise<{ containerId: string }>;
  createReelContainer(input: { videoUrl: string; caption: string; shareToFeed: boolean }): Promise<{ containerId: string }>;
  getContainerStatus(containerId: string): Promise<{ statusCode: ProcessingStatus; status?: string }>;
  publishContainer(containerId: string): Promise<{ mediaId: string }>;
}
