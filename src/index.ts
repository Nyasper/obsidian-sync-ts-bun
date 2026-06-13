import { Command } from "commander";
import path from "path";
import fs from "fs/promises";
import picocolors from "picocolors";
import ora from "ora";
import { 
  getResolvedVaults,
  type ResolvedVault
} from "./config";
import { 
  startLoginFlow, 
  isAuthenticated, 
  getAuthenticatedDriveClient 
} from "./auth";
import { SyncDatabase } from "./db";
import { DriveClientWrapper } from "./drive";
import { SyncEngine, type SyncDirection, type ConflictStrategy } from "./sync";

const program = new Command();

program
  .name("obsidian-gdrive-sync")
  .description("Sincroniza bóvedas de Obsidian con Google Drive usando Bun y SQLite")
  .version("1.0.0")
  .option("-d, --direction <type>", "Dirección: 'bidirectional', 'upload-only' o 'download-only'", "bidirectional")
  .option("-s, --strategy <type>", "Estrategia ante conflictos: 'keep-both', 'local-wins' o 'remote-wins'", "keep-both")
  .option("--dry-run", "Muestra los cambios que se realizarían sin llegar a aplicarlos")
  .argument("[vault-name]", "Nombre de una bóveda específica a sincronizar (por defecto todas)")
  .action(async (vaultName) => {
    // Default action if no subcommand is provided
    const opts = program.opts();
    const resolvedVaults = await getResolvedVaults();
    
    let vaultsToSync = resolvedVaults;
    if (vaultName) {
      const target = resolvedVaults.find(v => v.name.toLowerCase() === vaultName.toLowerCase());
      if (!target) {
        console.error(picocolors.red(`❌ Error: Bóveda '${vaultName}' no encontrada en config.json.`));
        process.exit(1);
      }
      vaultsToSync = [target];
    }
    
    await handleSync(vaultsToSync, {
      direction: opts.direction,
      strategy: opts.strategy,
      dryRun: opts.dryRun
    });
  });

// Helper function to execute sync logic for a list of vaults
async function handleSync(vaults: ResolvedVault[], options: { direction: string; strategy: string; dryRun?: boolean }) {
  if (vaults.length === 0) {
    console.log(picocolors.yellow("⚠️  No hay bóvedas configuradas en config.json ni descubiertas en vaultsParentDir."));
    return;
  }

  if (!await isAuthenticated()) {
    console.error(picocolors.red("❌ Error: No estás autenticado. Por favor ejecuta 'login' primero."));
    process.exit(1);
  }

  const drive = await getAuthenticatedDriveClient();
  const driveWrapper = new DriveClientWrapper(drive);

  for (const vault of vaults) {
    console.log(picocolors.cyan("\n========================================================"));
    console.log(picocolors.bold(`Bóveda: ${picocolors.yellow(vault.name)}`));
    console.log(`Ruta Local: ${picocolors.dim(vault.localPath)}`);
    console.log(picocolors.cyan("========================================================"));

    const db = new SyncDatabase(vault.localPath);
    await db.init();

    let folderId = db.getConfig("drive_folder_id");
    
    // Auto-setup remote folder ID in vault DB if not present
    if (!folderId) {
      if (options.dryRun) {
        console.log(picocolors.yellow(`[Simulación] Se creará la carpeta '${vault.driveFolder}' en Google Drive`));
        folderId = "dry-run-dummy-id";
      } else {
        const spinner = ora(`Buscando/creando carpeta remota '${vault.driveFolder}' en Google Drive...`).start();
        try {
          folderId = await driveWrapper.getOrCreateFolder(vault.driveFolder);
          db.setConfig("drive_folder_id", folderId);
          db.setConfig("drive_folder_name", vault.driveFolder);
          if (!db.getConfig("ignore_patterns")) {
            db.setConfig("ignore_patterns", JSON.stringify([]));
          }
          spinner.succeed(`Vinculada con carpeta de Drive: '${vault.driveFolder}' (ID: ${folderId})`);
        } catch (e) {
          spinner.fail(`Error al buscar/crear carpeta remota: ${(e as Error).message}`);
          db.close();
          continue;
        }
      }
    }

    try {
      const engine = new SyncEngine(vault.localPath, folderId, driveWrapper, db);
      const plan = await engine.generatePlan({
        direction: options.direction as SyncDirection,
        conflictStrategy: options.strategy as ConflictStrategy,
        dryRun: options.dryRun
      });

      await engine.executePlan(plan, {
        direction: options.direction as SyncDirection,
        conflictStrategy: options.strategy as ConflictStrategy,
        dryRun: options.dryRun
      });
    } catch (err) {
      console.error(picocolors.red(`❌ Error al sincronizar la bóveda '${vault.name}':`), (err as Error).message);
    } finally {
      db.close();
    }
  }
}

// --- LOGIN COMMAND ---
program
  .command("login")
  .description("Iniciar sesión en Google Drive usando tu archivo credentials.json")
  .argument("[credentials-path]", "Ruta al archivo credentials.json (por defecto la configurada en config.json)")
  .action(async (credentialsPath) => {
    try {
      await startLoginFlow(credentialsPath);
    } catch (err) {
      console.error(picocolors.red("\n❌ Error en la autenticación:"), (err as Error).message);
      process.exit(1);
    }
  });

// --- STATUS COMMAND ---
program
  .command("status")
  .description("Muestra el estado de sincronización y los cambios pendientes para las bóvedas (sin aplicarlos)")
  .argument("[vault-name]", "Nombre de una bóveda específica (por defecto todas)")
  .action(async (vaultName) => {
    const opts = program.opts();
    const resolvedVaults = await getResolvedVaults();
    
    let vaultsToSync = resolvedVaults;
    if (vaultName) {
      const target = resolvedVaults.find(v => v.name.toLowerCase() === vaultName.toLowerCase());
      if (!target) {
        console.error(picocolors.red(`❌ Error: Bóveda '${vaultName}' no encontrada en config.json.`));
        process.exit(1);
      }
      vaultsToSync = [target];
    }

    await handleSync(vaultsToSync, {
      direction: opts.direction,
      strategy: opts.strategy,
      dryRun: true
    });
  });

// --- SYNC COMMAND ---
program
  .command("sync")
  .description("Sincroniza los archivos de las bóvedas locales con Google Drive")
  .argument("[vault-name]", "Nombre de una bóveda específica a sincronizar (por defecto todas)")
  .action(async (vaultName) => {
    const opts = program.opts();
    const resolvedVaults = await getResolvedVaults();
    
    let vaultsToSync = resolvedVaults;
    if (vaultName) {
      const target = resolvedVaults.find(v => v.name.toLowerCase() === vaultName.toLowerCase());
      if (!target) {
        console.error(picocolors.red(`❌ Error: Bóveda '${vaultName}' no encontrada en config.json.`));
        process.exit(1);
      }
      vaultsToSync = [target];
    }

    await handleSync(vaultsToSync, {
      direction: opts.direction,
      strategy: opts.strategy,
      dryRun: opts.dryRun
    });
  });

program.parse(process.argv);
