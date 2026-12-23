import { MetaApiError, type MetaErrorDetails } from "../errors.js";
import { redact } from "../logger.js";
import type { Account, Config, InstagramApi, MediaItem, Metrics, ProcessingStatus, Profile } from "../types.js";

const MEDIA_METRICS = "reach,views,likes,comments,saved,shares";

const STATUSES: readonly ProcessingStatus[] = ["IN_PROGRESS", "FINISHED", "ERROR", "EXPIRED", "PUBLISHED"];

const SUBCODE_HINTS: Record<number, string> = {
  2207042: "The daily publishing limit for this account is reached. Try again later.",
  2207027: "The media is not ready yet. Wait until processing is FINISHED, then publish.",
  2207008: "The media container is gone. Prepare the post again.",
  2207006: "The media container is gone. Prepare the post again.",
  2207020: "The media container is gone or expired. Prepare the post again.",
  2207003: "Meta timed out downloading the media. Use a faster host or a smaller file.",
  2207052: "Meta could not fetch the media URL. It must be public, direct and require no login.",
  2207004: "The image is larger than 8 MB.",
  2207005: "Only JPEG images are supported.",
  2207009: "The aspect ratio must be between 4:5 and 1.91:1.",
  2207010: "The caption is too long.",
  2207026: "Only MOV or MP4 videos are supported.",
  2207050: "The Instagram account is restricted. Check its status in the Instagram app.",
  2207051: "Meta flagged the request as spam. Do not retry immediately.",
  2207032: "Meta failed to create the media. Prepare the post again.",
  2207053: "The upload failed. Prepare the post again.",
  2207001: "Instagram server error. Prepare the post again later.",
};

function hintFor(code?: number, subcode?: number): string | undefined {
  if (subcode !== undefined && SUBCODE_HINTS[subcode]) return SUBCODE_HINTS[subcode];
  switch (code) {
    case 190:
      return "The access token is invalid or expired. Generate a new one and update INSTAGRAM_ACCESS_TOKEN.";
    case 10:
    case 200:
      return "Permission denied. The token needs instagram_basic, instagram_content_publish (publishing) and instagram_manage_insights (insights), and the Instagram account must be assigned to the system user as an asset.";
    case 100:
      return "A request parameter is invalid. Check the account ID, container ID and media URL.";
    case 4:
    case 17:
    case 32:
    case 613:
      return "Meta rate limit reached. Wait before trying again.";
    default:
      return undefined;
  }
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);

