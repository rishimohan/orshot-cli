// Test helpers for the CLIs: a stand-in stdout/stderr and a stand-in API.
// Only tests import this (@cli/kit/testing); it is never bundled.

/** A writable stream that keeps what was written. */
export const sink = (tty = false) => {
  const chunks = [];
  return { isTTY: tty, rows: 40, write: (s) => (chunks.push(String(s)), true), text: () => chunks.join("") };
};

const parseBody = (b) => {
  if (!b) return undefined;
  try {
    return JSON.parse(b);
  } catch {
    return Object.fromEntries(new URLSearchParams(b));
  }
};

/**
 * A stand-in API: answers by "METHOD /path" and records each call. A route
 * is a value, a Response, or a function of the call; { status, body } sets
 * the status, anything else is the JSON body. Unknown routes answer 404.
 */
export function fakeApi(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const key = `${init.method ?? "GET"} ${u.pathname}`;
    calls.push({ key, url: u, headers: init.headers ?? {}, body: parseBody(init.body) });
    const handler = routes[key];
    if (!handler) return new Response(JSON.stringify({ error: { type: "invalid_request_error", code: "route_not_found", message: `No route ${key}` } }), { status: 404 });
    const out = typeof handler === "function" ? handler(calls[calls.length - 1]) : handler;
    if (out instanceof Response) return out;
    const wrapped = out && typeof out === "object" && "body" in out && typeof out.status === "number";
    return new Response(JSON.stringify(wrapped ? out.body : out), { status: wrapped ? out.status : 200 });
  };
  return { fetch, calls };
}

/** Runs a CLI once with fake streams and API; stdout/stderr come back parsed when JSON. */
export async function runCli(cli, argv, { env, routes = {} } = {}) {
  const api = fakeApi(routes);
  const stdout = sink();
  const stderr = sink();
  const code = await cli.run(argv, { stdout, stderr, env, fetch: api.fetch });
  const parse = (s) => {
    try {
      return JSON.parse(s);
    } catch {
      return s;
    }
  };
  return { code, out: parse(stdout.text()), err: parse(stderr.text()), calls: api.calls };
}
