import { BlockList, isIP } from "node:net";
import { PostError } from "../errors.js";
import type { MediaType } from "../types.js";

export interface MediaSource {
  resolve(reference: string, mediaType: MediaType): Promise<string>;
}

const blocked = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const) {
  // BlockList also applies IPv4 rules to IPv4-mapped IPv6 addresses.
  blocked.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 96], // unspecified, loopback, IPv4-compatible
  ["64:ff9b::", 96], // NAT64
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const) {
  blocked.addSubnet(network, prefix, "ipv6");
}

const WRONG_EXTENSIONS: Record<MediaType, readonly string[]> = {
  IMAGE: ["png", "webp", "gif", "heic", "heif", "mp4", "mov", "m4v", "webm", "avi", "mkv"],
  REELS: ["jpg", "jpeg", "png", "webp", "gif", "heic", "heif", "webm", "avi", "mkv"],
};

const invalid = (message: string): PostError => new PostError("INVALID_INPUT", message);

/** Accepts media already hosted at a public HTTPS URL. Checks the URL text only; no DNS or network calls. */
export class PublicUrlMediaSource implements MediaSource {
  async resolve(reference: string, mediaType: MediaType): Promise<string> {
    let url: URL;
    try {
      url = new URL(reference.trim());
    } catch {
      throw invalid("Media must be a full public URL starting with https://.");
    }
    if (url.protocol !== "https:") throw invalid("Media URL must use https.");
    if (url.username || url.password) throw invalid("Media URL must not contain a username or password.");

    // URL has already lowercased the host and normalised numeric IPv4 forms.
    const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
    const family = isIP(host);
    const isPrivate = family
      ? blocked.check(host, family === 4 ? "ipv4" : "ipv6")
      : !host.includes(".") || /\.(localhost|local|internal|home\.arpa)$/.test(host);
    if (isPrivate) throw invalid("Media URL must point to a public host, not a local or private address.");

    const extension = /\.([a-z0-9]+)$/i.exec(url.pathname)?.[1]?.toLowerCase();
    if (extension && WRONG_EXTENSIONS[mediaType].includes(extension)) {
      throw invalid(
        mediaType === "IMAGE"
          ? `Photos must be JPEG; a .${extension} file is not supported.`
          : `Reels must be MP4 or MOV video; a .${extension} file is not supported.`,
      );
    }
    return url.href;
  }
}
