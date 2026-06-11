import fs from "fs/promises";
import path from "path";
import ora from "ora";
import cliProgress from "cli-progress";
import picocolors from "picocolors";
import type { SyncDatabase, SyncMetadata } from "./db";
import type { DriveClientWrapper, RemoteFile } from "./drive";
import { 
  calculateMD5, 
  getRelativePath, 
  getAbsolutePath, 
  shouldIgnore, 
  formatSize 
} from "./utils";

export type SyncDirection = "bidirectional" | "upload-only" | "download-only";
export type ConflictStrategy = "keep-both" | "local-wins" | "remote-wins";

export interface SyncOptions {
  direction: SyncDirection;
  conflictStrategy: ConflictStrategy;
  dryRun?: boolean;
}

interface LocalFile {
  relativePath: string;
  absolutePath: string;
  size: number;
  lastModified: number; // mtimeMs
  isDirectory: boolean;
}

export interface SyncPlan {
  directoriesToCreateRemote: string[];
  directoriesToCreateLocal: string[];
  directoriesToDeleteRemote: { relativePath: string; driveId: string }[];
  directoriesToDeleteLocal: string[];
  
  filesToUpload: { relativePath: string; type: "create" | "update"; size: number }[];
  filesToDownload: { relativePath: string; driveId: string; type: "create" | "update"; size: number }[];
  filesToDeleteRemote: { relativePath: string; driveId: string }[];
  filesToDeleteLocal: string[];
  
  conflicts: { relativePath: string; reason: string }[];
}

/**
 * Recursively scans a local directory, returning a flat list of files and folders.
 */
async function scanLocalVault(
  dir: string, 
  vaultPath: string, 
  extraPatterns: string[] = []
): Promise<Map<string, LocalFile>> {
  const localMap = new Map<string, LocalFile>();
  
  async function walk(currentDir: string) {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const absolutePath = path.join(currentDir, entry.name);
      const relativePath = getRelativePath(absolutePath, vaultPath);
      
      if (shouldIgnore(relativePath, extraPatterns)) {
        continue;
      }
      
      if (entry.isDirectory()) {
        localMap.set(relativePath, {
          relativePath,
          absolutePath,
          size: 0,
          lastModified: 0,
          isDirectory: true
        });
        await walk(absolutePath);
      } else if (entry.isFile()) {
        const stat = await fs.stat(absolutePath);
        localMap.set(relativePath, {
          relativePath,
          absolutePath,
          size: stat.size,
          lastModified: stat.mtimeMs,
          isDirectory: false
        });
      }
    }
  }
  
  await walk(vaultPath);
  return localMap;
}

export class SyncEngine {
  private vaultPath: string;
  private driveFolderId: string;
  private driveClient: DriveClientWrapper;
  private db: SyncDatabase;

  constructor(
    vaultPath: string,
    driveFolderId: string,
    driveClient: DriveClientWrapper,
    db: SyncDatabase
  ) {
    this.vaultPath = path.resolve(vaultPath);
    this.driveFolderId = driveFolderId;
    this.driveClient = driveClient;
    this.db = db;
  }

