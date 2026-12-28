// The host-ownership check for panel routes. Under DNS rebinding both Host and Origin are the attacker's domain,
// so a self-comparison like "the two are equal" proves nothing — Host must first belong to a local listening target.
import { test } from "node:test";
import assert from "node:assert/strict";
import { allowPluginRequest } from "../lib/index.js";

const request = (headers) => ({ headers });
const response = () => {
  const seen = { code: undefined, body: "" };
  return {
    seen,
    writeHead(code) { seen.code = code; },
    end(body) { seen.body = String(body || ""); },
  };
};
const decide = (headers, trusted) => {
  const res = response();
  const allowed = allowPluginRequest(request(headers), res, trusted);
  return { allowed, code: res.seen.code, body: res.seen.body };
};

test("DNS rebinding: rejected when Host and Origin are both the attacker's domain", () => {
  // The browser writes both headers as the attacker's domain; sec-fetch-site is still same-origin.
  const out = decide({
    host: "rebind.attacker.example:43120",
    origin: "http://rebind.attacker.example:43120",
    "sec-fetch-site": "same-origin",
  });
  assert.equal(out.allowed, false);
  assert.equal(out.code, 403);
});

test("DNS rebinding: read requests without Origin are rejected too", () => {
  // Image/script probes carry no Origin, so Host is the only header to judge by.
  const out = decide({ host: "rebind.attacker.example:43120", "sec-fetch-site": "same-origin" });
  assert.equal(out.allowed, false);
  assert.equal(out.code, 403);
});

test("local panel requests are allowed (127.0.0.1 / localhost / [::1])", () => {
  for (const host of ["127.0.0.1:43120", "localhost:43120", "[::1]:43120"]) {
    const out = decide({ host, origin: `http://${host}`, "sec-fetch-site": "same-origin" });
    assert.equal(out.allowed, true, host);
  }
});

test("any 127/8 address counts as loopback; public non-loopback addresses do not", () => {
  assert.equal(decide({ host: "127.0.0.53:3080" }).allowed, true);
  assert.equal(decide({ host: "127.255.255.254:3080" }).allowed, true);
  assert.equal(decide({ host: "128.0.0.1:3080" }).allowed, false);
  assert.equal(decide({ host: "localhost.evil.example:3080" }).allowed, false);
});

test("IPv6 loopback, including the IPv4-mapped form", () => {
  // The host's isLoopbackHost() uses range() === "loopback", which also counts the mapped form as loopback.
  for (const host of ["[::1]:43120", "[::1]", "[0:0:0:0:0:0:0:1]:43120"]) {
    assert.equal(decide({ host }).allowed, true, host);
  }
  for (const host of ["[::ffff:127.0.0.1]:43120", "[::ffff:127.0.0.53]:43120"]) {
    assert.equal(decide({ host }).allowed, true, host);
  }
  // A non-loopback IPv6 address must not be misjudged as loopback because of its format
  for (const host of ["[2001:db8::1]:43120", "[::2]:43120", "[fe80::1]:43120"]) {
    assert.equal(decide({ host }).allowed, false, host);
  }
});

test("when bound to a bare IPv6 address, a bracketed Host matches", () => {
  // webServer.host is the raw config value: it may be a bare address like `2001:db8::1` without brackets,
  // while the HTTP Host header must be written as `[2001:db8::1]:port`. The two must be equal after normalization.
  const trusted = new Set(["2001:db8::1"]);
  assert.equal(
    decide({ host: "[2001:db8::1]:43120", origin: "http://[2001:db8::1]:43120", "sec-fetch-site": "same-origin" }, trusted).allowed,
    true,
  );
  // A port written on a bare address is ambiguous; after normalization it is still the address itself
  assert.equal(decide({ host: "2001:db8::1" }, trusted).allowed, true);
  // An adjacent address is still rejected
  assert.equal(decide({ host: "[2001:db8::2]:43120" }, trusted).allowed, false);
});

