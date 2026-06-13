# Obsidian Vaults Sync to Google Drive (Bun + SQLite)

This is a command-line interface (CLI) application written in TypeScript using the high-performance **Bun** runtime to synchronize local Obsidian vaults with your personal Google Drive account.

To avoid unnecessary file transfers and handle conflicts intelligently, the tool uses a local **SQLite** database (via Bun's native `bun:sqlite` library) that tracks the state of the last synchronization.

---

## Key Features
- **State-based Bidirectional Synchronization**: Synchronizes in both directions, detecting file creations, modifications, and deletions.
- **Accidental Data Loss Prevention**: When files are deleted locally, they are moved to the Google Drive Trash rather than being permanently deleted.
- **Intelligent Conflict Resolution**: By default, it uses the `keep-both` strategy (renames the local file with a conflict suffix and uploads it, while downloading the remote file). It also supports configurable strategies like `local-wins` and `remote-wins`.
- **Extremely Fast**: Leverages the native speed of the Bun runtime and its embedded SQLite client.
- **Smart Ignore Mapping**: Excludes ephemeral layouts (`workspace.json`), hidden system folders (`.git`, `node_modules`, `.DS_Store`), and the sync control database itself (`.obsidian-sync/`) by default.

---

## Google Cloud Configuration Requirements

To sync the tool with your Google Drive account using the official API v3, you need to download a credentials file from the Google Cloud Console:

1. Go to [Google Cloud Console](https://console.cloud.google.com/).
2. Create a new project (e.g., `Obsidian Sync`).
3. Go to **APIs & Services** > **Library**, search for **Google Drive API**, and enable it.
4. Configure the **OAuth Consent Screen**:
   - Select the user type: **External**.
   - Add your email address to the contact and support information fields.
   - In **Test Users**, add your Google email address (the one you will use to log in to Google Drive).
5. Go to **Credentials** > **Create Credentials** > **OAuth client ID**:
   - Select Application type: **Desktop app**.
   - Give it a name (e.g., `Obsidian CLI Sync`).
   - Save the client and download the credentials JSON file. Rename or save it as `credentials.json` in the root of this project.

---

## Installing Dependencies

With Bun installed on your system, run the following command in the project directory to install all necessary dependencies:

```bash
bun install
```

---

## Configuration Guide (`config.json`)

All tool configuration is managed via the `config.json` file located in the root of the project. If it doesn't exist, a default template will be created automatically when running any CLI command.

Example structure of `config.json`:

```json
{
  "credentialsPath": "./credentials.json",
  "tokensPath": "./tokens.json",
  "vaultsParentDir": "C:\\Users\\YourName\\ObsidianVaults",
  "vaults": [
    {
      "localPath": "D:\\MyNotes\\Personal",
      "driveFolder": "Obsidian-Personal"
    }
  ]
}
```

### Properties:
- **`credentialsPath`**: Path to your Google Cloud credentials file (defaults to `./credentials.json`).
- **`tokensPath`**: Path where Google Drive authentication tokens will be saved (defaults to `./tokens.json`).
- **`vaultsParentDir`** (Optional): If you have a folder containing all your Obsidian vaults (e.g., `C:\Obsidian`), you can configure its path here. The tool will automatically scan all immediate subfolders and synchronize them independently (auto-setup) with folders of the same name in Google Drive.
- **`vaults`** (Optional): An explicit list of individual Obsidian vaults to sync. This is useful if they are in different directories or if you want to customize the name of their remote folder in Google Drive (`driveFolder`).

---

## CLI Usage Guide

You can run the CLI using the abbreviated `"cli"` script configured in the project:

### 1. Authenticate the application
Before performing any synchronization, you must log in with your Google account. The CLI will use the `credentialsPath` configured in your `config.json`:

```bash
bun run cli login
```
*You can also specify a custom credentials path if needed: `bun run cli login "path/to/credentials.json"`.*

### 2. Verify Status (Dry Run / Simulation)
To see what changes have occurred locally or remotely in your vaults and what actions the synchronizer would perform (without writing any changes):

```bash
bun run cli status
```
*By default, this evaluates all configured vaults. You can evaluate a specific vault by passing its name as an argument: `bun run cli status MyVault`.*

### 3. Synchronize
To perform the actual synchronization on all your vaults:

```bash
bun run cli sync
```
*To sync only a specific vault, run: `bun run cli sync VaultName`.*

**Or even simpler!** Synchronization is the default action of the tool. If you run the CLI directly without any commands, it will start synchronizing all configured/discovered vaults:

```bash
bun run cli
```
*It also supports passing the name of a vault directly: `bun run cli VaultName`. You can combine it with direction and strategy options, for example: `bun run cli -d upload-only` or `bun run cli VaultName -d upload-only`.*

#### Available Options for `sync` and `status`:
- **`-d, --direction <type>`**: Sync direction.
  - `bidirectional` (Default): Syncs local and cloud mutually.
  - `upload-only`: Forces local creations, modifications, and deletions to Google Drive (remote changes are ignored).
  - `download-only`: Pulls all changes from Google Drive to local (local changes are ignored).
- **`-s, --strategy <type>`**: Conflict resolution strategy when a file is modified on both sides.
  - `keep-both` (Default): Renames the local file to `Name (Sync Conflict YYYY-MM-DD-HHMMSS).md` and uploads it, while downloading the original remote copy. No data is lost.
  - `local-wins`: Overwrites the Google Drive copy with the local version.
  - `remote-wins`: Overwrites the local file with the Google Drive version.
- **`--dry-run`**: Runs the `sync` command in simulation mode (same as the `status` command).

---

## Running Tests

The project includes unit and integration tests to validate SQLite consistency and ignore rules. Run them using Bun's native test runner:

```bash
bun test
```

---

## Troubleshooting Common Issues

### Error 403: access_denied / "This app isn't verified..."

This error occurs when your Google Cloud Console project is in **Testing** mode (in development/testing), which restricts access only to registered test users.

To resolve this, follow one of these steps in your Google Cloud Console:

#### Option A: Register your account as a Test User (Recommended)
1. In the Google Cloud Console, go to **APIs & Services** > **OAuth consent screen**.
2. Scroll down to the **Test users** section and click **+ ADD USERS**.
3. Enter the Gmail/Google address you will use to log in and sync, then click **Save**.

#### Option B: Change publishing status to "Production"
1. In the **OAuth consent screen** section, under **Publishing status**, click **PUBLISH APP**.
2. When you log in, a warning page will appear stating that the app is not verified. Click on **Advanced** and select **Go to obsidian-sync-ts-bun (unsafe)** to proceed.
