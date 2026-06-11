import { drive_v3 } from "googleapis";
import fs from "fs";
import fsPromises from "fs/promises";
import path from "path";
import { getMimeType } from "./utils";

export interface RemoteFile {
  id: string;
  name: string;
  mimeType: string;
  md5Checksum?: string;
  size?: number;
  modifiedTime?: string;
  relativePath: string;
  isDirectory: boolean;
}

export class DriveClientWrapper {
  private drive: drive_v3.Drive;

  constructor(driveClient: drive_v3.Drive) {
    this.drive = driveClient;
  }

  /**
   * Helper to find a folder by name and parent ID.
   */
  async findFolder(name: string, parentId?: string): Promise<string | null> {
    let query = `name = '${name.replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
    if (parentId) {
      query += ` and '${parentId}' in parents`;
    }

    const res = await this.drive.files.list({
      q: query,
      fields: "files(id)",
      spaces: "drive",
    });

    if (res.data.files && res.data.files.length > 0) {
      return res.data.files[0].id || null;
    }
    return null;
  }

  /**
   * Helper to create a folder.
   */
  async createFolder(name: string, parentId?: string): Promise<string> {
    const fileMetadata: drive_v3.Schema$File = {
      name,
      mimeType: "application/vnd.google-apps.folder",
    };

    if (parentId) {
      fileMetadata.parents = [parentId];
    }

    const res = await this.drive.files.create({
      requestBody: fileMetadata,
      fields: "id",
    });

    if (!res.data.id) {
      throw new Error(`Failed to create remote folder: ${name}`);
    }
    return res.data.id;
  }

  /**
   * Gets or creates a folder by name under a parent ID.
   */
  async getOrCreateFolder(name: string, parentId?: string): Promise<string> {
    const existingId = await this.findFolder(name, parentId);
    if (existingId) {
      return existingId;
    }
    return this.createFolder(name, parentId);
  }

  /**
   * Recursively lists all files and folders in a Google Drive folder.
   * Performs BFS to reconstruct local relative paths correctly.
   */
  async listAllFiles(rootFolderId: string): Promise<Map<string, RemoteFile>> {
    const remoteFiles = new Map<string, RemoteFile>();
    
    // Queue for BFS traversal: stores Google Drive folder ID and its reconstructed relative path
    const queue: { folderId: string; relativePrefix: string }[] = [
      { folderId: rootFolderId, relativePrefix: "" }
    ];

    while (queue.length > 0) {
      const { folderId, relativePrefix } = queue.shift()!;
      
      let pageToken: string | undefined = undefined;
      do {
        const res: any = await this.drive.files.list({
          q: `'${folderId}' in parents and trashed = false`,
          fields: "nextPageToken, files(id, name, mimeType, md5Checksum, size, modifiedTime)",
          spaces: "drive",
          pageToken: pageToken,
          pageSize: 100,
        });

        const files: drive_v3.Schema$File[] = res.data.files || [];
        for (const file of files) {
          if (!file.name || !file.id || !file.mimeType) continue;

          const fileRelativePath = relativePrefix 
            ? `${relativePrefix}/${file.name}` 
            : file.name;

          const isDir = file.mimeType === "application/vnd.google-apps.folder";

          remoteFiles.set(fileRelativePath, {
            id: file.id,
            name: file.name,
            mimeType: file.mimeType,
            md5Checksum: file.md5Checksum || undefined,
            size: file.size ? parseInt(file.size, 10) : undefined,
            modifiedTime: file.modifiedTime || undefined,
            relativePath: fileRelativePath,
            isDirectory: isDir
          });

          if (isDir) {
            queue.push({
              folderId: file.id,
              relativePrefix: fileRelativePath
            });
          }
        }

        pageToken = res.data.nextPageToken || undefined;
      } while (pageToken);
    }

    return remoteFiles;
  }

  /**
   * Uploads a new file to Google Drive.
   */
  async uploadFile(
    localPath: string,
    fileName: string,
    parentFolderId: string,
    onProgress?: (progress: { loaded: number; total: number }) => void
  ): Promise<RemoteFile> {
    const mimeType = getMimeType(localPath);
    const stat = await fsPromises.stat(localPath);
    const fileSize = stat.size;

    const media = {
      mimeType,
      body: fs.createReadStream(localPath),
    };

    const fileMetadata: drive_v3.Schema$File = {
      name: fileName,
      parents: [parentFolderId],
    };

    const response = await this.drive.files.create(
      {
        requestBody: fileMetadata,
        media: media,
        fields: "id, name, mimeType, md5Checksum, size, modifiedTime",
      },
      {
        onUploadProgress: (event) => {
          if (onProgress) {
            onProgress({
              loaded: event.bytesRead || 0,
              total: fileSize,
            });
          }
        },
      }
    );

    const data = response.data;
    if (!data.id || !data.name || !data.mimeType) {
      throw new Error(`Failed to upload file: ${fileName}`);
    }

    return {
      id: data.id,
      name: data.name,
      mimeType: data.mimeType,
      md5Checksum: data.md5Checksum || undefined,
      size: data.size ? parseInt(data.size, 10) : undefined,
      modifiedTime: data.modifiedTime || undefined,
      relativePath: fileName, // The caller will resolve the full relative path
      isDirectory: false
    };
  }

  /**
   * Updates the content of an existing file on Google Drive.
   */
  async updateFile(
    fileId: string,
    localPath: string,
    onProgress?: (progress: { loaded: number; total: number }) => void
  ): Promise<{ md5Checksum?: string; size?: number; modifiedTime?: string }> {
    const mimeType = getMimeType(localPath);
    const stat = await fsPromises.stat(localPath);
    const fileSize = stat.size;

    const media = {
      mimeType,
      body: fs.createReadStream(localPath),
    };

    const response = await this.drive.files.update(
      {
        fileId,
        media: media,
        fields: "id, md5Checksum, size, modifiedTime",
      },
      {
        onUploadProgress: (event) => {
          if (onProgress) {
            onProgress({
              loaded: event.bytesRead || 0,
              total: fileSize,
            });
          }
        },
      }
    );

    const data = response.data;
    return {
      md5Checksum: data.md5Checksum || undefined,
      size: data.size ? parseInt(data.size, 10) : undefined,
      modifiedTime: data.modifiedTime || undefined,
    };
  }

  /**
   * Downloads a file from Google Drive to the local file system.
   */
  async downloadFile(
    fileId: string,
    destinationPath: string,
    onProgress?: (progress: { loaded: number; total: number }) => void
  ): Promise<void> {
    // Ensure destination directory exists
    await fsPromises.mkdir(path.dirname(destinationPath), { recursive: true });

    // First fetch file metadata to know its size for progress reporting
    const metaRes = await this.drive.files.get({
      fileId,
      fields: "size",
    });
    const fileSize = metaRes.data.size ? parseInt(metaRes.data.size, 10) : 0;

    const response = await this.drive.files.get(
      { fileId, alt: "media" },
      { responseType: "stream" }
    );

    const destStream = fs.createWriteStream(destinationPath);
    const stream = response.data as any;

    let loaded = 0;

    return new Promise<void>((resolve, reject) => {
      stream.on("data", (chunk: Buffer) => {
        loaded += chunk.length;
        if (onProgress) {
          onProgress({ loaded, total: fileSize || loaded });
        }
      });

      stream.pipe(destStream);

      destStream.on("finish", () => {
        resolve();
      });

      destStream.on("error", (err) => {
        reject(err);
      });

      stream.on("error", (err: any) => {
        reject(err);
      });
    });
  }

  /**
   * Moves a file or folder to the Trash.
   */
  async moveToTrash(fileId: string): Promise<void> {
    await this.drive.files.update({
      fileId,
      requestBody: {
        trashed: true,
      },
    });
  }
}

/**
 * Extension to MIME mapping helper. Moved helper to utils, but we re-export here or import it.
 */
function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    ".md": "text/markdown",
    ".txt": "text/plain",
    ".json": "application/json",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".pdf": "application/pdf",
    ".css": "text/css",
    ".js": "application/javascript",
    ".canvas": "application/json",
  };
  return map[ext] || "application/octet-stream";
}
