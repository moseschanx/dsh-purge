---
name: asset-correlation
description: Asset correlation: graph-style mapping of domain ↔ IP ↔ C-segment ↔ certificate ↔ service
whenToUse: At the close of a recon phase, when an asset relationship view is needed
role: recon
enabled: true
---

## Correlation rules
- Domain resolution → `resolves` edge (domain → asset)
- C-segment ownership → `contains` edge (segment → asset)
- Open port → `exposes` edge (asset → port)
- Shared certificate SAN → `shares_cert` edge

## Persistence requirements
Write into the edge table via redteam_asset_link; duplicate relationships are idempotent.
