import path from "path";
import fs from "fs/promises";

export interface VaultEntry {
  localPath: string;
  driveFolder?: string;
}

export interface ProjectConfig {
  credentialsPath?: string;
  tokensPath?: string;
  vaultsParentDir?: string;
  vaults?: VaultEntry[];
}

export interface ResolvedVault {
  name: string;
  localPath: string;
  driveFolder: string;
}

const CONFIG_FILE = path.resolve("config.json");

/**
 * Default template configuration.
 */
const DEFAULT_CONFIG: ProjectConfig = {
  credentialsPath: "./credentials.json",
  tokensPath: "./tokens.json",
  vaultsParentDir: "",
  vaults: [
    {
      localPath: "./my-vault",
      driveFolder: "Obsidian-MyVault"
    }
  ]
};

/**
 * Ensures that the config.json file exists.
 * If not, creates a template file.
 */
export async function ensureConfigFile(): Promise<void> {
  try {
    await fs.access(CONFIG_FILE);
  } catch {
    // Write default template if config.json does not exist
    await fs.writeFile(CONFIG_FILE, JSON.stringify(DEFAULT_CONFIG, null, 2), "utf-8");
    console.log(`\n⚠️  Creado archivo plantilla 'config.json' en la raíz del proyecto.`);
    console.log(`   Por favor edítalo con las rutas de tus bóvedas antes de sincronizar.\n`);
  }
}

/**
 * Loads the project configuration.
 */
export async function loadProjectConfig(): Promise<ProjectConfig> {
  await ensureConfigFile();
  try {
    const data = await fs.readFile(CONFIG_FILE, "utf-8");
    return JSON.parse(data) as ProjectConfig;
  } catch (error) {
    throw new Error(`Error al leer o parsear 'config.json': ${(error as Error).message}`);
  }
}

/**
 * Returns the resolved credentials path.
 */
export async function getCredentialsPath(): Promise<string> {
  const config = await loadProjectConfig();
  return path.resolve(config.credentialsPath || "./credentials.json");
}

/**
 * Returns the resolved tokens path.
 */
export async function getTokensPath(): Promise<string> {
  const config = await loadProjectConfig();
  return path.resolve(config.tokensPath || "./tokens.json");
}

/**
 * Normalizes backslashes to forward slashes.
 */
function normalizePath(p: string): string {
  return p.replace(/\\/g, "/");
}

/**
 * Resolves all configured and auto-discovered vaults from config.json.
 */
export async function getResolvedVaults(): Promise<ResolvedVault[]> {
  const config = await loadProjectConfig();
  const resolved: ResolvedVault[] = [];
  const processedPaths = new Set<string>();

  // 1. Process explicitly defined vaults
  if (config.vaults) {
    for (const v of config.vaults) {
      if (v.localPath) {
        const absPath = path.resolve(v.localPath);
        const name = path.basename(absPath);
        resolved.push({
          name,
          localPath: absPath,
          driveFolder: v.driveFolder || name
        });
        processedPaths.add(normalizePath(absPath));
      }
    }
  }

  // 2. Process vaultsParentDir if defined
  if (config.vaultsParentDir) {
    const parentPath = path.resolve(config.vaultsParentDir);
    try {
      const entries = await fs.readdir(parentPath, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const absPath = path.join(parentPath, entry.name);
          const normalizedAbs = normalizePath(absPath);
          
          // Skip hidden directories (e.g. .git, .obsidian-sync)
          if (entry.name.startsWith(".")) continue;
          
          if (!processedPaths.has(normalizedAbs)) {
            resolved.push({
              name: entry.name,
              localPath: absPath,
              driveFolder: entry.name
            });
            processedPaths.add(normalizedAbs);
          }
        }
      }
    } catch (e) {
      // Only warn if vaultsParentDir was explicitly configured but failed to read
      if (config.vaultsParentDir.trim() !== "") {
        console.warn(
          `⚠️  No se pudo leer el directorio vaultsParentDir '${config.vaultsParentDir}': ${(e as Error).message}`
        );
      }
    }
  }

  return resolved;
}
