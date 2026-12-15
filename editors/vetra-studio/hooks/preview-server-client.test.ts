import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  setLabsSecret,
  setPreviewConfigSkipForTests,
} from "./preview-server-client.js";

beforeAll(() => setPreviewConfigSkipForTests(false));

const calls: { url: string; init?: RequestInit }[] = [];

function respond(status: number, body?: unknown): void {
  calls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(
        url.endsWith("studio.config.json")
          ? new Response(
              JSON.stringify({ previewServerUrl: "http://127.0.0.1:61234" }),
            )
          : new Response(body === undefined ? null : JSON.stringify(body), {
              status,
            }),
      );
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("setLabsSecret", () => {
  it("posts the value as a JSON body, never in the URL", async () => {
    respond(204);
    await setLabsSecret("prod", "DB_URL", "s3cr3t");
    const call = calls.find((c) => c.url.endsWith("/labs/secret"));
    expect(call?.url).toBe("http://127.0.0.1:61234/labs/secret");
    expect(call?.init?.method).toBe("POST");
    expect(JSON.parse(call?.init?.body as string)).toEqual({
      environment: "prod",
      secret: "DB_URL",
      value: "s3cr3t",
    });
    expect(call?.url).not.toContain("s3cr3t");
  });

  it("throws the Cli's words when Labs did not take it", async () => {
    respond(502, {
      error: 'The secret "DB_URL" of environment "prod" was not set.',
    });
    await expect(setLabsSecret("prod", "DB_URL", "s3cr3t")).rejects.toThrow(
      /not set/,
    );
  });
});
