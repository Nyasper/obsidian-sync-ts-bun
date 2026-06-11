import { Command } from "commander";
import path from "path";
import fs from "fs/promises";
import picocolors from "picocolors";
import ora from "ora";
import { 
  setActiveVault, 
  getActiveVault 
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
  .version("1.0.0");

// --- AUTH COMMANDS ---
const authCmd = program
  .command("auth")
  .description("Administrar la autenticación con la API de Google Drive");

authCmd
  .command("login")
  .description("Iniciar sesión en Google Drive usando un archivo credentials.json")
  .requiredOption("-c, --credentials <path>", "Ruta al archivo credentials.json descargado de Google Cloud")
  .action(async (options) => {
    try {
      const credPath = path.resolve(options.credentials);
      await startLoginFlow(credPath);
    } catch (err) {
      console.error(picocolors.red("\n❌ Error en la autenticación:"), (err as Error).message);
      process.exit(1);
    }
  });

// --- CONFIG COMMANDS ---
const configCmd = program
  .command("config")
  .description("Configurar los parámetros de sincronización");

configCmd
  .command("set")
  .description("Configurar una bóveda local y asociarla con una carpeta en Google Drive")
  .requiredOption("-v, --vault <path>", "Ruta absoluta a la bóveda local de Obsidian")
  .option("-f, --drive-folder <name>", "Nombre de la carpeta en Google Drive (por defecto el nombre de la bóveda)")
  .action(async (options) => {
    try {
      const vaultPath = path.resolve(options.vault);
      
      // Verify local vault path exists and is a directory
      try {
        const stat = await fs.stat(vaultPath);
        if (!stat.isDirectory()) {
          console.error(picocolors.red(`❌ Error: El path '${vaultPath}' no es un directorio válido.`));
          process.exit(1);
        }
      } catch {
        console.error(picocolors.red(`❌ Error: La bóveda en el path '${vaultPath}' no existe.`));
        process.exit(1);
      }

      // Check authentication
      if (!await isAuthenticated()) {
        console.error(picocolors.red("❌ Error: No estás autenticado. Por favor ejecuta 'auth login' primero."));
        process.exit(1);
      }

      const folderName = options.driveFolder || path.basename(vaultPath);
      
      const spinner = ora(`Conectando con Google Drive y buscando/creando carpeta '${folderName}'...`).start();
      
      const drive = await getAuthenticatedDriveClient();
      const driveWrapper = new DriveClientWrapper(drive);
      
      // Find or create the root sync folder on Google Drive
      const folderId = await driveWrapper.getOrCreateFolder(folderName);
      
      // Initialize the local sync database in the vault
      const db = new SyncDatabase(vaultPath);
      await db.init();
      
      db.setConfig("drive_folder_id", folderId);
      db.setConfig("drive_folder_name", folderName);
      
      if (!db.getConfig("ignore_patterns")) {
        db.setConfig("ignore_patterns", JSON.stringify([]));
      }
      
      db.close();

      // Set as active vault globally
      await setActiveVault(vaultPath);

      spinner.succeed("¡Bóveda configurada exitosamente!");
      console.log(`\n  Bóveda Local:  ${picocolors.cyan(vaultPath)}`);
      console.log(`  Google Drive:  ${picocolors.cyan(`${folderName} (ID: ${folderId})`)}`);
      console.log(`  Estado:        ${picocolors.green("ACTIVA Y CONECTADA")}\n`);
    } catch (err) {
      console.error(picocolors.red("\n❌ Error al configurar la bóveda:"), (err as Error).message);
      process.exit(1);
    }
  });

// --- STATUS COMMAND (DRY RUN) ---
program
  .command("status")
  .description("Muestra el estado de sincronización y los cambios pendientes (sin aplicarlos)")
  .option("-d, --direction <type>", "Dirección: 'bidirectional', 'upload-only' o 'download-only'", "bidirectional")
  .option("-s, --strategy <type>", "Estrategia ante conflictos: 'keep-both', 'local-wins' o 'remote-wins'", "keep-both")
  .action(async (options) => {
    try {
      const vaultPath = await getActiveVault();
      if (!vaultPath) {
        console.error(picocolors.red("❌ Error: No hay ninguna bóveda activa configurada. Ejecuta 'config set' primero."));
        process.exit(1);
      }

      if (!await isAuthenticated()) {
        console.error(picocolors.red("❌ Error: No estás autenticado. Por favor ejecuta 'auth login' primero."));
        process.exit(1);
      }

      const db = new SyncDatabase(vaultPath);
      await db.init();

      const folderId = db.getConfig("drive_folder_id");
      if (!folderId) {
        db.close();
        console.error(picocolors.red("❌ Error: Esta bóveda no está vinculada a Google Drive. Por favor ejecuta 'config set'."));
        process.exit(1);
      }

      console.log(picocolors.bold(`Bóveda Activa: ${picocolors.cyan(vaultPath)}`));
      
      const drive = await getAuthenticatedDriveClient();
      const driveWrapper = new DriveClientWrapper(drive);
      const engine = new SyncEngine(vaultPath, folderId, driveWrapper, db);

      const plan = await engine.generatePlan({
        direction: options.direction as SyncDirection,
        conflictStrategy: options.strategy as ConflictStrategy,
        dryRun: true
      });

      await engine.executePlan(plan, {
        direction: options.direction as SyncDirection,
        conflictStrategy: options.strategy as ConflictStrategy,
        dryRun: true
      });

      db.close();
    } catch (err) {
      console.error(picocolors.red("\n❌ Error al obtener el estado:"), (err as Error).message);
      process.exit(1);
    }
  });

// --- SYNC COMMAND ---
program
  .command("sync")
  .description("Sincroniza los archivos de la bóveda local y Google Drive")
  .option("-d, --direction <type>", "Dirección: 'bidirectional', 'upload-only' o 'download-only'", "bidirectional")
  .option("-s, --strategy <type>", "Estrategia ante conflictos: 'keep-both', 'local-wins' o 'remote-wins'", "keep-both")
  .option("--dry-run", "Muestra los cambios que se realizarían sin llegar a aplicarlos")
  .action(async (options) => {
    try {
      const vaultPath = await getActiveVault();
      if (!vaultPath) {
        console.error(picocolors.red("❌ Error: No hay ninguna bóveda activa configurada. Ejecuta 'config set' primero."));
        process.exit(1);
      }

      if (!await isAuthenticated()) {
        console.error(picocolors.red("❌ Error: No estás autenticado. Por favor ejecuta 'auth login' primero."));
        process.exit(1);
      }

      const db = new SyncDatabase(vaultPath);
      await db.init();

      const folderId = db.getConfig("drive_folder_id");
      if (!folderId) {
        db.close();
        console.error(picocolors.red("❌ Error: Esta bóveda no está vinculada a Google Drive. Por favor ejecuta 'config set'."));
        process.exit(1);
      }

      console.log(picocolors.bold(`Bóveda Activa: ${picocolors.cyan(vaultPath)}`));

      const drive = await getAuthenticatedDriveClient();
      const driveWrapper = new DriveClientWrapper(drive);
      const engine = new SyncEngine(vaultPath, folderId, driveWrapper, db);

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

      db.close();
    } catch (err) {
      console.error(picocolors.red("\n❌ Error durante la sincronización:"), (err as Error).message);
      process.exit(1);
    }
  });

program.parse(process.argv);
