import { describe, expect, it } from "vitest";
import { PublicUrlMediaSource } from "../src/media/source.js";
import type { MediaType } from "../src/types.js";
import { IMAGE_URL, VIDEO_URL } from "./helpers.js";

const source = new PublicUrlMediaSource();

describe("URL validation", () => {
  it.each<[string, MediaType]>([
    [IMAGE_URL, "IMAGE"],
    [VIDEO_URL, "REELS"],
    ["https://cdn.example.com/media?id=42", "IMAGE"],
  ])("accepts %s", async (url, type) => {
    await expect(source.resolve(url, type)).resolves.toBe(url);
  });

  it.each([
    "",
    "not a url",
    "/local/file.jpg",
    "file:///etc/passwd",
    "http://cdn.example.com/a.jpg",
    "ftp://cdn.example.com/a.jpg",
    "data:image/jpeg;base64,AAAA",
    "https://user:pass@cdn.example.com/a.jpg",
    "https://localhost/a.jpg",
    "https://localhost./a.jpg",
    "https://intranet/a.jpg",
    "https://nas.local/a.jpg",
    "https://127.0.0.1/a.jpg",
    "https://2130706433/a.jpg",
    "https://10.0.0.5/a.jpg",
    "https://172.16.3.4/a.jpg",
    "https://192.168.1.2/a.jpg",
    "https://169.254.169.254/a.jpg",
    "https://[::1]/a.jpg",
    "https://[::ffff:127.0.0.1]/a.jpg",
    "https://[fd00::1]/a.jpg",
  ])("rejects %j with INVALID_INPUT", async (url) => {
    await expect(source.resolve(url, "IMAGE")).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it.each<[string, MediaType]>([
    ["https://cdn.example.com/a.png", "IMAGE"],
    [VIDEO_URL, "IMAGE"],
    [IMAGE_URL, "REELS"],
  ])("rejects wrong file type %s for %s", async (url, type) => {
    await expect(source.resolve(url, type)).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });
});
