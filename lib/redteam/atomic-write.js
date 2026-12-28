import { closeSync, fsyncSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs'

/**
 * Write a temp file first, fsync it, then rename.
 * When writeFileSync overwrites the original directly, a crash mid-write leaves a
 * half-written JSON file; the read side then swallows the parse error into the
 * default value, and the user's settings silently disappear.
 */
export function atomicWriteFileSync(file, text) {
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now().toString(36)
  const fd = openSync(tmp, 'w')
  try {
    writeSync(fd, text)
    try { fsyncSync(fd) } catch { /* some filesystems don't support it; ignore */ }
  } catch (error) {
    try { closeSync(fd) } catch { /* ignore */ }
    try { unlinkSync(tmp) } catch { /* ignore */ }
    throw error
  }
  try {
    closeSync(fd)
  } catch { /* ignore */ }
  try {
    renameSync(tmp, file)
  } catch (error) {
    try { unlinkSync(tmp) } catch { /* ignore */ }
    throw error
  }
}
