// Public read-only endpoints; bounded per-instance cache, single-flight and concurrency.
// These limits reduce repeated traffic, but are not a distributed IP rate limit.
export function publicHandler(paths, execute) {
  const cache = new Map(),
    pending = new Map();
  let active = 0,
    nextStart = 0;
  return async (request) => {
    const url = new URL(request.url);
    const headers = {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    };
    const json = (status, body, extra = {}) =>
      Response.json(body, { status, headers: { ...headers, ...extra } });
    if (request.method === "OPTIONS") return new Response(null, { headers });
    if (request.method !== "GET")
      return json(405, { error: "Method not allowed" });
    if (url.pathname === "/")
      return json(200, { status: "ok", endpoints: paths });
    if (!paths.includes(url.pathname)) return json(404, { error: "Not found" });
    if (
      url.search.length > 2048 ||
      [...url.searchParams.keys()].some((key) =>
        ["cookie", "token", "url", "proxy"].includes(key.toLowerCase()),
      )
    )
      return json(400, { error: "Invalid parameters" });
    url.searchParams.sort();
    const key = url.pathname + url.search;
    const hit = cache.get(key);
    if (hit && hit.until > Date.now())
      return json(200, JSON.parse(hit.body), {
        "Cache-Control": `public, max-age=${Math.max(0, Math.floor((hit.until - Date.now()) / 1000))}`,
      });
    cache.delete(key);
    let work = pending.get(key);
    if (!work) {
      if (active >= 2 || pending.size >= 8)
        return json(
          503,
          { error: "Upstream is busy. Try again later." },
          { "Retry-After": "2" },
        );
      active++;
      work = (async () => {
        try {
          const wait = Math.max(0, nextStart - Date.now());
          nextStart = Math.max(nextStart, Date.now()) + 400;
          if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
          const result = await execute(url, AbortSignal.timeout(9000));
          if (
            result.status === 200 &&
            result.body &&
            typeof result.body === "object" &&
            (result.body.code === 200 || result.body.status === 1)
          ) {
            const empty = [
              result.body.comments,
              result.body.list,
              result.body.items,
              result.body.data?.lists,
            ].some((list) => Array.isArray(list) && list.length === 0);
            const seconds = empty
              ? 5
              : url.pathname === "/comment/new"
                ? 15
                : 60;
            const body = JSON.stringify(result.body);
            if (Buffer.byteLength(body) <= 128 * 1024) {
              while (cache.size >= 64) cache.delete(cache.keys().next().value);
              cache.set(key, { body, until: Date.now() + seconds * 1000 });
              result.cacheSeconds = seconds;
            }
          }
          return result;
        } catch {
          return { status: 502, body: { error: "Upstream request failed" } };
        } finally {
          active--;
        }
      })().finally(() => pending.delete(key));
      pending.set(key, work);
    }
    const result = await work;
    return json(
      result.status,
      result.body,
      result.cacheSeconds
        ? { "Cache-Control": `public, max-age=${result.cacheSeconds}` }
        : {},
    );
  };
}
