---
name: cn-proxy-pool
description: Free HTTP/SOCKS5 proxy pool (China): fetch, check liveness, rotate on demand; use only command-level proxy flags, never touch local network or proxy settings
whenToUse: When the target has WAF/IP-ban risk, or when high-frequency requests are needed (API brute force, directory scanning, password spraying)
role: vuln-scan
enabled: true
---

# Free China IP proxy pool

Free proxies are unstable; their purpose is **to reduce the risk of being blocked**, not to hide your identity. For key targets prefer your own egress or a suo5 tunnel.

## ⛔ Hard rule: do not touch the local network or proxy configuration

Using a proxy is **only allowed by specifying it temporarily on a single command**; under no circumstances modify local configuration. The following operations are all forbidden:

| Forbidden | Explanation |
|---|---|
| Setting a system proxy | GNOME/KDE network settings, `gsettings set org.gnome.system.proxy …`, `networksetup -setwebproxy`, Windows `netsh winhttp set proxy` |
| Writing global environment variables | modifying `http_proxy` / `https_proxy` / `all_proxy` / `no_proxy` in `/etc/environment`, `/etc/profile`, `/etc/profile.d/*`, `~/.bashrc`, `~/.bash_profile`, `~/.profile`, `~/.zshrc` |
| Changing tool-wide configuration | proxy entries in `~/.curlrc`, `~/.wgetrc`, `~/.npmrc`, `/etc/apt/apt.conf.d/*proxy*`, `/etc/pip.conf`, `~/.docker/config.json`, `~/.gitconfig` |
| Changing proxychains global config | do not modify `/etc/proxychains4.conf` or `~/.proxychains/proxychains.conf`; if you really need it, point `-f` at a temporary config under `runs/` and delete it when done |
| Touching system networking | iptables/nftables rules, routing tables, DNS (`/etc/resolv.conf`), NetworkManager, starting/stopping VPN/tun devices |
| Persistent export | do not `export http_proxy=…` in a shell so it stays in the session; pass it **inline** ahead of that one command |

**Correct approach** (all command-level and one-shot):

```bash
P=$(shuf -n1 runs/live-proxies.txt)

# Option 1: the proxy flag built into the tool (preferred)
curl -s --proxy "http://$P" --max-time 15 -I "https://target.example.com/"
nuclei -u https://target.example.com/ -proxy "http://$P" -rate-limit 20
sqlmap -u "https://target.example.com/item?id=1" --proxy="http://$P" --batch --random-agent
ffuf -u https://target.example.com/api/FUZZ -w wordlist.txt -x "http://$P" -rate 20

# Option 2: inline environment variables for this command only (no export; gone when the process ends)
http_proxy="http://$P" https_proxy="http://$P" curl -s --max-time 15 "https://target.example.com/"

# Option 3: tools that only speak raw TCP → use a suo5 SOCKS5 tunnel (skill suo5-tunnel);
#         do not change the system proxy for them. proxychains uses a temporary config file:
proxychains4 -f runs/proxychains.tmp.conf -q nmap -sT -Pn -p 80,443 10.0.0.5
```

## 1. Gathering (merge multiple sources)
```bash
mkdir -p runs && cd runs
curl -s --max-time 20 "https://www.89ip.cn/tqdl.html?api=1&num=50&port=&address=%E4%B8%AD%E5%9B%BD&isp=" \
  | grep -oE '([0-9]{1,3}\.){3}[0-9]{1,3}:[0-9]{2,5}' >> raw-proxies.txt
curl -s --max-time 20 "http://www.ip3366.net/free/?stype=1" \
  | grep -oE '([0-9]{1,3}\.){3}[0-9]{1,3}</td>[[:space:]]*<td>[0-9]{2,5}' \
  | sed -E 's#</td>[[:space:]]*<td>#:#' >> raw-proxies.txt
curl -s --max-time 20 "https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/countries/CN/data.txt" \
  | grep -oE '([0-9]{1,3}\.){3}[0-9]{1,3}:[0-9]{2,5}' >> raw-proxies.txt
sort -u raw-proxies.txt -o raw-proxies.txt && wc -l raw-proxies.txt
```

## 2. Verification (concurrent liveness checks, keep the working ones)
```bash
cat > runs/check_proxy.py <<'PY'
import concurrent.futures, sys, urllib.request
TARGET = "http://www.baidu.com"   # connectivity check only; carries no sensitive data
def ok(proxy):
    try:
        op = urllib.request.build_opener(urllib.request.ProxyHandler({"http": "http://" + proxy, "https": "http://" + proxy}))
        with op.open(TARGET, timeout=6) as r:
            return proxy if r.status == 200 else None
    except Exception:
        return None
with open(sys.argv[1]) as f:
    cands = [l.strip() for l in f if l.strip()]
with concurrent.futures.ThreadPoolExecutor(max_workers=50) as ex:
    for res in ex.map(ok, cands):
        if res: print(res, flush=True)
PY
python3 runs/check_proxy.py runs/raw-proxies.txt > runs/live-proxies.txt
wc -l runs/live-proxies.txt
```

## 3. Rotation and rate limiting
- Pick a random proxy for each request; on failure drop it automatically and switch to the next.
- The target side still needs rate limiting (`-rate-limit` / `--delay`); a proxy only changes the egress IP, it is not an accelerator.
- Record success and failure per egress IP; if the same target gets you blocked 3 times in a row, **abandon that target** per the rules in the vulnerability-check prompt.

## 4. Notes
- **Do not send credentials, cookies or uploaded shells through free proxies** — free proxies may log traffic.
- Liveness checks test connectivity only; do not use real business requests for them.
- Before high-frequency brute force, confirm the target has no account lockout policy; stop on your own before triggering a lockout.
- When finished, delete any temporary configs under `runs/` (such as `proxychains.tmp.conf`); leave no proxy traces behind on the system.
- Use only within the authorized drill scope.
