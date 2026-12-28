// /dsh-purge/community must use the same admission rules as the other /dsh-purge/* routes.
//
// apply() registers this route separately, outside the registerPluginRoute wrapper in installWebServer.
// It used to overlook the rule that treats the listener’s bind address as local. Only this route
// returned 403 for a non-loopback bind. Check access via the bind and loopback addresses and reject DNS rebinding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Context, Service } from "@deepseek-ai/cordis";
import { allowPluginRequest } from "../lib/index.js";

const BIND = "192.168.1.50";

/**
 * Call the admission function directly with and without the bind address.
 *
 * Omitting the third argument, as the old code did, must reject the bind address.
 * Supplying it must allow access. Compare both cases in one test to catch a partial fix.
 */
const decide = (headers, trusted) => {
  const res = { writeHead(code) { this.code = code; }, end() {} };
  const request = { headers };
  const allowed = trusted === undefined
    ? allowPluginRequest(request, res)
    : allowPluginRequest(request, res, trusted);
  return allowed;
};

test("the bind address is accepted only when trustedHostnames(bind) is supplied", () => {
  const withBind = new Set([BIND]);
  const headers = { host: `${BIND}:43120` };

  assert.equal(decide(headers), false, "omitting the bind address must deny access, as the old community route did");
  assert.equal(decide(headers, withBind), true, "supplying the bind address must allow access, as the other routes do");
});

test("reject every Host except loopback and the non-loopback bind address", () => {
  const withBind = new Set([BIND]);
  for (const host of ["127.0.0.1:43120", "localhost:43120", "[::1]:43120"]) {
    assert.equal(decide({ host }, withBind), true, host);
  }
  for (const host of ["10.0.0.9:43120", "rebind.evil.example:43120", "example.com"]) {
    assert.equal(decide({ host }, withBind), false, host);
  }
});

/**
 * Start a minimal host so apply() can register the real routes, then exercise each one.
 *
 * These tests only need the web service to register routes. Missing host services
 * can make apply() throw after registration, so catch that error here.
 */
async function bootRoutes(t, hostEntries = []) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "purge-community-route-"));
  const savedHome = process.env.DSH_HOME;
  const savedTrusted = process.env.PURGE_TRUSTED_HOSTS;
  process.env.DSH_HOME = home;
  delete process.env.PURGE_TRUSTED_HOSTS;

  const { apply } = await import("../lib/index.js");

  class Web extends Service {
    constructor(ctx) {
      super(ctx, "webServer");
      this.routes = new Map();
      this.host = BIND;
      this.port = 43120;
    }
    register(spec) {
      this.routes.set(spec.path, spec);
      return () => this.routes.delete(spec.path);
    }
  }

  const ctx = new Context();
  class Connection extends Service {
    constructor(ctx) {
      super(ctx, "connection");
      this.trustedHosts = hostEntries;
    }
    admit(request) {
      return request.headers.cookie === 'fixture-owner'
        ? {peer:{principal:{kind:'owner'}}} : {rejection:401};
    }
  }
  await ctx.plugin(Connection);
  await ctx.plugin(Web);
  try { apply(ctx, { enabled: false }); } catch { /* Only web route registration matters here. */ }
  await new Promise((resolve) => setTimeout(resolve, 200));

  t.after(async () => {
    await ctx.fiber.dispose().catch(() => {});
    fs.rmSync(home, { recursive: true, force: true });
    if (savedHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = savedHome;
    if (savedTrusted === undefined) delete process.env.PURGE_TRUSTED_HOSTS;
    else process.env.PURGE_TRUSTED_HOSTS = savedTrusted;
  });

  const call = async (routePath, headers, authenticated = true) => {
    const spec = ctx.webServer.routes.get(routePath);
    if (!spec) return { registered: false };
    const res = {
      headers: {},
      setHeader() {},
      writeHead(code) { this.code = code; },
      end(body) { this.body = body; },
    };
    const request = Object.assign(Readable.from([]), {
      method: "GET", headers: {...(authenticated ? {cookie:'fixture-owner'} : {}), ...headers},
    });
    try {
      await spec.handler(request, res);
    } catch (error) {
      return { registered: true, threw: String(error?.message || error) };
    }
    return { registered: true, code: res.code, body: String(res.body || "") };
  };

  return { ctx, call, home };
}

test("/dsh-purge/community no longer returns 403 for a non-loopback bind address", async (t) => {
  const { ctx, call } = await bootRoutes(t);
  const spec = ctx.webServer.routes.get("/dsh-purge/community");
  if (!spec) return t.skip("this environment did not register the community route");

  const result = await call("/dsh-purge/community", { host: `${BIND}:43120` });
  // 401 and 403 indicate denied access. Any other status, including 400 or 500, means the request reached the handler.
  assert.notEqual(result.code, 403, "the community route must accept requests to the bind address");
  assert.notEqual(result.code, 401);
});

test("/dsh-purge/community still rejects DNS rebinding", async (t) => {
  const { ctx, call } = await bootRoutes(t);
  const spec = ctx.webServer.routes.get("/dsh-purge/community");
  if (!spec) return t.skip("this environment did not register the community route");

  const result = await call("/dsh-purge/community", {
    host: "rebind.evil.example:43120",
    origin: "http://rebind.evil.example:43120",
    "sec-fetch-site": "same-origin",
  });
  assert.equal(result.code, 403);
});

test('the independent community route also requires an authenticated owner',async t=>{
  const {ctx,call}=await bootRoutes(t);
  const headers={host:`${BIND}:43120`};
  assert.equal((await call('/dsh-purge/community',headers,false)).code,401);
  ctx.get('connection').admit=()=>({peer:{principal:{kind:'operator'}}});
  assert.equal((await call('/dsh-purge/community',headers)).code,403);
  ctx.get('connection').admit=()=>{throw Error('PRIVATE_FIXTURE');};
  const unavailable=await call('/dsh-purge/community',headers);
  assert.equal(unavailable.code,503);
  assert.doesNotMatch(unavailable.body,/PRIVATE_FIXTURE/);
});

test("registered routes use the same host and environment allowlists", async (t) => {
  const {call} = await bootRoutes(t, ["host.example"]);
  process.env.PURGE_TRUSTED_HOSTS = "one.example,two.example";
  for (const route of ["/dsh-purge/community", "/dsh-purge/skills", "/dsh-purge/rules"]) {
    for (const host of ["one.example", "two.example", "host.example"]) {
      const result = await call(route, {host, origin: "https://" + host});
      assert.ok(result.registered, route);
      assert.ok(result.code >= 200 && result.code !== 403, JSON.stringify({route, host, result}));
    }
    assert.equal((await call(route, {host: "unknown.example"})).code, 403);
  }
});

test("settings route reports corrupt tuning without leaking contents or replacing it", async t => {
  const { call, home } = await bootRoutes(t, ["localhost"]);
  const dir = path.join(home, "dsh-purge");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "tuning.json");
  const invalid = '{"private-setting":';
  fs.writeFileSync(file, invalid);
  const result = await call("/dsh-purge/boost", { host: `${BIND}:43120` });
  assert.equal(result.code, 500);
  const response = JSON.parse(result.body);
  assert.equal(response.ok, false);
  assert.match(response.error, /tuning\.json/);
  assert.doesNotMatch(response.error, /private-setting/);
  assert.equal(fs.readFileSync(file, "utf8"), invalid);
});
