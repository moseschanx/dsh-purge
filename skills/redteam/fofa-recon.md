---
name: fofa-recon
description: Bulk mapping of target assets (domain/IP/port/title/fingerprint) via the FOFA API; a built-in rate-limited client that is strictly single-threaded with a minimum interval and backoff retries, to avoid triggering 45012
whenToUse: In the recon phase, when the internet asset surface of an org or domain needs to be spread out quickly
role: recon
enabled: true
---

# FOFA asset mapping (rate-limit-safe edition)

## Credentials
- API Key: read from the environment variable `FOFA_KEY` (**never write any key into the repository**; every script in this skill only reads the environment variable)
- Endpoint: `GET https://fofa.info/api/v1/search/all`
- Parameters: `key`, `qbase64` (base64 of the query statement), `size`, `page`, `fields`

## Official quotas (fofa.info/vip, checked 2026-09)

| Plan | Query requests | Data volume | **Query API concurrency** |
|---|---|---|---|
| Registered user (free) | No API (300 page queries/month) | 3,000 rows/month on the page | — |
| Personal | 10,000/month | 100,000 rows/month | **1 per second** |
| Professional | 80,000/month | 800,000 rows/month | **1 per second** |
| Business | 900,000/month | 9,000,000 rows/month | **2 per second** |
| Enterprise V2 | 5,000,000/month | 50,000,000 rows/month | **5 per second** |

## Observed behaviour (verified in practice)
- Rapid consecutive requests → **HTTP 429**, body `{"error":true,"errmsg":"[45012] request rate too high"}`
- Wrong key → HTTP 200 + `{"error":true,"errmsg":"[-700] invalid account"}`
- A single page `size` up to 1000 works; with a request interval >= 1 second, consecutive requests all return 200
- Conclusion: **run conservatively at 1 request/second, never concurrently**; on 45012 you must back off, not retry immediately

## Usage discipline (important)
1. **Prefer precise queries**: use `domain=` / `cert=` / `org=` to narrow down first, then consider broad statements like `body=` / `title=`. Broad statements return hundreds of thousands of rows, which is meaningless and burns quota.
2. **Do not page through everything**: by default take only the first 1–3 pages (100 rows each) to get the mapping entries.
3. **Single process, single thread**: run only one collection job at a time; queue multiple queries serially.
4. **Cache results on disk**: do not pull the same query twice; first check whether `runs/fofa-*.jsonl` already has it.
5. **Run long jobs in the background**: use `run_in_background` so the conversation is not blocked.
6. When the quota is exhausted or you get rate-limited, switch to other data sources (certificate transparency, DNS, search engines); do not keep hammering.

