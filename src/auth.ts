import { google } from "googleapis";
import type { OAuth2Client } from "google-auth-library";
import fs from "fs/promises";
import path from "path";
import http from "http";
import { exec } from "child_process";
import { getTokensPath, getConfigDir, ensureConfigDir } from "./config";
import picocolors from "picocolors";

const REDIRECT_PORT = 3000;
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}/oauth2callback`;

// Scopes required for synchronization. We need full drive access to see files 
// that might have been created by other devices/instances of this sync tool.
const SCOPES = ["https://www.googleapis.com/auth/drive"];

export interface CredentialsStructure {
  installed?: {
    client_id: string;
    client_secret: string;
    [key: string]: any;
  };
  web?: {
    client_id: string;
    client_secret: string;
    [key: string]: any;
  };
}

/**
 * Returns the path where credentials.json is cached.
 */
function getCredentialsCachePath(): string {
  return path.join(getConfigDir(), "credentials.json");
}

/**
 * Creates an OAuth2 client using cached credentials.
 */
export async function createOAuth2Client(): Promise<OAuth2Client> {
  const credentialsPath = getCredentialsCachePath();
  
  try {
    const credData = await fs.readFile(credentialsPath, "utf-8");
    const credentials = JSON.parse(credData) as CredentialsStructure;
    
    const clientDetails = credentials.installed || credentials.web;
    if (!clientDetails) {
      throw new Error("Invalid credentials.json format. Expected 'installed' or 'web' root key.");
    }
    
    return new google.auth.OAuth2(
      clientDetails.client_id,
      clientDetails.client_secret,
      REDIRECT_URI
    );
  } catch (error) {
    throw new Error(
      `Credentials not found or invalid. Please run 'auth login --credentials <path>' first. Error: ${(error as Error).message}`
    );
  }
}

/**
 * Checks if the user is currently authenticated (tokens exist).
 */
export async function isAuthenticated(): Promise<boolean> {
  try {
    await fs.access(getCredentialsCachePath());
    await fs.access(getTokensPath());
    return true;
  } catch {
    return false;
  }
}

/**
 * Initiates the Google OAuth2 login flow by creating a local server,
 * launching the browser for user consent, and saving the tokens.
 */
export async function startLoginFlow(credentialsPath: string): Promise<void> {
  await ensureConfigDir();
  
  // 1. Read and validate credentials
  let credContent: string;
  try {
    credContent = await fs.readFile(credentialsPath, "utf-8");
    const parsed = JSON.parse(credContent) as CredentialsStructure;
    if (!parsed.installed && !parsed.web) {
      throw new Error("Invalid format");
    }
  } catch (error) {
    throw new Error(`Failed to read/validate credentials file: ${(error as Error).message}`);
  }
  
  // Copy credentials to local config folder for permanent use
  await fs.writeFile(getCredentialsCachePath(), credContent, "utf-8");
  
  // 2. Create OAuth client
  const oAuth2Client = await createOAuth2Client();
  
  // 3. Generate auth URL
  const authUrl = oAuth2Client.generateAuthUrl({
    access_type: "offline", // Crucial for getting a refresh_token
    scope: SCOPES,
    prompt: "consent"        // Ensures refresh_token is returned every time
  });
  
  console.log(picocolors.cyan("\n========================================================"));
  console.log(picocolors.bold("Google OAuth2 Authentication Flow"));
  console.log(picocolors.cyan("========================================================\n"));
  console.log("Opening your browser to authenticate with Google Drive...");
  console.log(`If it doesn't open automatically, visit this URL:\n\n${picocolors.blue(authUrl)}\n`);
  
  // 4. Start local HTTP server to receive the authorization code redirect
  return new Promise<void>((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = req.url || "";
        if (reqUrl.includes("/oauth2callback")) {
          const urlObj = new URL(reqUrl, `http://localhost:${REDIRECT_PORT}`);
          const code = urlObj.searchParams.get("code");
          
          if (!code) {
            res.writeHead(400, { "Content-Type": "text/html" });
            res.end("<h1>Authentication Failed</h1><p>No authorization code found in redirect.</p>");
            server.close();
            reject(new Error("No authorization code returned."));
            return;
          }
          
          res.writeHead(200, { "Content-Type": "text/html" });
          res.end(`
            <html>
              <body style="font-family: sans-serif; text-align: center; padding-top: 50px; background: #121212; color: #ffffff;">
                <h1 style="color: #4CAF50;">Authentication Successful!</h1>
                <p>You have successfully logged in. You can close this tab and return to the CLI.</p>
              </body>
            </html>
          `);
          
          // Stop server
          server.close();
          
          // Exchange code for tokens
          const { tokens } = await oAuth2Client.getToken(code);
          await fs.writeFile(getTokensPath(), JSON.stringify(tokens, null, 2), "utf-8");
          
          console.log(picocolors.green("✔ Successfully authenticated! Tokens saved."));
          resolve();
        } else {
          res.writeHead(404);
          res.end();
        }
      } catch (err) {
        res.writeHead(500, { "Content-Type": "text/html" });
        res.end("<h1>Server Error</h1>");
        server.close();
        reject(err);
      }
    });
    
    server.listen(REDIRECT_PORT, () => {
      // 5. Open browser
      const startCmd = process.platform === "win32" ? "start" : process.platform === "darwin" ? "open" : "xdg-open";
      // Wrap URL in quotes for safety in shells
      exec(`${startCmd} "${authUrl}"`, (err) => {
        if (err) {
          console.log(picocolors.yellow("Could not open browser automatically. Please copy the URL above."));
        }
      });
    });
  });
}

/**
 * Returns an authenticated Google Drive client instance.
 */
export async function getAuthenticatedDriveClient() {
  const oAuth2Client = await createOAuth2Client();
  
  try {
    const tokenData = await fs.readFile(getTokensPath(), "utf-8");
    const tokens = JSON.parse(tokenData);
    oAuth2Client.setCredentials(tokens);
    
    // Set up auto-refresh listener to save updated tokens if they change
    oAuth2Client.on("tokens", async (newTokens) => {
      try {
        const currentTokensData = await fs.readFile(getTokensPath(), "utf-8");
        const currentTokens = JSON.parse(currentTokensData);
        const mergedTokens = { ...currentTokens, ...newTokens };
        await fs.writeFile(getTokensPath(), JSON.stringify(mergedTokens, null, 2), "utf-8");
      } catch (e) {
        // Ignore token save errors
      }
    });
    
    return google.drive({ version: "v3", auth: oAuth2Client });
  } catch (error) {
    throw new Error(`Failed to load Google Drive auth tokens: ${(error as Error).message}`);
  }
}