export class MetaInstagramClient implements InstagramApi {
  constructor(
    private readonly config: Config,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async getAssignedAccounts(): Promise<Account[]> {
    const body = await this.request("me/assigned_instagram_accounts?fields=id,username");
    if (!Array.isArray(body.data)) throw this.unreadable("Meta response had no account list.");
    return body.data.map((entry: unknown) => {
      const id = isObject(entry) ? str(entry.id) : undefined;
      if (!isObject(entry) || !id) throw this.unreadable("Meta returned an account without an id.");
      return { id, username: str(entry.username) ?? "" };
    });
  }

  async createPhotoContainer(input: { imageUrl: string; caption: string }): Promise<{ containerId: string }> {
    const containerId = await this.postForId(`${this.segment(this.config.igUserId)}/media`, {
      image_url: input.imageUrl,
      caption: input.caption,
    });
    return { containerId };
  }

  async createReelContainer(input: {
    videoUrl: string;
    caption: string;
    shareToFeed: boolean;
  }): Promise<{ containerId: string }> {
    const containerId = await this.postForId(`${this.segment(this.config.igUserId)}/media`, {
      media_type: "REELS",
      video_url: input.videoUrl,
      caption: input.caption,
      share_to_feed: String(input.shareToFeed),
    });
    return { containerId };
  }

  async getContainerStatus(containerId: string): Promise<{ statusCode: ProcessingStatus; status?: string }> {
    const body = await this.request(`${this.segment(containerId)}?fields=status_code,status`);
    const statusCode = STATUSES.find((s) => s === body.status_code) ?? "UNKNOWN";
    const status = str(body.status);
    return status ? { statusCode, status: this.sanitize(status) } : { statusCode };
  }

  async publishContainer(containerId: string): Promise<{ mediaId: string }> {
    const mediaId = await this.postForId(`${this.segment(this.config.igUserId)}/media_publish`, {
      creation_id: containerId,
    });
    return { mediaId };
  }

  async getProfile(): Promise<Profile> {
    const body = await this.request(
      `${this.segment(this.config.igUserId)}?fields=username,followers_count,follows_count,media_count`,
    );
    return {
      username: str(body.username) ?? "",
      followersCount: num(body.followers_count),
      followsCount: num(body.follows_count),
      mediaCount: num(body.media_count),
    };
  }

  async getRecentMedia(limit: number): Promise<MediaItem[]> {
    const fields = "id,media_type,timestamp,permalink,caption,like_count,comments_count";
    const body = await this.request(`${this.segment(this.config.igUserId)}/media?fields=${fields}&limit=${limit}`);
    return this.list(body).map((entry) => {
      const id = str(entry.id);
      if (!id) throw this.unreadable("Meta returned a post without an id.");
      return {
        id,
        mediaType: str(entry.media_type),
        timestamp: str(entry.timestamp),
        permalink: str(entry.permalink),
        caption: str(entry.caption),
        likeCount: num(entry.like_count),
        commentsCount: num(entry.comments_count),
      };
    });
  }

  async getMediaInsights(mediaId: string): Promise<Metrics> {
    const body = await this.request(`${this.segment(mediaId)}/insights?metric=${MEDIA_METRICS}`);
    const metrics: Metrics = {};
    for (const entry of this.list(body)) {
      const name = str(entry.name);
      const first: unknown = Array.isArray(entry.values) ? entry.values[0] : undefined;
      const value = isObject(first) ? num(first.value) : undefined;
      if (name && value !== undefined) metrics[name] = value;
    }
    return metrics;
  }

  async getAccountReach(): Promise<{ endTime: string; value: number }[]> {
    const body = await this.request(`${this.segment(this.config.igUserId)}/insights?metric=reach&period=day`);
    const values = this.list(body)[0]?.values;
    if (!Array.isArray(values)) return [];
    return values.flatMap((v: unknown) => {
      const endTime = isObject(v) ? str(v.end_time) : undefined;
      const value = isObject(v) ? num(v.value) : undefined;
      return endTime && value !== undefined ? [{ endTime, value }] : [];
    });
  }

  private list(body: Json): Json[] {
    if (!Array.isArray(body.data)) throw this.unreadable("Meta response had no data list.");
    return body.data.filter(isObject);
  }

  /** IDs go into the URL path, so anything that could change the path or query is refused. */
  private segment(id: string): string {
    if (!/^[A-Za-z0-9_]+$/.test(id)) {
      throw new MetaApiError("Invalid Meta object ID.", { outcomeUnknown: false });
    }
    return id;
  }

  private async postForId(path: string, form: Record<string, string>): Promise<string> {
    const body = await this.request(path, new URLSearchParams(form));
    const id = str(body.id);
    if (!id) throw this.unreadable("Meta response did not include an id.");
    return id;
  }

  /** One attempt only: a repeated POST could publish twice. POSTs when `form` is given. */
  private async request(path: string, form?: URLSearchParams): Promise<Json> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.config.accessToken}` };
    if (form) headers["Content-Type"] = "application/x-www-form-urlencoded";

    let response: Response;
    let text: string;
    try {
      response = await this.fetchFn(`https://graph.facebook.com/${this.config.apiVersion}/${path}`, {
        method: form ? "POST" : "GET",
        headers,
        ...(form ? { body: form.toString() } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      });
      text = await response.text();
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "TimeoutError";
      const reason = error instanceof Error ? error.message : String(error);
      throw new MetaApiError(
        this.sanitize(timedOut ? "Request to Meta timed out." : `Network error calling Meta: ${reason}`),
        { outcomeUnknown: true },
      );
    }

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }

    if (isObject(body) && isObject(body.error)) throw this.metaError(response.status, body.error);
    if (!response.ok) {
      // Without a Meta error object, only a 5xx leaves the outcome open (plus unexpected non-4xx statuses).
      const clientError = response.status >= 400 && response.status < 500;
      throw new MetaApiError(`Meta request failed with HTTP ${response.status}.`, {
        httpStatus: response.status,
        outcomeUnknown: !clientError,
      });
    }
    if (!isObject(body)) throw this.unreadable("Meta returned an unreadable response.", response.status);
    return body;
  }

  private metaError(httpStatus: number, error: Json): MetaApiError {
    const code = num(error.code);
    const subcode = num(error.error_subcode);
    const message = [str(error.message), str(error.error_user_msg)].filter(Boolean).join(" - ");
    const details: MetaErrorDetails = {
      httpStatus,
      code,
      subcode,
      type: this.optional(error.type),
      fbtraceId: this.optional(error.fbtrace_id),
      hint: hintFor(code, subcode),
      outcomeUnknown:
        httpStatus >= 500 || error.is_transient === true || (code !== undefined && [1, 2, -1, -2].includes(code)),
    };
    return new MetaApiError(this.sanitize(message || `Meta request failed with HTTP ${httpStatus}.`), details);
  }

  private unreadable(message: string, httpStatus?: number): MetaApiError {
    return new MetaApiError(message, { httpStatus, outcomeUnknown: true });
  }

  private optional(value: unknown): string | undefined {
    const text = str(value);
    return text ? this.sanitize(text) : undefined;
  }

  private sanitize(text: string): string {
    return redact(text, [this.config.accessToken]);
  }
}
