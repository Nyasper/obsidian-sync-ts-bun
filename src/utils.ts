import crypto from "crypto";
import fs from "fs";
import path from "path";

/**
 * Calculates the MD5 checksum of a file.
 */
export function calculateMD5(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("md5");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (data) => hash.update(data));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", (err) => reject(err));
  });
}

/**
 * Normalizes path separators to use forward slashes.
 */
export function normalizePath(p: string): string {
  return p.replace(/\\/g, "/");
}

/**
 * Checks if a path should be ignored.
 * @param relativePath Path relative to the vault root (e.g. "Folder/Note.md" or ".obsidian/workspace.json")
 * @param extraPatterns Optional custom ignore patterns (regex-like or exact matching)
 */
export function shouldIgnore(relativePath: string, extraPatterns: string[] = []): boolean {
  const normalized = normalizePath(relativePath);
  const segments = normalized.split("/");

  // Standard ignored files and folders
  const defaultIgnores = [
    ".git",
    "node_modules",
    ".DS_Store",
    "desktop.ini",
    "thumbs.db",
    ".obsidian-sync" // Our database and sync config folder
  ];

  // If any directory segment is in the default ignores, ignore it
  for (const segment of segments) {
    if (defaultIgnores.includes(segment)) {
      return true;
    }
  }

  // Ignore Obsidian workspace files
  if (normalized === ".obsidian/workspace" || normalized === ".obsidian/workspace.json") {
    return true;
  }

  // Custom patterns matching
  for (const pattern of extraPatterns) {
    const normalizedPattern = normalizePath(pattern);
    
    // Simple wildcard conversion (e.g., "*.log" -> "^.*\.log$")
    const regexPattern = normalizedPattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&") // escape special regex chars except *
      .replace(/\*/g, ".*");                // turn glob * into regex .*
      
    try {
      const regex = new RegExp(`^${regexPattern}$`, "i");
      if (regex.test(normalized) || segments.some(s => regex.test(s))) {
        return true;
      }
    } catch (e) {
      // If regex parsing fails, do literal inclusion check
      if (normalized.includes(normalizedPattern)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Formats a size in bytes into a human-readable string (KB, MB, GB).
 */
export function formatSize(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

/**
 * Resolves an absolute path to be relative to the vault root directory.
 */
export function getRelativePath(absolutePath: string, vaultPath: string): string {
  const relative = path.relative(path.resolve(vaultPath), path.resolve(absolutePath));
  return normalizePath(relative);
}

/**
 * Resolves a relative path within a vault to an absolute path on disk.
 */
export function getAbsolutePath(relativePath: string, vaultPath: string): string {
  return path.resolve(vaultPath, relativePath);
}
