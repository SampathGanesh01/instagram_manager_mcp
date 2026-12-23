#!/usr/bin/env node
import process from "node:process";
import { setImmediate as nextTick } from "node:timers/promises";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig, loadDotenv } from "./config.js";
import { createLogger } from "./logger.js";
import { PublicUrlMediaSource } from "./media/source.js";
import { MetaInstagramClient } from "./meta/client.js";
import { createServer } from "./server.js";
import { PublishingService } from "./service.js";
import { JsonPostStore } from "./storage/jsonStore.js";
import type { Config } from "./types.js";

function readConfig(): Config {
  try {
    loadDotenv();
    return loadConfig();
  } catch (error) {
    process.stderr.write(`Configuration error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}

async function main(): Promise<void> {
  const config = readConfig();
  const secrets = [config.accessToken];
  const logger = createLogger(secrets);

  const service = new PublishingService({
    api: new MetaInstagramClient(config),
    store: new JsonPostStore(config.storePath),
    media: new PublicUrlMediaSource(),
    config,
  });

  const inFlight = new Set<Promise<unknown>>();
  let draining = false;

  // Track every service call so shutdown can wait for it, above all a publish.
  const tracked = new Proxy(service, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (draining) return Promise.reject(new Error("Server is shutting down; the request was not started."));
        const call: Promise<unknown> = Promise.resolve(Reflect.apply(value, target, args));
        inFlight.add(call);
        const done = () => void inFlight.delete(call);
        call.then(done, done);
        return call;
      };
    },
  });

  const server = createServer(tracked, { secrets, pollSeconds: config.pollSeconds });

  let shuttingDown = false;
  async function shutdown(reason: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Shutting down (${reason})`);

    // A publish makes a status check and then the publish request, so allow for more than one timeout.
    setTimeout(() => {
      logger.error(`Shutdown timed out with ${inFlight.size} call(s) still in flight`);
      process.exit(1);
    }, config.requestTimeoutMs * 3 + 5000);

    await nextTick(); // let already received requests reach the service
    draining = true;
    while (inFlight.size > 0) await Promise.allSettled(inFlight);
    await nextTick(); // let the SDK write the responses
    await new Promise<void>((resolve) => process.stdout.write("", () => resolve()));
    await server.close();
    process.exit(0);
  }

  const stop = (reason: string) => {
    shutdown(reason).catch((error: unknown) => {
      logger.error(`Shutdown failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    });
  };

  // `on`, not `once`: a repeated signal must not kill the process in the middle of a publish.
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.stdin.on("end", () => stop("stdin end"));
  process.stdin.on("close", () => stop("stdin close"));
  // A vanished client must not crash the process while a call is still being recorded.
  process.stdout.on("error", () => stop("stdout error"));

  await server.connect(new StdioServerTransport());
  logger.info("Instagram publishing MCP server ready on stdio");
}

main().catch((error: unknown) => {
  // The logger may not exist yet; startup errors carry no token.
  process.stderr.write(`Fatal: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
