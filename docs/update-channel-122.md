# #122: Update network and credential file permissions

This change only modifies the update channel and credential file handling. It does not modify host patches, prompts, permission selection or the auto-update switch. It does not restart DSH automatically, and it does not change the system proxy, TUN, Defender or the allowlist.

## Behavior

- The Windows static WinINET configuration is preferably obtained read-only through the system `reg.exe`; when that fails or the encoding/format is ambiguous, the system Windows PowerShell 5.1 is used to read it as UTF-8. Successful results are cached for 30 seconds, failures are not cached; PAC/WPAD is never executed. The two Windows helpers use the Windows PowerShell 5.1 system modules only inside their own child processes, to avoid inheriting PowerShell 7 module paths that make commands such as `Get-Acl` fail to load; the parent process and the system environment stay unchanged.
- The existing explicit update proxy, the environment variables and the `NO_PROXY` precedence are preserved. A failed proxy probe is explicitly marked as "HTTP has not been sent yet" and never silently falls back to a direct connection; a degraded release listing also keeps its original reason instead of lumping everything under "GitHub API unavailable".
- `ECONNRESET`, `ECONNREFUSED`, `EPIPE`, `ETIMEDOUT`, `EAI_AGAIN`, `ENETUNREACH` and `EHOSTUNREACH` are retried at most twice, with a 150/300 ms backoff. Redirects share the same retry budget; probe, transfer and backoff are all bounded by the original request's total timeout. Retrying after a partial body discards that body.
- HTTP errors, authentication failures, certificate errors, proxy configuration errors, origin restrictions, oversized files and SHA256 mismatches are not masked by this retry layer. The existing atom/cache/archive fallback channel policy is unchanged; the token is still sent only to the GitHub API.
- On Windows, the first read of an existing `update-channel.json` tightens the old file's DACL without modifying its content; a new file is first created with a protected DACL inside a protected staging directory, then the plaintext is written and atomically replaced. Only the current process user, SYSTEM and Administrators are allowed; ordinary Users permissions are not inherited. The credential is passed through the child process's stdin, not through command arguments, environment variables or error output.
- macOS/Linux keep the file mode `0600` and atomic replacement. Behavior preferences and the credential are stored separately; changing only the check interval does not rewrite the token. An empty token means keep; only an explicit clear deletes it. Malformed JSON reports only a format error and does not output the raw text.
- File-in-use, read-only files, helper protection failures and similar cases fail explicitly and keep the old credential. Only this round's exact staging files and directories are cleaned up; link targets are never cleaned up recursively.

## Test entry points

```sh
node --test test/update-http.test.mjs test/update-resilience.test.mjs test/update-secrets.test.mjs test/update-policy.test.mjs test/update-proxy-runtime.test.mjs
# separately downloaded Electron; must not point at the official DSH
PURGE_ELECTRON_EXEC=/path/to/isolated/Electron node scripts/check-update-runtime.mjs
# reads the real WinINET and public GitHub release information read-only; prints no proxy or credential values
node scripts/check-update-channel-runtime.mjs
```

On Windows, run the same Node scripts after setting `PURGE_ELECTRON_EXEC` in the current test process. The TLS tests use a temporary self-signed CA, trusted only through the child process's `NODE_EXTRA_CA_CERTS`; TLS verification is not disabled and the system certificate store is not modified. Without OpenSSL, provide a `PURGE_TEST_TLS_DIR` containing `key.pem` / `cert.pem`; otherwise that item is explicitly skipped and cannot be claimed as accepted.

## Measured scope and limits

- macOS and the local Windows 11 4090 machine: real public GitHub requests return HTTP 200; on the 4090, three real `reg.exe` probes take about 9–11 ms, and the actual PowerShell fallback read matches. This is not a performance guarantee for every machine.
- Isolated Electron 44.7.0 on both platforms: real HTTPS → CONNECT / SOCKS, connection reset, mid-stream truncation, timeout, credential isolation across redirects and download SHA256 verification; on Windows, real inherited ACLs, old-file migration, read-only file failure, file-in-use failure and recovery after release. Fake tokens and all modifications stay inside temporary directories.
- On the 4090, also reproduced with the actual PowerShell 7.6.5 module path: the old helper's Get-Acl failed to load, and after correcting the child-process module path it succeeded; automatic regressions also cover real 8.3 short paths and incompatible modules.
- This time there was no on-machine retest in the reporter's Windows 10 19041 / specific Clash TUN fakeIP environment; the reporter is still asked to confirm after updating whether the original failure is gone. Do not therefore declare that their proxy, DNS or all network faults are fixed.
- ACLs are local access control, not encryption; they cannot protect credentials from a process of the same user, from SYSTEM or from an administrator. Services sharing a profile must use the correct runtime account; do not widen the ACL just to pass tests. The read-permission check works from file identity and metadata caching; it is not continuous file monitoring.