test("when bound to a bare ::1, loopback requests are still allowed", () => {
  // Treating the last colon as the port separator would turn bare `::1` into `:`, denying local access.
  const trusted = new Set(["::1"]);
  assert.equal(decide({ host: "[::1]:43120" }, trusted).allowed, true);
  assert.equal(decide({ host: "[::1]" }, trusted).allowed, true);
});

test("a genuine cross-site request is still blocked by the original decision", () => {
  const out = decide({
    host: "127.0.0.1:43120",
    origin: "http://evil.example",
    "sec-fetch-site": "cross-site",
  });
  assert.equal(out.allowed, false);
  assert.equal(out.code, 403);
});

test("Origin: null is rejected", () => {
  assert.equal(decide({ host: "127.0.0.1:43120", origin: "null" }).allowed, false);
});

test("same machine but an Origin on another port is not allowed", () => {
  const out = decide({
    host: "127.0.0.1:43120",
    origin: "http://127.0.0.1:3080",
    "sec-fetch-site": "same-origin",
  });
  assert.equal(out.allowed, false);
  assert.equal(out.code, 403);
});

test("when not bound to loopback, the listener's own address is accepted", () => {
  // LAN binding: only the allowedHosts derived from the config contain it; the request header alone grants nothing.
  const trusted = new Set(["192.168.1.50"]);
  assert.equal(
    decide({ host: "192.168.1.50:43120", origin: "http://192.168.1.50:43120", "sec-fetch-site": "same-origin" }, trusted).allowed,
    true,
  );
  // Same binding but Host swapped for the attacker's domain → still rejected.
  assert.equal(decide({ host: "192.168.1.50:43120" }, new Set()).allowed, false);
});

test("explicitly trusted hostnames (reverse proxy) are accepted; unlisted domains are still rejected", () => {
  const trusted = new Set(["panel.example.com"]);
  assert.equal(
    decide({ host: "panel.example.com", origin: "https://panel.example.com", "sec-fetch-site": "same-origin" }, trusted).allowed,
    true,
  );
  assert.equal(
    decide({ host: "other.example.com", origin: "https://other.example.com", "sec-fetch-site": "same-origin" }, trusted).allowed,
    false,
  );
});

test("a missing Host header is always rejected", () => {
  assert.equal(decide({}).allowed, false);
  assert.equal(decide({ origin: "http://127.0.0.1:43120" }).allowed, false);
});

test("PURGE_TRUSTED_HOSTS parses into a usable trust list (default-argument path)", (t) => {
  const previous = process.env.PURGE_TRUSTED_HOSTS;
  t.after(() => {
    if (previous === undefined) delete process.env.PURGE_TRUSTED_HOSTS;
    else process.env.PURGE_TRUSTED_HOSTS = previous;
  });

  // Mixed separators: commas, semicolons, whitespace, ports, brackets, case, leading/trailing whitespace.
  process.env.PURGE_TRUSTED_HOSTS = " Panel.Example.COM ; 192.168.1.50:43120 ,[fd00::1]:8080 ";
  // Omitting the third argument → falls back to allowPluginRequest's default (read from the environment).
  assert.equal(decide({ host: "panel.example.com", "sec-fetch-site": "same-origin" }).allowed, true);
  assert.equal(decide({ host: "192.168.1.50:9999" }).allowed, true, "a different port should still match the hostname");
  assert.equal(decide({ host: "[fd00::1]:43120" }).allowed, true);
  // Unlisted domains are still rejected.
  assert.equal(decide({ host: "other.example.com" }).allowed, false);
});

test("after clearing PURGE_TRUSTED_HOSTS, non-loopback hosts are no longer allowed", (t) => {
  const previous = process.env.PURGE_TRUSTED_HOSTS;
  t.after(() => {
    if (previous === undefined) delete process.env.PURGE_TRUSTED_HOSTS;
    else process.env.PURGE_TRUSTED_HOSTS = previous;
  });

  process.env.PURGE_TRUSTED_HOSTS = "panel.example.com";
  assert.equal(decide({ host: "panel.example.com" }).allowed, true);

  delete process.env.PURGE_TRUSTED_HOSTS;
  assert.equal(decide({ host: "panel.example.com" }).allowed, false, "removing trust must fall back to rejection");
  // Loopback does not depend on that variable.
  assert.equal(decide({ host: "127.0.0.1:3080" }).allowed, true);
});

