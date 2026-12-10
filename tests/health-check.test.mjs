import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { checkHealth, healthResponse, HEALTH_TIMEOUT_MS } from "../lib/health-check.ts";

const config = { url: "https://health-test.invalid", anonKey: "test-public-anon-key" };

test("GET probes only the read-only RPC and returns minimal uncached success", async () => {
  let calls = 0;
  const response = await healthResponse("GET", config, async (url, options) => {
    calls++;
    assert.equal(String(url), "https://health-test.invalid/rest/v1/rpc/studio_health");
    assert.equal(options.method, "POST");
    assert.equal(options.body, "{}");
    assert.equal(options.headers.apikey, config.anonKey);
    assert.equal(options.headers.Authorization, `Bearer ${config.anonKey}`);
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json(true);
  });
  assert.equal(calls, 1);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("missing/invalid configuration fails closed without network", async () => {
  for (const value of [{}, { url: config.url }, { anonKey: config.anonKey },
    { ...config, url: "http://health-test.invalid" },
    { ...config, url: "https://user:pass@health-test.invalid" },
    { ...config, url: "https://health-test.invalid/?key=secret" },
    { ...config, url: "not a URL" }]) {
    const response = await healthResponse("GET", value, () => assert.fail("must not fetch"));
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { status: "unavailable" });
  }
});

test("network, RPC, false and malformed results expose no diagnostic information", async () => {
  const failures = [
    async () => { throw new Error("sensitive upstream details"); },
    async () => new Response("sensitive DB error", { status: 500 }),
    async () => new Response("<html>not JSON</html>"),
    ...[false, null, "true", { result: true }, [true]].map(value => async () => Response.json(value))
  ];
  for (const fetcher of failures) {
    const response = await healthResponse("GET", config, fetcher);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { status: "unavailable" });
  }
});

test("HEAD checks DB and retains status without a response body", async () => {
  for (const healthy of [true, false]) {
    const response = await healthResponse("HEAD", config, async () => Response.json(healthy));
    assert.equal(response.status, healthy ? 200 : 503);
    assert.equal(await response.text(), "");
    assert.match(response.headers.get("cache-control"), /no-store/);
  }
});

test("deadline aborts pending network and pending body parsing at 3 seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  assert.equal(HEALTH_TIMEOUT_MS, 3000);
  for (const stallBody of [false, true]) {
    let signal;
    const result = checkHealth(config, async (_url, options) => {
      signal = options.signal;
      if (stallBody) return { ok: true, json: () => new Promise(() => {}) };
      return new Promise(() => {});
    });
    await Promise.resolve();
    t.mock.timers.tick(HEALTH_TIMEOUT_MS - 1);
    assert.equal(signal.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(await result, false);
    assert.equal(signal.aborted, true);
  }
});

test("middleware skips auth only for exact health path and preserves other routes", async () => {
  const source = readFileSync(new URL("../middleware.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText;
  let clients = 0;
  let authCalls = 0;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    process: { env: {
      NEXT_PUBLIC_SUPABASE_URL: config.url,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: config.anonKey
    } },
    require(name) {
      if (name === "next/server") return { NextResponse: {
        next: () => ({ cookies: { set() {} } })
      } };
      if (name === "@supabase/ssr") return { createServerClient() {
        clients++;
        return { auth: { async getUser() { authCalls++; } } };
      } };
      assert.fail(`Unexpected import: ${name}`);
    }
  });
  const request = pathname => ({ nextUrl: { pathname }, cookies: { getAll: () => [], set() {} } });
  await exports.middleware(request("/api/health"));
  assert.equal(clients, 0);
  assert.equal(authCalls, 0);
  for (const path of ["/api/healthcheck", "/api/health/private", "/dashboard", "/"]) {
    await exports.middleware(request(path));
  }
  assert.equal(clients, 4);
  assert.equal(authCalls, 4);
});