  /**
   * Generates a sync plan comparing Local files, Remote (Google Drive) files, and local DB State.
   */
  async generatePlan(options: SyncOptions): Promise<SyncPlan> {
    const spinner = ora("Scanning local vault and Google Drive...").start();
    
    // 1. Gather configurations and read ignore patterns from SQLite if present
    const customPatternsJson = this.db.getConfig("ignore_patterns");
    const extraPatterns: string[] = customPatternsJson ? JSON.parse(customPatternsJson) : [];
    
    // 2. Perform scans
    const localFiles = await scanLocalVault(this.vaultPath, this.vaultPath, extraPatterns);
    let remoteFiles: Map<string, RemoteFile>;
    try {
      remoteFiles = await this.driveClient.listAllFiles(this.driveFolderId);
    } catch (err) {
      spinner.fail("Failed to list Google Drive files.");
      throw err;
    }
    
    const dbFilesList = this.db.getAllFileMetadata();
    const dbFiles = new Map<string, SyncMetadata>();
    for (const record of dbFilesList) {
      dbFiles.set(record.local_path, record);
    }
    
    spinner.succeed("Scan complete!");
    
    // 3. Define the SyncPlan structure
    const plan: SyncPlan = {
      directoriesToCreateRemote: [],
      directoriesToCreateLocal: [],
      directoriesToDeleteRemote: [],
      directoriesToDeleteLocal: [],
      filesToUpload: [],
      filesToDownload: [],
      filesToDeleteRemote: [],
      filesToDeleteLocal: [],
      conflicts: []
    };

    // Gather all unique relative paths
    const allPaths = new Set<string>([
      ...localFiles.keys(),
      ...remoteFiles.keys(),
      ...dbFiles.keys()
    ]);
    
    // Process each path
    for (const relPath of allPaths) {
      const local = localFiles.get(relPath);
      const remote = remoteFiles.get(relPath);
      const state = dbFiles.get(relPath);

      // Handle directories separately
      const isDir = (local && local.isDirectory) || (remote && remote.isDirectory) || (state && state.is_directory === 1);
      
      if (isDir) {
        if (options.direction === "upload-only") {
          if (local && !remote) {
            plan.directoriesToCreateRemote.push(relPath);
          } else if (!local && state && remote) {
            plan.directoriesToDeleteRemote.push({ relativePath: relPath, driveId: remote.id });
          }
        } else if (options.direction === "download-only") {
          if (remote && !local) {
            plan.directoriesToCreateLocal.push(relPath);
          } else if (!remote && state && local) {
            plan.directoriesToDeleteLocal.push(relPath);
          }
        } else {
          // bidirectional
          if (local && !remote && !state) {
            // Created locally
            plan.directoriesToCreateRemote.push(relPath);
          } else if (remote && !local && !state) {
            // Created remotely
            plan.directoriesToCreateLocal.push(relPath);
          } else if (local && state && !remote) {
            // Deleted remotely
            plan.directoriesToDeleteLocal.push(relPath);
          } else if (remote && state && !local) {
            // Deleted locally
            plan.directoriesToDeleteRemote.push({ relativePath: relPath, driveId: remote.id });
          }
        }
        continue;
      }

      // Handle files
      const hasLocal = !!local;
      const hasRemote = !!remote;
      const hasState = !!state;

      if (options.direction === "upload-only") {
        if (hasLocal) {
          if (!hasRemote) {
            plan.filesToUpload.push({ relativePath: relPath, type: "create", size: local.size });
          } else {
            // Check if local modified compared to state or remote MD5
            const localModified = hasState ? (local.lastModified !== state.last_modified_local || local.size !== state.size) : true;
            if (localModified) {
              plan.filesToUpload.push({ relativePath: relPath, type: "update", size: local.size });
            }
          }
        } else if (hasState && hasRemote) {
          // File deleted locally, push deletion to remote
          plan.filesToDeleteRemote.push({ relativePath: relPath, driveId: remote.id });
        }
        continue;
      }

      if (options.direction === "download-only") {
        if (hasRemote) {
          if (!hasLocal) {
            plan.filesToDownload.push({ relativePath: relPath, driveId: remote.id, type: "create", size: remote.size || 0 });
          } else {
            // Check if remote modified compared to state
            const remoteModified = hasState ? (remote.md5Checksum !== state.md5_checksum) : true;
            if (remoteModified) {
              plan.filesToDownload.push({ relativePath: relPath, driveId: remote.id, type: "update", size: remote.size || 0 });
            }
          }
        } else if (hasState && hasLocal) {
          // File deleted remotely, push deletion to local
          plan.filesToDeleteLocal.push(relPath);
        }
        continue;
      }

      // BIDIRECTIONAL SYNC DIFF LOGIC
      if (hasLocal && hasRemote && hasState) {
        // Exists everywhere. Check for modifications
        const localModified = local.lastModified !== state.last_modified_local || local.size !== state.size;
        const remoteModified = remote.md5Checksum !== state.md5_checksum;

        if (localModified && remoteModified) {
          // Double-check if local content really changed by comparing MD5
          const localMD5 = await calculateMD5(local.absolutePath);
          if (localMD5 === state.md5_checksum && remote.md5Checksum === state.md5_checksum) {
            // No actual changes on either side (just mtime mismatch)
            continue;
          }
          if (localMD5 === remote.md5Checksum) {
            // Content matches remote, mtime was just touched. Update state only.
            this.db.saveFileMetadata({
              local_path: relPath,
              drive_id: remote.id,
              md5_checksum: remote.md5Checksum,
              size: local.size,
              last_modified_local: local.lastModified,
              last_modified_remote: remote.modifiedTime || "",
              is_directory: 0
            });
            continue;
          }
          
          // Conflicting changes on both sides!
          plan.conflicts.push({
            relativePath: relPath,
            reason: `Modified locally (${new Date(local.lastModified).toISOString()}) and remotely (${remote.modifiedTime})`
          });
        } else if (localModified) {
          // Changed only locally
          plan.filesToUpload.push({ relativePath: relPath, type: "update", size: local.size });
        } else if (remoteModified) {
          // Changed only remotely
          plan.filesToDownload.push({ relativePath: relPath, driveId: remote.id, type: "update", size: remote.size || 0 });
        }
      } else if (hasLocal && hasRemote && !hasState) {
        // Created on both sides independently
        const localMD5 = await calculateMD5(local.absolutePath);
        if (localMD5 === remote.md5Checksum) {
          // Identical files. Update metadata to link them.
          if (!options.dryRun) {
            this.db.saveFileMetadata({
              local_path: relPath,
              drive_id: remote.id,
              md5_checksum: remote.md5Checksum,
              size: local.size,
              last_modified_local: local.lastModified,
              last_modified_remote: remote.modifiedTime || "",
              is_directory: 0
            });
          }
        } else {
          plan.conflicts.push({
            relativePath: relPath,
            reason: "Created on both sides independently with different content"
          });
        }
      } else if (hasLocal && !hasRemote && !hasState) {
        // Created locally
        plan.filesToUpload.push({ relativePath: relPath, type: "create", size: local.size });
      } else if (!hasLocal && hasRemote && !hasState) {
        // Created remotely
        plan.filesToDownload.push({ relativePath: relPath, driveId: remote.id, type: "create", size: remote.size || 0 });
      } else if (hasLocal && !hasRemote && hasState) {
        // Deleted remotely. Check if local modified since state
        const localModified = local.lastModified !== state.last_modified_local || local.size !== state.size;
        if (localModified) {
          plan.conflicts.push({
            relativePath: relPath,
            reason: "Modified locally but deleted remotely"
          });
        } else {
          // Propagate remote deletion to local
          plan.filesToDeleteLocal.push(relPath);
        }
      } else if (!hasLocal && hasRemote && hasState) {
        // Deleted locally. Check if remote modified since state
        const remoteModified = remote.md5Checksum !== state.md5_checksum;
        if (remoteModified) {
          plan.conflicts.push({
            relativePath: relPath,
            reason: "Deleted locally but modified remotely"
          });
        } else {
          // Propagate local deletion to remote (Trash)
          plan.filesToDeleteRemote.push({ relativePath: relPath, driveId: remote.id });
        }
      } else if (!hasLocal && !hasRemote && hasState) {
        // Deleted on both sides. Clean database.
        if (!options.dryRun) {
          this.db.deleteFileMetadata(relPath);
        }
      }
    }

    return plan;
  }

