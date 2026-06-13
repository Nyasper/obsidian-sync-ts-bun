# Obsidian Google Drive Sync CLI (Bun + TypeScript)

This document describes the design, architecture, and synchronization strategy for the Obsidian Google Drive sync command-line utility.

---

## 1. Overview
The goal is to create a robust, lightweight command-line tool written in TypeScript using the **Bun** runtime and package manager. The tool synchronizes local Obsidian vaults with Google Drive via the official Google Drive API v3. 

To achieve efficient synchronization without redundant uploads/downloads, the tool uses a state-tracking database powered by Bun's built-in **SQLite** support (`bun:sqlite`).

---

## 2. Synchronization Strategy

We use a **bidirectional state-based synchronization algorithm**. This algorithm tracks the state of local and remote files at the time of the last successful synchronization to identify updates, creations, and deletions on both sides.

### State Database (`bun:sqlite`)
The synchronization state is stored locally inside each Obsidian vault at `.obsidian-sync/sync-state.db`. Storing the database inside the vault ensures that moving the vault folder does not break the sync state.

#### Database Schema
```sql
CREATE TABLE IF NOT EXISTS sync_metadata (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  local_path TEXT UNIQUE,          -- Relative path from the vault root (e.g. "Notes/My Note.md")
  drive_id TEXT,                   -- ID of the corresponding file on Google Drive
  md5_checksum TEXT,               -- MD5 checksum of the remote file
  size INTEGER,                    -- Size of the local file in bytes
  last_modified_local INTEGER,     -- Last modified timestamp (MS) of the local file
  last_modified_remote TEXT,       -- Last modified RFC3339 timestamp of the remote file
  is_directory INTEGER DEFAULT 0   -- 1 if it is a directory, 0 if it is a file
);

CREATE TABLE IF NOT EXISTS config (
  key TEXT PRIMARY KEY,
  value TEXT
);
```

### Deletions Logic
- If a file is deleted locally: during sync, it is moved to the **Google Drive Trash** (not permanently deleted) to prevent accidental data loss.
- If a file is deleted remotely: it is deleted locally (or moved to a local trash bin if desired, but default is standard local deletion).

### Ignore Patterns
Certain files and folders are excluded from sync by default:
- `.obsidian/workspace` and `.obsidian/workspace.json` (to prevent workspace layout conflicts between devices with different screens).
- `.git/`, `node_modules/`, and system files like `.DS_Store` or `thumbs.db`.
- The synchronization folder itself: `.obsidian-sync/`.

### Conflict Resolution
If a file has changed both locally and remotely since the last synchronization:
- **Default Strategy ("keep both")**: The local file is renamed to `[Filename] (Sync Conflict YYYY-MM-DD-HHMMSS).[ext]`, and both the renamed local file and the remote file are synced, ensuring no data is overwritten.
- User-selectable strategies can include `local-wins` or `remote-wins`.

---

## 3. Google Drive Authentication Flow

The CLI uses the Google OAuth2 Desktop Application Flow:
1. The user downloads a `credentials.json` file from Google Cloud Console.
2. The user configures `credentialsPath` in `config.json` (or defaults to `./credentials.json`).
3. The user runs `bun run src/index.ts login`.
4. The CLI starts a temporary local HTTP server (defaulting to port `3000`) and opens the OAuth consent screen in the user's browser.
5. After consent, Google redirects to `http://localhost:3000/oauth2callback` with an authorization code.
6. The CLI exchanges the authorization code for access and refresh tokens, shuts down the local server, and saves the tokens to the path configured in `config.json` (defaults to `./tokens.json`).
7. Subsequent sync runs use the saved refresh token to obtain a fresh access token automatically.

---

## 4. CLI Interface & Commands

Implemented using `commander`, `picocolors`, `ora` (spinners), and `cli-progress` (upload/download progress bars). Configuration is driven by `./config.json` in the project root.

- `login [credentials-path]`: Authenticates the CLI tool with Google Drive. Reads credentials from `config.json` by default.
- `status [vault-name]`: Displays pending changes (creations, updates, deletions) without performing them (dry-run) for all vaults or a specific vault.
- `sync [vault-name]`: Synchronizes files between local vaults and Google Drive for all vaults or a specific vault.
- Running the root CLI command with no subcommands (e.g. `bun run cli`) automatically triggers a bidirectional synchronization of all vaults. Global options include:
  - `-d, --direction <type>`: `bidirectional`, `upload-only`, or `download-only`.
  - `-s, --strategy <type>`: `keep-both`, `local-wins`, or `remote-wins`.
  - `--dry-run`: Runs a simulation (same as the `status` command).


---

## 5. Directory Structure & Modules

- `src/index.ts`: Entry point of the CLI application. Configures commands and parses arguments.
- `src/auth.ts`: Handles Google OAuth2 authentication flow and token storage.
- `src/db.ts`: Interfaces with the SQLite database using `bun:sqlite` to track files and folders metadata.
- `src/drive.ts`: Wrapper around the Google Drive API v3 (files list, upload, download, delete, create folder, move to trash).
- `src/sync.ts`: Core sync engine containing the bidirectional three-way diff algorithm.
- `src/config.ts`: Manages CLI configuration (e.g., config directory, active vault configuration).
- `src/utils.ts`: Helper utilities like path operations, MD5 file hashing, and console styling.
