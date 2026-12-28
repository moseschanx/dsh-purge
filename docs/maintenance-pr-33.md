# PR #33: nested host location and selfcheck statistics

Two layouts are supported: components located directly under `@deepseek-ai/`, or under `@deepseek-ai/dsh/node_modules/@deepseek-ai/`. The user can specify the outer scope, the `dsh` package directory, or the component root.

## Resolve the entry point and the component separately

- `currentHost()` keeps the historical meaning of the install instance root; it must not be changed just to read the component version, since the installer uses that root to find the CLI.
- `normalizeHostBase()` only probes the selected directory and two fixed subpaths; it does not scan PATH, global npm, other Desktop installs, or user directories.
- selfcheck uses the same component resolution for explicit paths, `DSH_BASE`, `PURGE_DSH_CLI`, and the running argv.
- The install CLI supports the outer scope, the package directory, and that package's nested component root; it checks the package name and bin path and must not search upward arbitrarily.
- When the bare CLI provides no instance information, unknown is preserved. Specify `DSH_BASE` or `PURGE_DSH_CLI`; results from some other install must not be counted for the current instance.

## Counting conventions

selfcheck counts original patch entries; the panel has merged display groups, so the two numbers are not guaranteed to match. Failures must not be hidden just to make the numbers match.

- `applied` / `already`: confirmed complete.
- `na`, `off`: explicitly not applicable or off; they do not enter the applicable-entry denominator.
- `skipped`: excluded only when `settleWhenAbsent` explicitly says no migration is needed; other skips keep their diagnostics.
- `missing_file`: excluded only when the metadata marks it optional; a required target that is missing still counts in the denominator and warns, including entries not assigned to an existing named layer.
- Unknown status and read failures cannot be converted into success.

All determinations only affect diagnostics. The host patch table, prompt policies, tool registration, user permissions, and update preferences are unchanged.

## Verification

The new regression first reproduces CLI location failure and "all complete" while a required file is missing on the original PR, then verifies the fix. It covers the three paths, argv/CLI entry points, multiple coexisting installs, bad paths, the limited probe scope, real selfcheck counts, unknown status, and skipped status.

On a Windows real machine, using a new isolated directory and profile, the real DSH CLI performed release install, candidate upgrade, backup rollback, another upgrade, and recovery from an install-verification failure. Real Electron/Cordis verified plugin entry, commands, tools, prompt sections, and route registration and release. Isolated tests neither start nor restart the user's DSH and do not modify the proxy.

The candidate test package uses the `1.6.30-pr33.1` identifier, only for isolated acceptance, and is not an official release. The actual fix shipped in 1.6.30; PR #33 has been merged.


Measured results: macOS full test, 205 items (200 passed, 5 skipped for platform); Windows 11 / Node 22.23.2 full test, 205 items (201 passed, 4 skipped for platform); Electron 44.7.0 passed. A real nested install of the official npm `@deepseek-ai/dsh@0.2.1-rc.2` completed install, rollback, and failure recovery under all three root directories. The npm DSH needs an executable pnpm; the tests only add an isolated tool directory to the test process PATH and do not modify the system PATH.

The reproducible real-CLI test entry point is `scripts/verify-rollback-runtime.mjs <baseline.tgz> <candidate.tgz>`. First initialize a new empty profile with the target DSH CLI, then provide `PURGE_TEST_HOME` / `PURGE_TEST_PROFILE` and `PURGE_DSH_CLI`. To verify the nested layout, point `PURGE_TEST_HOST_BASE` at the outer `@deepseek-ai` directory of the isolated npm install and unset `PURGE_DSH_CLI`; the script then performs maintenance using the outer root, package root, and component root respectively. Do not specify your everyday home/profile.
