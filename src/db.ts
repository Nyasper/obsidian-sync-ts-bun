import { Database } from "bun:sqlite";
import fs from "fs/promises";
import path from "path";

export interface SyncMetadata {
  id?: number;
  local_path: string;
  drive_id: string;
  md5_checksum: string;
  size: number;
  last_modified_local: number;
  last_modified_remote: string;
  is_directory: number; // 0 for file, 1 for folder
}

export class SyncDatabase {
  private db: Database | null = null;
  private dbPath: string;

  constructor(vaultPath: string) {
    this.dbPath = path.join(vaultPath, ".obsidian-sync", "sync-state.db");
  }

  /**
   * Initializes the database, creating the parent directories and tables if they don't exist.
   */
  async init(): Promise<void> {
    const dir = path.dirname(this.dbPath);
    try {
      await fs.mkdir(dir, { recursive: true });
    } catch (err) {
      // Ignore if dir already exists
    }

    this.db = new Database(this.dbPath);
    
    // Enable WAL mode for better write performance
    this.db.exec("PRAGMA journal_mode = WAL;");

    // Create sync_metadata table
    this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_metadata (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        local_path TEXT UNIQUE,
        drive_id TEXT,
        md5_checksum TEXT,
        size INTEGER,
        last_modified_local INTEGER,
        last_modified_remote TEXT,
        is_directory INTEGER DEFAULT 0
      )
    `);

    // Create config table for vault-specific configuration (like Google Drive Folder ID)
    this.db.run(`
      CREATE TABLE IF NOT EXISTS config (
        key TEXT PRIMARY KEY,
        value TEXT
      )
    `);
  }

  /**
   * Closes the database connection.
   */
  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  private ensureConnected(): Database {
    if (!this.db) {
      throw new Error("Database not initialized. Call init() first.");
    }
    return this.db;
  }

  /**
   * Gets metadata for a specific file by its local path relative to the vault root.
   */
  getFileMetadata(localPath: string): SyncMetadata | null {
    const db = this.ensureConnected();
    const query = db.prepare("SELECT * FROM sync_metadata WHERE local_path = $path");
    const result = query.get({ $path: localPath }) as SyncMetadata | null;
    query.finalize();
    return result;
  }

  /**
   * Gets all file metadata records in the database.
   */
  getAllFileMetadata(): SyncMetadata[] {
    const db = this.ensureConnected();
    const query = db.prepare("SELECT * FROM sync_metadata");
    const results = query.all() as SyncMetadata[];
    query.finalize();
    return results;
  }

  /**
   * Saves or updates a file metadata record.
   */
  saveFileMetadata(meta: SyncMetadata): void {
    const db = this.ensureConnected();
    const query = db.prepare(`
      INSERT OR REPLACE INTO sync_metadata (
        local_path, drive_id, md5_checksum, size, last_modified_local, last_modified_remote, is_directory
      ) VALUES (
        $local_path, $drive_id, $md5_checksum, $size, $last_modified_local, $last_modified_remote, $is_directory
      )
    `);
    
    query.run({
      $local_path: meta.local_path,
      $drive_id: meta.drive_id,
      $md5_checksum: meta.md5_checksum,
      $size: meta.size,
      $last_modified_local: meta.last_modified_local,
      $last_modified_remote: meta.last_modified_remote,
      $is_directory: meta.is_directory
    });
    query.finalize();
  }

  /**
   * Deletes a file metadata record by its local path relative to the vault root.
   */
  deleteFileMetadata(localPath: string): void {
    const db = this.ensureConnected();
    const query = db.prepare("DELETE FROM sync_metadata WHERE local_path = $path");
    query.run({ $path: localPath });
    query.finalize();
  }

  /**
   * Retrieves a configuration value by its key.
   */
  getConfig(key: string): string | null {
    const db = this.ensureConnected();
    const query = db.prepare("SELECT value FROM config WHERE key = $key");
    const result = query.get({ $key: key }) as { value: string } | null;
    query.finalize();
    return result ? result.value : null;
  }

  /**
   * Sets a configuration value.
   */
  setConfig(key: string, value: string): void {
    const db = this.ensureConnected();
    const query = db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ($key, $value)");
    query.run({ $key: key, $value: value });
    query.finalize();
  }

  /**
   * Deletes a configuration value.
   */
  deleteConfig(key: string): void {
    const db = this.ensureConnected();
    const query = db.prepare("DELETE FROM config WHERE key = $key");
    query.run({ $key: key });
    query.finalize();
  }
}
