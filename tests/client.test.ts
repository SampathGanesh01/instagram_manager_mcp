import { describe, expect, it } from "vitest";
import { MetaApiError } from "../src/errors.js";
import { MetaInstagramClient } from "../src/meta/client.js";
import { BASE, fakeMeta, json, makeConfig, TOKEN } from "./helpers.js";

function make() {
  const meta = fakeMeta();
  return { meta, client: new MetaInstagramClient(makeConfig("unused"), meta.fetchFn) };
}

async function publishError(handler: () => Response): Promise<MetaApiError> {
  const { meta, client } = make();
  meta.handlers.publish = handler;
  const error: unknown = await client.publishContainer("container_1").catch((e: unknown) => e);
  expect(error).toBeInstanceOf(MetaApiError);
  expect(meta.calls).toHaveLength(1);
  return error as MetaApiError;
}

describe("MetaInstagramClient", () => {
  it("reads container status", async () => {
    const { meta, client } = make();
    meta.handlers.status = () => json({ status_code: "IN_PROGRESS", status: "working" });
    await expect(client.getContainerStatus("container_1")).resolves.toEqual({
      statusCode: "IN_PROGRESS",
      status: "working",
    });
    expect(meta.calls[0]!.url).toBe(`${BASE}/container_1?fields=status_code,status`);
  });

  it("maps an unrecognised status to UNKNOWN", async () => {
    const { meta, client } = make();
    meta.handlers.status = () => json({ status_code: "SOMETHING_NEW" });
    await expect(client.getContainerStatus("container_1")).resolves.toEqual({ statusCode: "UNKNOWN" });
  });

  it("refuses ids that could alter the request path", async () => {
    const { meta, client } = make();
    await expect(client.getContainerStatus("../me?x=1")).rejects.toBeInstanceOf(MetaApiError);
    expect(meta.calls).toHaveLength(0);
  });

  it.each([400, 401, 403, 404, 429])("HTTP %i is a definite failure", async (status) => {
    const error = await publishError(() => json({ error: { message: "no", code: 100 } }, status));
    expect(error.details).toMatchObject({ httpStatus: status, outcomeUnknown: false });
  });

  it.each([500, 502, 503])("HTTP %i leaves the outcome unknown", async (status) => {
    const error = await publishError(() => new Response("<html>", { status }));
    expect(error.details.outcomeUnknown).toBe(true);
  });

  it("network failures are unknown and redact the token", async () => {
    const error = await publishError(() => {
      throw new TypeError(`failed for access_token=${TOKEN}`);
    });
    expect(error.details.outcomeUnknown).toBe(true);
    expect(`${error.message}\n${error.stack}`).not.toContain(TOKEN);
  });

  it("aborts a hung request after requestTimeoutMs", async () => {
    const hang: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        const signal = init!.signal!;
        // Keeps the event loop alive: AbortSignal.timeout timers do not.
        const keepAlive = setTimeout(() => reject(new Error("signal never aborted")), 2000);
        signal.addEventListener("abort", () => {
          clearTimeout(keepAlive);
          reject(signal.reason);
        });
      });
    const client = new MetaInstagramClient(makeConfig("unused", { requestTimeoutMs: 20 }), hang);
    const error: unknown = await client.publishContainer("container_1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MetaApiError);
    expect((error as MetaApiError).message).toMatch(/timed out/);
    expect((error as MetaApiError).details.outcomeUnknown).toBe(true);
  });
});
