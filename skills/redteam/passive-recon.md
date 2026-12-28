---
name: passive-recon
description: Passive information gathering: no contact with target hosts, public data sources only
whenToUse: When you need to gather intelligence on target assets without exposing yourself
role: recon
enabled: true
---



## Data sources
- Certificate transparency logs (crt.sh): `curl -s "https://crt.sh/?q=%25.<domain>&output=json" | jq -r '.[].name_value' | sort -u`
- DNS records: `dig +short <domain> A/AAAA/MX/TXT/NS`
- whois: registrant, netblock, ASN
- Search engines and code hosting platforms: leaked subdomains, keys, internal addresses
- Public port-mapping datasets (Shodan/Censys/FOFA, etc.; an authorized API is required)

## Persistence requirements
For each finding call redteam_asset_upsert, with provenance fixed to `passive` and the specific data source recorded in tool.