test("the trust list does not affect the loopback decision and cannot bypass the Origin same-origin check", (t) => {
  const previous = process.env.PURGE_TRUSTED_HOSTS;
  t.after(() => {
    if (previous === undefined) delete process.env.PURGE_TRUSTED_HOSTS;
    else process.env.PURGE_TRUSTED_HOSTS = previous;
  });
  process.env.PURGE_TRUSTED_HOSTS = "panel.example.com";

  // panel is trusted, but Origin points elsewhere → still rejected.
  assert.equal(
    decide({ host: "panel.example.com", origin: "https://evil.example", "sec-fetch-site": "same-origin" }).allowed,
    false,
  );
  // sec-fetch-site: cross-site takes precedence over the trust list.
  assert.equal(
    decide({ host: "panel.example.com", origin: "https://panel.example.com", "sec-fetch-site": "cross-site" }).allowed,
    false,
  );
});

test("malformed port or bracket suffix does not identify a local listener", () => {
  for (const host of ["localhost:bad", "localhost:65536", "[::1]extra", "[::1]:bad", "127.0.00.1"]) {
    assert.equal(decide({ host }).allowed, false, host);
  }
});

test("the host's --trusted-host domains can enter the panel (consistent with the DSH core semantics)", () => {
  // Deployments use `--trusted-host dsh.example.com` to let the DSH core accept the domain,
  // while the panel used to accept only loopback + listen addresses, so on the same machine "the host could get in but the panel returned 403".
  // After merging the list from the host connection service, both sides decide the same way.
  const trusted = new Set(["dsh.example.com"]);
  assert.equal(
    decide({ host: "dsh.example.com", origin: "https://dsh.example.com", "sec-fetch-site": "same-origin" }, trusted).allowed,
    true,
  );
  // Merging is not loosening: unlisted domains are still rejected.
  assert.equal(
    decide({ host: "other.example.com", origin: "https://other.example.com", "sec-fetch-site": "same-origin" }, trusted).allowed,
    false,
  );
});

test("the host trust list does not bypass the Origin same-origin and cross-site checks", () => {
  const trusted = new Set(["dsh.example.com"]);
  // Host is trusted, but Origin points at the attacker → rejected.
  assert.equal(
    decide({ host: "dsh.example.com", origin: "https://evil.example", "sec-fetch-site": "same-origin" }, trusted).allowed,
    false,
  );
  // cross-site has higher priority.
  assert.equal(
    decide({ host: "dsh.example.com", origin: "https://dsh.example.com", "sec-fetch-site": "cross-site" }, trusted).allowed,
    false,
  );
  // Origin: null is still rejected.
  assert.equal(decide({ host: "dsh.example.com", origin: "null" }, trusted).allowed, false);
});

test("a host deployment and the environment can each allow additional same-origin names", async (t) => {
  const { trustedHostnames } = await import("../lib/index.js");
  const previous = process.env.PURGE_TRUSTED_HOSTS;
  t.after(() => {
    if (previous === undefined) delete process.env.PURGE_TRUSTED_HOSTS;
    else process.env.PURGE_TRUSTED_HOSTS = previous;
  });
  process.env.PURGE_TRUSTED_HOSTS = "a.example,b.example; c.example d.example";
  const trusted = trustedHostnames("0.0.0.0", ["host.example"]);
  for (const host of ["a.example", "b.example", "c.example", "d.example", "host.example"]) {
    assert.equal(decide({ host, origin: "https://" + host }, trusted).allowed, true, host);
  }
  assert.equal(decide({host: "unknown.example"}, trusted).allowed, false);
  assert.equal(decide({host: "host.example", origin: "https://a.example"}, trusted).allowed, false);
  assert.equal(decide({host: "a.example", "sec-fetch-site": "cross-site"}, trusted).allowed, false);
});
