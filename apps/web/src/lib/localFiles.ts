import type { ChatFileAttachment } from "../types";
import { randomUUID } from "./utils";

const LOCAL_FILE_PREFIX = "local-file:";
const files = new Map<string, File>();

export const isLocalFile = (id: string) => id.startsWith(LOCAL_FILE_PREFIX);

/** Makes a file of this device viewable as an attachment. Its contents are not uploaded. */
export function registerLocalFile(file: File): ChatFileAttachment {
  const id = `${LOCAL_FILE_PREFIX}${randomUUID()}`;
  files.set(id, file);
  return {
    type: "file",
    id: id as ChatFileAttachment["id"],
    name: file.name,
    mimeType: file.type || "application/octet-stream",
    sizeBytes: file.size,
  };
}

export const readLocalFile = (id: string) => files.get(id) ?? null;
