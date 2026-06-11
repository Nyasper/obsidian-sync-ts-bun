import os from "os";
import path from "path";
import fs from "fs/promises";

export interface GlobalConfig {
  activeVaultPath?: string;
  vaults: string[];
  credentialsPath?: string;
}

const CONFIG_DIR = path.join(os.homedir(), ".config", "obsidian-gdrive-sync");
const CONFIG_FILE = path.join(CONFIG_DIR, "config.json");
const TOKENS_FILE = path.join(CONFIG_DIR, "tokens.json");

/**
 * Ensures that the global configuration directory exists.
 */
export async function ensureConfigDir(): Promise<string> {
  try {
    await fs.mkdir(CONFIG_DIR, { recursive: true });
  } catch (err) {
    // Ignore error if directory already exists
  }
  return CONFIG_DIR;
}

/**
 * Loads the global configuration from disk.
 * Returns default configuration if the file does not exist.
 */
export async function loadGlobalConfig(): Promise<GlobalConfig> {
  await ensureConfigDir();
  try {
    const data = await fs.readFile(CONFIG_FILE, "utf-8");
    return JSON.parse(data) as GlobalConfig;
  } catch (error) {
    // Return default config if file does not exist
    return {
      vaults: [],
    };
  }
}

/**
 * Saves the global configuration to disk.
 */
export async function saveGlobalConfig(config: GlobalConfig): Promise<void> {
  await ensureConfigDir();
  await fs.writeFile(CONFIG_FILE, JSON.stringify(config, null, 2), "utf-8");
}

/**
 * Sets the active vault path, adding it to the list of known vaults if not already present.
 */
export async function setActiveVault(vaultPath: string): Promise<void> {
  const absolutePath = path.resolve(vaultPath);
  const config = await loadGlobalConfig();
  config.activeVaultPath = absolutePath;
  if (!config.vaults.includes(absolutePath)) {
    config.vaults.push(absolutePath);
  }
  await saveGlobalConfig(config);
}

/**
 * Gets the active vault path. Returns undefined if none set.
 */
export async function getActiveVault(): Promise<string | undefined> {
  const config = await loadGlobalConfig();
  return config.activeVaultPath;
}

/**
 * Returns the path to the tokens.json file.
 */
export function getTokensPath(): string {
  return TOKENS_FILE;
}

/**
 * Returns the config directory path.
 */
export function getConfigDir(): string {
  return CONFIG_DIR;
}