  /**
   * Executes the sync plan.
   */
  async executePlan(plan: SyncPlan, options: SyncOptions): Promise<void> {
    const isDryRun = !!options.dryRun;
    
    if (isDryRun) {
      console.log(picocolors.yellow("\n--- DRY RUN: No changes will be written to disk or Google Drive ---\n"));
    }

    // Print summary
    const totalOps = 
      plan.directoriesToCreateLocal.length + plan.directoriesToCreateRemote.length +
      plan.directoriesToDeleteLocal.length + plan.directoriesToDeleteRemote.length +
      plan.filesToDownload.length + plan.filesToUpload.length +
      plan.filesToDeleteLocal.length + plan.filesToDeleteRemote.length;

    if (totalOps === 0 && plan.conflicts.length === 0) {
      console.log(picocolors.green("✔ Vault is already up-to-date. Nothing to sync."));
      return;
    }

    console.log(picocolors.bold("Planned Operations:"));
    if (plan.directoriesToCreateLocal.length) console.log(`  Local Directories to Create: ${picocolors.cyan(plan.directoriesToCreateLocal.length)}`);
    if (plan.directoriesToCreateRemote.length) console.log(`  Remote Directories to Create: ${picocolors.cyan(plan.directoriesToCreateRemote.length)}`);
    if (plan.filesToDownload.length) console.log(`  Files to Download: ${picocolors.green(plan.filesToDownload.length)}`);
    if (plan.filesToUpload.length) console.log(`  Files to Upload: ${picocolors.green(plan.filesToUpload.length)}`);
    if (plan.filesToDeleteLocal.length) console.log(`  Local Files/Dirs to Delete: ${picocolors.red(plan.filesToDeleteLocal.length + plan.directoriesToDeleteLocal.length)}`);
    if (plan.filesToDeleteRemote.length) console.log(`  Remote Files/Dirs to Trash: ${picocolors.red(plan.filesToDeleteRemote.length + plan.directoriesToDeleteRemote.length)}`);
    
    if (plan.conflicts.length) {
      console.log(picocolors.bold(picocolors.yellow(`\nConflicts Detected: ${plan.conflicts.length}`)));
      for (const conflict of plan.conflicts) {
        console.log(`  ⚠️  ${picocolors.yellow(conflict.relativePath)}: ${conflict.reason}`);
      }
      console.log(`Conflict Strategy in use: ${picocolors.bold(options.conflictStrategy)}`);
    }

    if (isDryRun) return;

    // Cache of folder IDs to speed up nested creations
    const folderIds = new Map<string, string>();
    folderIds.set("", this.driveFolderId); // Root mapped to driveFolderId

    // Pre-populate existing folders in cache
    const dbRecords = this.db.getAllFileMetadata();
    for (const record of dbRecords) {
      if (record.is_directory === 1) {
        folderIds.set(record.local_path, record.drive_id);
      }
    }

    // Initialize progress display
    const multibar = new cliProgress.MultiBar({
      clearOnComplete: false,
      hideCursor: true,
      format: ` {bar} | {percentage}% | {value}/{total} bytes | {filename}`,
    }, cliProgress.Presets.shades_grey);

    try {
      // 1. Create remote directories (shallowest first)
      const sortedRemoteDirs = [...plan.directoriesToCreateRemote].sort((a, b) => a.split("/").length - b.split("/").length);
      for (const dirPath of sortedRemoteDirs) {
        const parentPath = path.dirname(dirPath) === "." ? "" : normalizePath(path.dirname(dirPath));
        const dirName = path.basename(dirPath);
        
        let parentId = folderIds.get(parentPath);
        if (!parentId) {
          // Fallback check in DB directly
          const parentMeta = this.db.getFileMetadata(parentPath);
          parentId = parentMeta ? parentMeta.drive_id : undefined;
        }

        if (!parentId) {
          throw new Error(`Parent folder ID not found for directory: ${dirPath}`);
        }

        console.log(`Creating remote folder: ${picocolors.cyan(dirPath)}`);
        const folderId = await this.driveClient.createFolder(dirName, parentId);
        folderIds.set(dirPath, folderId);
        
        // Save to metadata DB
        this.db.saveFileMetadata({
          local_path: dirPath,
          drive_id: folderId,
          md5_checksum: "",
          size: 0,
          last_modified_local: 0,
          last_modified_remote: "",
          is_directory: 1
        });
      }

      // 2. Create local directories (shallowest first)
      const sortedLocalDirs = [...plan.directoriesToCreateLocal].sort((a, b) => a.split("/").length - b.split("/").length);
      for (const dirPath of sortedLocalDirs) {
        console.log(`Creating local folder: ${picocolors.cyan(dirPath)}`);
        const absolutePath = getAbsolutePath(dirPath, this.vaultPath);
        await fs.mkdir(absolutePath, { recursive: true });
        
        // Get remote folder ID from drive files mapping
        const remoteMeta = (await this.driveClient.listAllFiles(this.driveFolderId)).get(dirPath);
        if (remoteMeta) {
          this.db.saveFileMetadata({
            local_path: dirPath,
            drive_id: remoteMeta.id,
            md5_checksum: "",
            size: 0,
            last_modified_local: 0,
            last_modified_remote: "",
            is_directory: 1
          });
        }
      }

      // 3. Local Deletions
      for (const fileToDelete of plan.filesToDeleteLocal) {
        console.log(`Deleting local file: ${picocolors.red(fileToDelete)}`);
        const absolutePath = getAbsolutePath(fileToDelete, this.vaultPath);
        try {
          await fs.unlink(absolutePath);
        } catch (e) {
          // ignore if already deleted
        }
        this.db.deleteFileMetadata(fileToDelete);
      }

      for (const dirToDelete of plan.directoriesToDeleteLocal) {
        console.log(`Deleting local directory: ${picocolors.red(dirToDelete)}`);
        const absolutePath = getAbsolutePath(dirToDelete, this.vaultPath);
        try {
          await fs.rm(absolutePath, { recursive: true, force: true });
        } catch (e) {
          // ignore
        }
        this.db.deleteFileMetadata(dirToDelete);
      }

      // 4. Remote Deletions (Move to Trash)
      for (const fileToDelete of plan.filesToDeleteRemote) {
        console.log(`Trashing remote file: ${picocolors.red(fileToDelete.relativePath)}`);
        await this.driveClient.moveToTrash(fileToDelete.driveId);
        this.db.deleteFileMetadata(fileToDelete.relativePath);
      }

      for (const dirToDelete of plan.directoriesToDeleteRemote) {
        console.log(`Trashing remote directory: ${picocolors.red(dirToDelete.relativePath)}`);
        await this.driveClient.moveToTrash(dirToDelete.driveId);
        this.db.deleteFileMetadata(dirToDelete.relativePath);
      }

      // 5. File Downloads
      for (const download of plan.filesToDownload) {
        const absolutePath = getAbsolutePath(download.relativePath, this.vaultPath);
        
        // Show progress bar only for files larger than 1MB
        let bar: any;
        if (download.size > 1024 * 1024) {
          bar = multibar.create(download.size, 0, { filename: path.basename(download.relativePath) });
        } else {
          console.log(`Downloading: ${picocolors.green(download.relativePath)} (${formatSize(download.size)})`);
        }

        await this.driveClient.downloadFile(
          download.driveId,
          absolutePath,
          (prog) => {
            if (bar) bar.update(prog.loaded);
          }
        );

        if (bar) {
          bar.stop();
          multibar.remove(bar);
        }

        // Get local file stat to save correct lastModified mtime
        const stat = await fs.stat(absolutePath);
        const remoteMeta = (await this.driveClient.listAllFiles(this.driveFolderId)).get(download.relativePath);
        
        if (remoteMeta) {
          this.db.saveFileMetadata({
            local_path: download.relativePath,
            drive_id: download.driveId,
            md5_checksum: remoteMeta.md5Checksum || "",
            size: stat.size,
            last_modified_local: stat.mtimeMs,
            last_modified_remote: remoteMeta.modifiedTime || "",
            is_directory: 0
          });
        }
      }

      // 6. File Uploads
      for (const upload of plan.filesToUpload) {
        const absolutePath = getAbsolutePath(upload.relativePath, this.vaultPath);
        const parentPath = path.dirname(upload.relativePath) === "." ? "" : normalizePath(path.dirname(upload.relativePath));
        const fileName = path.basename(upload.relativePath);

        let parentId = folderIds.get(parentPath);
        if (!parentId) {
          const parentMeta = this.db.getFileMetadata(parentPath);
          parentId = parentMeta ? parentMeta.drive_id : undefined;
        }

        if (!parentId) {
          throw new Error(`Parent folder ID not found for uploading: ${upload.relativePath}`);
        }

        let bar: any;
        if (upload.size > 1024 * 1024) {
          bar = multibar.create(upload.size, 0, { filename: fileName });
        } else {
          console.log(`Uploading: ${picocolors.green(upload.relativePath)} (${formatSize(upload.size)})`);
        }

        let uploadedFile: { id: string; md5Checksum?: string; modifiedTime?: string };

        if (upload.type === "create") {
          uploadedFile = await this.driveClient.uploadFile(
            absolutePath,
            fileName,
            parentId,
            (prog) => {
              if (bar) bar.update(prog.loaded);
            }
          );
        } else {
          // update
          const dbMeta = this.db.getFileMetadata(upload.relativePath);
          if (!dbMeta) {
            throw new Error(`Metadata missing in DB for update: ${upload.relativePath}`);
          }
          const driveId = dbMeta.drive_id;
          
          uploadedFile = {
            id: driveId,
            ...(await this.driveClient.updateFile(
              driveId,
              absolutePath,
              (prog) => {
                if (bar) bar.update(prog.loaded);
              }
            ))
          };
        }

        if (bar) {
          bar.stop();
          multibar.remove(bar);
        }

        const stat = await fs.stat(absolutePath);
        
        this.db.saveFileMetadata({
          local_path: upload.relativePath,
          drive_id: uploadedFile.id,
          md5_checksum: uploadedFile.md5Checksum || "",
          size: stat.size,
          last_modified_local: stat.mtimeMs,
          last_modified_remote: uploadedFile.modifiedTime || "",
          is_directory: 0
        });
      }

      // Stop multibar display
      multibar.stop();

      // 7. Handle Conflicts
      for (const conflict of plan.conflicts) {
        console.log(`\nHandling Conflict: ${picocolors.yellow(conflict.relativePath)}`);
        
        const absolutePath = getAbsolutePath(conflict.relativePath, this.vaultPath);
        
        // Find existing GDrive file ID from state or remote
        const dbMeta = this.db.getFileMetadata(conflict.relativePath);
        const remoteMeta = (await this.driveClient.listAllFiles(this.driveFolderId)).get(conflict.relativePath);
        const driveId = dbMeta?.drive_id || remoteMeta?.id;

        if (!driveId) {
          console.log(picocolors.red(`  Could not resolve Google Drive ID for conflict: ${conflict.relativePath}. Skipping.`));
          continue;
        }

        if (options.conflictStrategy === "local-wins") {
          console.log(`  Strategy local-wins: Overwriting Google Drive copy with local.`);
          const uploadedFile = await this.driveClient.updateFile(driveId, absolutePath);
          const stat = await fs.stat(absolutePath);
          this.db.saveFileMetadata({
            local_path: conflict.relativePath,
            drive_id: driveId,
            md5_checksum: uploadedFile.md5Checksum || "",
            size: stat.size,
            last_modified_local: stat.mtimeMs,
            last_modified_remote: uploadedFile.modifiedTime || "",
            is_directory: 0
          });
        } else if (options.conflictStrategy === "remote-wins") {
          console.log(`  Strategy remote-wins: Overwriting local copy with Google Drive.`);
          await this.driveClient.downloadFile(driveId, absolutePath);
          const stat = await fs.stat(absolutePath);
          const freshRemote = (await this.driveClient.listAllFiles(this.driveFolderId)).get(conflict.relativePath);
          if (freshRemote) {
            this.db.saveFileMetadata({
              local_path: conflict.relativePath,
              drive_id: driveId,
              md5_checksum: freshRemote.md5Checksum || "",
              size: stat.size,
              last_modified_local: stat.mtimeMs,
              last_modified_remote: freshRemote.modifiedTime || "",
              is_directory: 0
            });
          }
        } else {
          // KEEP-BOTH strategy
          console.log(`  Strategy keep-both: Renaming local file and downloading remote.`);
          
          const fileDir = path.dirname(absolutePath);
          const fileExt = path.extname(conflict.relativePath);
          const baseName = path.basename(conflict.relativePath, fileExt);
          
          // Generate unique suffix: YYYY-MM-DD-HHMMSS
          const now = new Date();
          const timestamp = now.toISOString().replace(/T/, "-").replace(/:/g, "").substring(0, 17);
          const conflictFileName = `${baseName} (Sync Conflict ${timestamp})${fileExt}`;
          const conflictRelativePath = path.dirname(conflict.relativePath) === "." 
            ? conflictFileName 
            : normalizePath(path.join(path.dirname(conflict.relativePath), conflictFileName));
          const conflictAbsolutePath = path.join(fileDir, conflictFileName);

          // 1. Rename original local to conflict name
          await fs.rename(absolutePath, conflictAbsolutePath);
          console.log(`  - Renamed local file to: ${picocolors.cyan(conflictFileName)}`);

          // 2. Upload conflict file to GDrive as a NEW file
          const parentPath = path.dirname(conflict.relativePath) === "." ? "" : normalizePath(path.dirname(conflict.relativePath));
          let parentId = folderIds.get(parentPath);
          if (!parentId) {
            const parentMeta = this.db.getFileMetadata(parentPath);
            parentId = parentMeta ? parentMeta.drive_id : undefined;
          }
          if (!parentId) {
            throw new Error(`Parent folder ID not found for conflict upload: ${conflict.relativePath}`);
          }

          console.log(`  - Uploading conflict file to Google Drive...`);
          const uploadedConflict = await this.driveClient.uploadFile(conflictAbsolutePath, conflictFileName, parentId);
          const conflictStat = await fs.stat(conflictAbsolutePath);
          
          // Save conflict file to DB state
          this.db.saveFileMetadata({
            local_path: conflictRelativePath,
            drive_id: uploadedConflict.id,
            md5_checksum: uploadedConflict.md5Checksum || "",
            size: conflictStat.size,
            last_modified_local: conflictStat.mtimeMs,
            last_modified_remote: uploadedConflict.modifiedTime || "",
            is_directory: 0
          });

          // 3. Download the original file from GDrive back to the original local path
          console.log(`  - Downloading original remote file to local path...`);
          await this.driveClient.downloadFile(driveId, absolutePath);
          const originalStat = await fs.stat(absolutePath);
          const freshRemote = (await this.driveClient.listAllFiles(this.driveFolderId)).get(conflict.relativePath);
          
          if (freshRemote) {
            // Update original file state in DB
            this.db.saveFileMetadata({
              local_path: conflict.relativePath,
              drive_id: driveId,
              md5_checksum: freshRemote.md5Checksum || "",
              size: originalStat.size,
              last_modified_local: originalStat.mtimeMs,
              last_modified_remote: freshRemote.modifiedTime || "",
              is_directory: 0
            });
          }
        }
      }

      console.log(picocolors.green("\n✔ Sincronización completada exitosamente."));
    } catch (err) {
      multibar.stop();
      console.error(picocolors.red("\n❌ Error durante la sincronización:"), err);
      throw err;
    }
  }
}

/**
 * Normalizes backslashes to forward slashes.
 */
function normalizePath(p: string): string {
  return p.replace(/\\/g, "/");
}
