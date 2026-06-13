import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { SyncDatabase } from "../src/db";
import fs from "fs/promises";
import path from "path";

const TEST_VAULT = path.join(import.meta.dir, "../test-vault-temp");

describe("SyncDatabase", () => {
  let db: SyncDatabase;

  beforeAll(async () => {
    await fs.mkdir(TEST_VAULT, { recursive: true });
    db = new SyncDatabase(TEST_VAULT);
    await db.init();
  });

  afterAll(async () => {
    db.close();
    await fs.rm(TEST_VAULT, { recursive: true, force: true });
  });

  test("should set and get config", () => {
    db.setConfig("test_key", "test_value");
    expect(db.getConfig("test_key")).toBe("test_value");
  });

  test("should save and retrieve file metadata", () => {
    const meta = {
      local_path: "Notes/Hello.md",
      drive_id: "drive-id-123",
      md5_checksum: "md5-abc",
      size: 500,
      last_modified_local: 1600000000000,
      last_modified_remote: "2026-06-11T20:00:00Z",
      is_directory: 0
    };

    db.saveFileMetadata(meta);
    const retrieved = db.getFileMetadata("Notes/Hello.md");
    expect(retrieved).not.toBeNull();
    expect(retrieved!.drive_id).toBe("drive-id-123");
    expect(retrieved!.size).toBe(500);
    expect(retrieved!.is_directory).toBe(0);
  });

  test("should delete file metadata", () => {
    db.deleteFileMetadata("Notes/Hello.md");
    expect(db.getFileMetadata("Notes/Hello.md")).toBeNull();
  });
});
