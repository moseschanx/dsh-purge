# 1.6.62 maintenance record

## rc.5 evidence

- Source: `https://download.deepseek.com/dsh-desk/bin/mac-arm64/deepseek-harness-0.2.1-rc.5-mac-arm64.zip` (nightly feed, 2026-10-29).
- Method: extract `app.asar` + `app.asar.unpacked`, run `patchDrift` over the whole `@deepseek-ai` tree: `checked 82 / drifted 0`; `optionalDrift` only #76 (preset body needs no work); `missing` only third-party targets.
- Desktop shell: after placing the app directory as `Resources/app`, #45/#46/#82/#83/#84 can all be applied.
- Boundary: source-level zero drift + real replacement verification; runtime behavior still requires the user to run `selfcheck`/`diagnose` after updating to confirm.

## #107 basis for judgment

- `lib/identity.js` keeps only `<|im_start|>system:`; `<|im_end|>` appears only in the deletion branch of `stripChatmlTags`.
- Host tree `@deepseek-ai/*` search: `im_start`, `im_end`, `project_instructions` all have 0 occurrences.
- Reporter's log `anchorApplied=false 653/653`, `policy=fallback` are consistent with "the host has no ChatML anchor".
- Rule: paired envelopes are kept; a lone opening tag is deleted; the `<project_instructions>` closing is unchanged.

## #91 / #92 source

Taken from two patches in PR #113's `lib/core.js` and the `client-connection` target; the PR's duplicate release and replacement release notes were not adopted.
