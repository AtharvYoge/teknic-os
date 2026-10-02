import { z } from "zod";
import { invokeCommand, isTauri } from "./tauri";

const listedFileSchema = z.object({
  path: z.string(),
  name: z.string(),
  size: z.number().int().nonnegative(),
  modifiedAt: z.string(),
});

export interface ListedHistoricalFile {
  path: string;
  name: string;
  size: number;
  modifiedAt: string;
}

/** Desktop folder listing. The host refuses paths outside the selected folder. */
export async function listHistoricalFiles(root: string): Promise<ListedHistoricalFile[]> {
  if (!isTauri()) throw new Error("unavailable");
  return z.array(listedFileSchema).parse(await invokeCommand<unknown>("historical_list_files", { root }));
}

/** Desktop file read. Bytes come back as base64 and are decoded here. */
export async function readHistoricalFile(root: string, path: string): Promise<Uint8Array> {
  if (!isTauri()) throw new Error("unavailable");
  const encoded = z.string().parse(await invokeCommand<unknown>("historical_read_file", { root, path }));
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
