import fs from "node:fs";

// Editors can atomically replace a file while preserving both length and mtime.
// Follow the user's settings symlink, but never mistake a broken link for absence.
export function fileRevision(file) {
  const st = fs.statSync(file, {bigint:true, throwIfNoEntry:false});
  if (!st) {
    if (fs.lstatSync(file, {throwIfNoEntry:false}))
      throw Object.assign(Error("Missing target for symbolic link " + file), {code:"ENOENT"});
    return null;
  }
  if (!st.isFile()) throw Object.assign(Error("Expected a regular file at " + file), {code:"EINVAL"});
  return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(":");
}
