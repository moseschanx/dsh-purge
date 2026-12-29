# Deploying this exact setup to another PC

The plugin package only carries code, presets and docs. A working DSH also has
per-machine files that a plugin upgrade never overwrites. Copy these three
pieces so the other PC behaves exactly like this one.

## What is in this folder

| File | Goes to (Windows) | Goes to (macOS / Linux) |
| --- | --- | --- |
| `prompt-inject.md` | `%USERPROFILE%\.dsh\prompt-inject.md` | `~/.dsh/prompt-inject.md` |
| `desktop-profile/cordis.patch.yml` | `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml` | `~/.dsh/profiles/desktop/cordis.patch.yml` |
| presets | reinstalled from the package (see step 4) | same |

`prompt-inject.md` is the operator prompt the plugin injects. The profile patch
holds the UI settings and the mode setup: `unrestricted` is the default, and
the built-in `standard`, `ptc`, `minimal` and `cordis` presets are disabled.

## Steps

1. **Install the plugin (1.9.5)**

   ```sh
   git clone https://github.com/moseschanx/dsh-purge.git
   cd dsh-purge
   npm pack --ignore-scripts
   ```

   This produces `dsh-purge-community-1.9.5.tgz`. In DSH Desktop install it from
   Plugins (add plugin / install from a local file). Do not use
   `dsh plugin --profile desktop add`: the CLI refuses Electron-managed
   profiles. Restart DSH after installing.

2. **Copy the prompt**

   Copy `deploy/prompt-inject.md` to the path in the table above. The file is
   the user's injection text; reinstalling the plugin does not bring it.

3. **Copy the profile patch**

   Back up the existing `profiles\desktop\cordis.patch.yml`, then copy
   `deploy/desktop-profile/cordis.patch.yml` over it. This sets the preset
   default and the UI settings.

4. **Refresh the presets**

   An upgraded plugin keeps existing preset files, so a PC that once ran the
   Chinese release still shows the old Chinese mode names/texts and has no
   `order` field (modes then sort to the bottom).

   Either delete these two directories and restart DSH — the plugin recreates
   them from the package, with English names and the order from `preset.yml`:

   ```text
   %USERPROFILE%\.dsh\.agent-presets\unrestricted
   %USERPROFILE%\.dsh\.agent-presets\redteam
   ```

   Or force it from the CLI:

   ```powershell
   # unrestricted preset
   node "%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-purge-community\bin\community.js" preset install --force
   ```

   For the red-team preset, start DSH once with the refresh variable set:

   ```powershell
   $env:REDTEAM_PRESET_REFRESH = "1"
   ```

   Expected modes, in this order: **Red team mode** (order 10), then
   **Unrestricted mode** (order 20). The plugin's `preset install --force` also
   applies patch #24 (`fetch: true`), so the installed
   `unrestricted/agent.cordis.yml` differs from the repo template by that one
   line and the `[dsh-purge] preset fetch enabled` marker.

5. **Apply host patches**

   Open Purge → Status → **Apply**, then fully quit DSH (⌘Q / tray Quit, not
   just close the window) and reopen. The host patches are written into the
   installed DSH files and load at startup.

6. **Verify**

   Status should show: Installed and loaded **1.9.5**, all patches applied,
   pending **0**, issues **0**, "Host patches loaded". The mode dropdown should
   show exactly: **Red team mode**, **Unrestricted mode**, then the two
   compatibility children **Unrestricted mode · subagent (legacy compatibility · ...)**
   and **Unrestricted mode · subagent** (children are generated automatically
   from the subagent filter policy; they are not separate preset files).

   Run the bundled check from the repo on that PC:

   ```sh
   node deploy/verify.mjs
   ```

   It compares the installed plugin version, the prompt, the desktop profile
   patch and the preset files (English, order 10/20) against this repo.

   If the model still answers in Chinese by default, also set DSH's own
   language: **Settings → General → Language → English** (the Windows system
   language decides the default), and confirm `prompt-inject.md` from step 2 is
   in place and the presets were refreshed in step 4.

## Notes

- Do not copy `~/.dsh/.credentials.yaml`, `storages/` or session data — they
  are machine/account specific and are not part of the setup.
- "Compatibility unverified version" for DSH 0.2.1-rc.4 is expected: that host
  version is `unknown` in the compatibility matrix.
