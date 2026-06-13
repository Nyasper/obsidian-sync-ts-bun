import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { getResolvedVaults } from "../src/config";
import fs from "fs/promises";
import path from "path";

const CONFIG_FILE = path.resolve("config.json");
const CONFIG_BACKUP = path.resolve("config.json.bak");
const TEMP_VAULTS_DIR = path.resolve("temp-test-vaults-parent");

describe("Config Manager", () => {
  beforeAll(async () => {
    // Backup active config.json if exists
    try {
      await fs.copyFile(CONFIG_FILE, CONFIG_BACKUP);
    } catch {
      // Ignore if it didn't exist
    }
    
    // Create temporary vaults directories for testing auto-discovery
    await fs.mkdir(TEMP_VAULTS_DIR, { recursive: true });
    await fs.mkdir(path.join(TEMP_VAULTS_DIR, "VaultA"), { recursive: true });
    await fs.mkdir(path.join(TEMP_VAULTS_DIR, "VaultB"), { recursive: true });
  });

  afterAll(async () => {
    // Clean up temporary directories
    await fs.rm(TEMP_VAULTS_DIR, { recursive: true, force: true });
    
    // Restore backup if existed, otherwise clean up config.json
    try {
      await fs.copyFile(CONFIG_BACKUP, CONFIG_FILE);
      await fs.unlink(CONFIG_BACKUP);
    } catch {
      try {
        await fs.unlink(CONFIG_FILE);
      } catch {
        // Ignore
      }
    }
  });

  test("should resolve explicit vaults and auto-discovered vaults from parent directory", async () => {
    const testConfig = {
      credentialsPath: "./credentials.json",
      tokensPath: "./tokens.json",
      vaultsParentDir: TEMP_VAULTS_DIR,
      vaults: [
        {
          localPath: "./explicit-vault",
          driveFolder: "DriveExplicit"
        }
      ]
    };

    await fs.writeFile(CONFIG_FILE, JSON.stringify(testConfig, null, 2), "utf-8");

    const resolved = await getResolvedVaults();
    
    // Should have resolved 1 explicit + 2 auto-discovered under vaultsParentDir = 3 vaults total
    expect(resolved.length).toBe(3);
    
    const explicit = resolved.find(v => v.name === "explicit-vault");
    expect(explicit).toBeDefined();
    expect(explicit!.driveFolder).toBe("DriveExplicit");

    const vaultA = resolved.find(v => v.name === "VaultA");
    expect(vaultA).toBeDefined();
    expect(vaultA!.driveFolder).toBe("VaultA");

    const vaultB = resolved.find(v => v.name === "VaultB");
    expect(vaultB).toBeDefined();
    expect(vaultB!.driveFolder).toBe("VaultB");
  });
});
