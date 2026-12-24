import path from "node:path";

const isWindows = process.platform === "win32";

/** A path the way this system prints it: with "\" on Windows. */
export function native(text: string): string {
  return text.replaceAll("/", path.sep);
}

/** What goes between two commands on one line: Windows PowerShell has no "&&". */
export const THEN = isWindows ? "; " : " && ";
