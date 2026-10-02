import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { HistoricalFileInfo, HistoricalFileSource } from "@/modules/historical/domain/model";

function walk(root: string, directory: string, into: HistoricalFileInfo[]): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (relative(root, path).split(/[/\\]/).length > 20) continue;
      walk(root, path, into);
      continue;
    }
    if (!entry.isFile()) continue;
    const stat = statSync(path);
    into.push({ path, name: entry.name, size: stat.size, modifiedAt: stat.mtime.toISOString() });
    if (into.length > 10_000) return;
  }
}

/** Test reader. It never deletes, renames or moves a file. */
export function nodeFileSource(): HistoricalFileSource {
  return {
    list(root) {
      const files: HistoricalFileInfo[] = [];
      walk(root, root, files);
      return Promise.resolve(files);
    },
    read(path) {
      return Promise.resolve(new Uint8Array(readFileSync(path)));
    },
  };
}
