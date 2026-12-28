# cwd template compatibility fix

This fix is included in Purge Community `1.2.0`; the initial local compatibility package was `1.1.71-compat.cwd.1`. This version only fixes the missing-variable error in prompt rendering; it does not extend or reapply host patches.

Related upstream issue #114 and PR #115 (the original upstream repository is no longer accessible; numbers are for historical record only). The local DSH 0.2.1-rc.1 also only registers provider/model, and injecting `Your working directory is {{cwd}}.` errors before the request is sent.

- Set the config template personaSuffix to empty, avoiding the config layer requiring a nonexistent variable.
- At runtime, choose a dynamic suffix or static fallback based on whether `cwd` in assembled.variables exists and is not undefined.
- Do not modify the user prompt file, do not override a non-default custom suffix, do not change the host assembly in place; repeated processing is idempotent.
- Do not change the model interface, other identity/rule handling logic, existing settings, or the standalone UI plugin.

Run regression tests using the target DSH's real system-prompt module:

```sh
node test/cwd-compat.mjs /absolute/path/to/dsh-system-prompt/lib/index.js
```

Tests cover missing, undefined, valid path, and empty string; each is then tested with missing suffix, old cwd suffix, and custom suffix, 12 scenarios total. Passing the rendering test does not mean all Purge patches have been verified compatible with the new DSH; native conversation acceptance must be checked separately after reloading the plugin.
