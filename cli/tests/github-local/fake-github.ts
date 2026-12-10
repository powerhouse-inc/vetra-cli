/**
 * A stand-in for github.com and api.github.com: answers per "METHOD url"
 * and records every request, body parsed as JSON.
 */
export type Recorded = { method: string; url: string; headers: Record<string, string>; body: unknown };
export type Answer = (req: Recorded) => Response | Promise<Response>;

export function fakeGithub(routes: Record<string, Answer | Answer[]>) {
  const requests: Recorded[] = [];
  const queues = new Map<string, Answer[]>();
  for (const [key, answer] of Object.entries(routes)) {
    queues.set(key, Array.isArray(answer) ? [...answer] : [answer]);
  }
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    let body: unknown = undefined;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const req = { method, url, headers, body };
    requests.push(req);
    const queue = queues.get(`${method} ${url}`);
    if (!queue?.length) return Response.json({ message: `no route ${method} ${url}` }, { status: 599 });
    // The last answer repeats.
    const answer = queue.length > 1 ? queue.shift()! : queue[0];
    return answer(req);
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

export const json = (body: unknown, status = 200) => () => Response.json(body, { status });
