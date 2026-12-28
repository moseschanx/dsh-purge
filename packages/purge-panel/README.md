# Purge UI

Independent DSH desktop interface plugin. Official `dsh-purge` provides features and the data API; `dsh-purge-panel` provides the right-side entry, settings layout, and legacy-entry hiding styles managed by the plugin lifecycle. It does not write to the official package, copy backend patches, install session hooks, or apply/restore patches automatically.

## Usage

Install and enable official dsh-purge first, then install this package. Open settings via "+ → Purge" in the right sidebar, or from this plugin's configuration entry.

The two plugins update independently: updating official Purge does not replace the UI files in this package. Disabling this plugin makes the official entries visible again; official configuration and data are not deleted. The pre-migration `dsh-purge@1.1.71-local.*` is the old embedded-UI version; switch back to the official build first to avoid registering the right-side tab twice.

## Compatibility

Tested against the currently installed DSH desktop environment and official Purge 1.1.71. The UI uses the existing APIs through `/dsh-purge/*` and the drill console's `/redteam/api`; it shows a notice when the service is unavailable or the version is unverified. If the official implementation later changes its API or entry class names, this plugin may need adaptation and permanent compatibility cannot be promised.

Legacy entry hiding uses only four CSS selectors: `.dshp-launch`, `.dshp-hero-chip`, `.dshp-tab-chip`, `.dshp-dock`. Styles are attached directly to the document head by the plugin load lifecycle, independent of whether the settings page or shell.overlay renders; disabling the plugin removes only the style node it created. There is no global DOM scanning, monkey patching, loader hijacking or rewriting of official install files. The official implementation's own hiding components and scanning logic still run; an independent UI cannot remove them without intruding into the official implementation.

The UI uses a separate `dshpp-` class prefix and locale namespace to avoid inheriting styles across official CSS updates. Switching tabs preserves unsaved drafts; refreshing status does not rewrite the draft. Visited tabs stay mounted.

## Origin and maintenance

The UI is derived from YuJunZhiXue/dsh-purge 1.1.71; copyright remains with the original author, MIT license in LICENSE. The independent UI is not an official release. Local adaptation changes only presentation and entry points, not prompts, security policy, model behavior or backend capabilities.

Current independent version: 1.1.2. Source is in src/; client.js is a generated install artifact and must not be edited by hand; index.js is a side-effect-free host entry, and cordis.patch.yml registers only this plugin itself.

## 1.0.1 fixes

- Disable editing until the initial read completes, preventing a slow response from overwriting newly typed input.
- Keep new input during saving as an unsaved draft; old save responses cannot overwrite it, and repeated saves are coalesced into one request.
- Text saves consistently use timeouts and HTTP status checks; on failure the content is kept and the Save button is restored.
- Compatibility notices reuse status-page data and update with refresh, avoiding duplicate status requests.
- Authorization sync is part of the plugin lifecycle; retries are cleaned up on disable.
- Added tests for async races, HTTP 500, timeout recovery and side-effect-free module loading.

This round is not a comprehensive security audit of upstream patches, the drill console or all third-party dependencies. Future upstream API / entry-selector changes still need adaptation.

## 1.1.0 modularization

- `src/entry.js`: DSH registration and lifecycle.
- `src/api/`: requests, timeouts, HTTP errors and legacy route compatibility.
- `src/state/`: sidebar state, authorization reads and read-only subscription to the current workspace.
- `src/components/`: settings pages, rules, skills, status and dialogs.
- `src/shared/`: language, version checks and shared React exports.
- `src/styles/`: directly editable CSS.
- `src/vendor/drill.js`: retained upstream drill console, only module-isolated; this does not mean its functionality has been audited.

Removed disabled legacy fallback/continuation, floating-window positioning, send-widget copies and their styles from the independent UI; official plugin behavior is unchanged. The Rules page reads the current session directory directly and refreshes when the session changes; late responses from old requests cannot overwrite newer state. The skills API falls back to the legacy route only on 404/405; a 500 or malformed response does not retry a write that may already have executed.

During development run `npm ci --ignore-scripts --legacy-peer-deps`, `npm run build`, `npm test`. CI checks that source and the committed build output match; tests do not modify real configuration. Modular source code does not mean the upstream is defect-free; verify modules individually afterward.

## 1.1.2 fixes

Legacy-entry hiding styles no longer depend on the React style node inside shell.overlay. Even if the overlay does not render because pages are closed or switched, legacy floating buttons and the legacy panel stay hidden; disabling this UI plugin restores them through the lifecycle. Regression coverage includes a completely unrendered overlay, unmount after mount and plugin cleanup, without changing official plugin files, prompts or personal settings.
