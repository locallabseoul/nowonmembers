type HealthConfig = { url?: string; anonKey?: string };

export const HEALTH_TIMEOUT_MS = 3000;

// No session cookies, service-role client, user tables, retries or error logging.
export async function checkHealth(
  config: HealthConfig,
  fetcher: typeof fetch = fetch
): Promise<boolean> {
  if (!config.url || !config.anonKey) return false;
  let endpoint: URL;
  try {
    endpoint = new URL(config.url);
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
        endpoint.search || endpoint.hash || !["", "/"].includes(endpoint.pathname)) return false;
    endpoint.pathname = "/rest/v1/rpc/studio_health";
  } catch {
    return false;
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(false);
    }, HEALTH_TIMEOUT_MS);
  });
  try {
    const probe = async () => {
      try {
        const response = await fetcher(endpoint, {
          method: "POST",
          headers: {
            apikey: config.anonKey!,
            Authorization: `Bearer ${config.anonKey}`,
            "Content-Type": "application/json"
          },
          body: "{}",
          cache: "no-store",
          redirect: "error",
          signal: controller.signal
        });
        if (!response.ok) return false;
        return (await response.json()) === true;
      } catch {
        return false;
      }
    };
    return await Promise.race([probe(), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    controller.abort();
  }
}

export async function healthResponse(
  method: "GET" | "HEAD",
  config: HealthConfig,
  fetcher: typeof fetch = fetch
): Promise<Response> {
  const healthy = await checkHealth(config, fetcher);
  return new Response(method === "HEAD" ? null : JSON.stringify({
    status: healthy ? "ok" : "unavailable"
  }), {
    status: healthy ? 200 : 503,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store, max-age=0",
      "X-Content-Type-Options": "nosniff"
    }
  });
}
