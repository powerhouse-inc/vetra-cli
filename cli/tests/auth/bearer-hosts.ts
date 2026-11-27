/**
 * Fake hosts for the bearers the Cli sends (F3g), on 127.0.0.1 at a port of
 * their own. `f3g` reads `aud` as a 6.4 host does, its name being the
 * authority it listens at: a bearer that names another host, or a 6.4 one
 * (marked) that names none, is refused 401 with its reason. `pre-f3g`
 * verifies as a host older than 6.4 does (did-jwt without an audience): any
 * bearer with an `aud` is refused 401 with no reason. A request without a
 * bearer, or with one the host takes, gets `answer(body, path)` (default
 * `{ data: {} }`) as JSON.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { verifyAuthBearerToken } from "@renown/sdk/node";

export interface SeenBearer {
  path: string;
  /** The bearer's claims, read without verifying it; undefined without one. */
  claims?: Record<string, unknown>;
  verdict: "anonymous" | "taken" | "refused";
  reason?: string;
}

export interface BearerHost {
  /** `http://127.0.0.1:<port>`. */
  origin: string;
  /** `127.0.0.1:<port>`: the name a bearer for this host gives. */
  authority: string;
  seen: SeenBearer[];
  close(): Promise<void>;
}

/** A JWT's claims, read without verifying it. */
export function claimsOf(token: string): Record<string, unknown> | undefined {
  try {
    const payload = token.split(".")[1] ?? "";
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export async function bearerHost(
  kind: "f3g" | "pre-f3g",
  answer: (body: string, path: string) => unknown = () => ({ data: {} }),
): Promise<BearerHost> {
  const seen: SeenBearer[] = [];
  let authority = "";
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      void (async () => {
        const path = req.url ?? "/";
        const json = (status: number, value: unknown, headers: Record<string, string> = {}) => {
          res.writeHead(status, { "content-type": "application/json", ...headers });
          res.end(JSON.stringify(value));
        };
        const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
        if (!token) {
          seen.push({ path, verdict: "anonymous" });
          json(200, answer(body, path));
          return;
        }
        const claims = claimsOf(token);
        let reason: string | undefined;
        const verified =
          kind === "f3g"
            ? await verifyAuthBearerToken(token, {
                audiences: [authority],
                onRefused: (why) => {
                  reason = why;
                },
              })
            : await verifyAuthBearerToken(token);
        if (!verified) {
          seen.push({ path, claims, verdict: "refused", ...(reason ? { reason } : {}) });
          if (kind === "f3g") {
            json(
              401,
              { error: "Unauthorized", reason },
              { "www-authenticate": `Bearer error="invalid_token", error_description="${reason}"` },
            );
          } else {
            json(401, { error: "Verification failed" });
          }
          return;
        }
        seen.push({ path, claims, verdict: "taken" });
        json(200, answer(body, path));
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  authority = `127.0.0.1:${port}`;
  return {
    origin: `http://${authority}`,
    authority,
    seen,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