## Rate-limited client (use this; do not hand-write curl loops)
```bash
cat > runs/fofa_client.py <<'PY'
#!/usr/bin/env python3
"""FOFA collection (rate-limit-safe): single-threaded + minimum interval + exponential backoff + result caching.

Usage:
  python3 runs/fofa_client.py 'domain="example.com"' --pages 2 --size 100 --interval 2.0
Output:
  runs/fofa-<slug>.jsonl   one asset per line {host,ip,port,title,domain,server,protocol}
"""
import argparse, base64, hashlib, json, os, sys, time, urllib.error, urllib.parse, urllib.request

KEY = os.environ["FOFA_KEY"]
API = "https://fofa.info/api/v1/search/all"
FIELDS = "host,ip,port,title,domain,server,protocol"
RETRY_BACKOFF = [5, 15, 45]          # backoff seconds when hitting 45012
HARD_BUDGET = 30                      # maximum requests per run


def fetch(query, page, size, timeout=30):
    qs = urllib.parse.urlencode({
        "key": KEY, "qbase64": base64.b64encode(query.encode()).decode(),
        "size": size, "page": page, "fields": FIELDS,
    })
    req = urllib.request.Request(API + "?" + qs, headers={"User-Agent": "redteam-recon/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "ignore")
        try:
            return e.code, json.loads(body)
        except Exception:
            return e.code, {"error": True, "errmsg": body[:200]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("query")
    ap.add_argument("--pages", type=int, default=2, help="maximum pages to fetch (default 2)")
    ap.add_argument("--size", type=int, default=100, help="rows per page (default 100; do not raise it)")
    ap.add_argument("--interval", type=float, default=2.0, help="minimum interval between requests in seconds (default 2.0)")
    ap.add_argument("--out", default=None)
    args = ap.parse_args()

    slug = hashlib.md5(args.query.encode()).hexdigest()[:8]
    out = args.out or f"runs/fofa-{slug}.jsonl"
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)

    if os.path.exists(out) and os.path.getsize(out) > 0:
        print(f"[cache] {out} already exists ({os.path.getsize(out)} bytes); delete it first if you need to re-pull", file=sys.stderr)
        return 0

    seen, rows, requests_made, last_ts = set(), [], 0, 0.0
    for page in range(1, args.pages + 1):
        # ---- rate limiting: guarantee at least interval seconds between two requests ----
        wait = args.interval - (time.time() - last_ts)
        if wait > 0:
            time.sleep(wait)

        status, data = None, None
        for attempt, backoff in enumerate([0] + RETRY_BACKOFF):
            if attempt:
                print(f"[backoff] waiting {backoff}s before retrying (page={page})", file=sys.stderr)
                time.sleep(backoff)
            last_ts = time.time()
            requests_made += 1
            if requests_made > HARD_BUDGET:
                print(f"[stop] reached the request budget {HARD_BUDGET}", file=sys.stderr)
                break
            status, data = fetch(args.query, page, args.size)
            if status == 200 and not data.get("error"):
                break
            errmsg = str(data.get("errmsg", ""))
            if "45012" in errmsg or status == 429:
                continue                      # rate limited → back off and retry
            print(f"[stop] non-retryable error http={status} {errmsg}", file=sys.stderr)
            data = None
            break
        if data is None:
            break

        results = data.get("results") or []
        print(f"[page {page}] {len(results)} rows (size={data.get('size')}, F points consumed={data.get('consumed_fpoint')})", file=sys.stderr)
        for item in results:
            if isinstance(item, str):
                item = [item]
            host = item[0] if len(item) > 0 else ""
            ip = item[1] if len(item) > 1 else ""
            port = item[2] if len(item) > 2 else ""
            key = (host, ip, port)
            if key in seen:
                continue
            seen.add(key)
            rows.append({
                "host": host, "ip": ip, "port": port,
                "title": item[3] if len(item) > 3 else "",
                "domain": item[4] if len(item) > 4 else "",
                "server": item[5] if len(item) > 5 else "",
                "protocol": item[6] if len(item) > 6 else "",
            })
        if len(results) < args.size:
            break                              # reached the last page

    with open(out, "w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(f"[done] {len(rows)} assets → {out} ({requests_made} requests total)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
PY
```

### Usage
```bash
mkdir -p runs
python3 runs/fofa_client.py 'domain="example.com"' --pages 2 --size 100 --interval 2.0
python3 runs/fofa_client.py 'cert="example.com"' --pages 3 --interval 2.0
python3 runs/fofa_client.py 'org="Example Technology Co., Ltd."' --pages 2 --interval 2.0
```

### Storing results
Read `runs/fofa-*.jsonl` and call `redteam_asset_add` for each entry: `provenance="passive"`, `tool="fofa"`, ports carrying `url=host`, `title`, `product=server`; put domains into `names`.

## Common query statements
| Purpose | Statement |
|---|---|
| All assets of a domain | `domain="example.com"` |
| Certificate contains the domain | `cert="example.com"` |
| A C-segment | `ip="203.0.113.0/24"` |
| Org name | `org="Example Technology Co., Ltd."` |
| Find admin panels by title | `title="login" && domain="example.com"` |
| By body signature | `body="/seeyon/"` |
| Specific port | `ip="203.0.113.0/24" && port="3306"` |

> Broad statements (using `body=` / `title=` alone) return a lot and burn quota quickly; always combine them with a domain or IP restriction.
