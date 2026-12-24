// The files both checks read.
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";

/**
 * Tracked and new files under `root`, relative to it. Ignored output is left out, and so is a submodule, which is checked
 * in its own repo. A file that was moved away but is still in the index is left out too.
 */
export function listFiles(root) {
  const listed = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8", maxBuffer: 2 ** 26 },
  );
  return listed
    .split("\0")
    .filter(
      (file) => file !== "" && statSync(join(root, file), { throwIfNoEntry: false })?.isFile(),
    );
}
