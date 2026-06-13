import { google } from "googleapis";
import type { OAuth2Client } from "google-auth-library";
import fs from "fs/promises";
import path from "path";
import http from "http";
import { exec } from "child_process";
import { getTokensPath, getCredentialsPath } from "./config";
import picocolors from "picocolors";

const REDIRECT_PORT = 3000;
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}/oauth2callback`;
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
 * Creates an OAuth2 client using the configured credentials path.
 */
export async function createOAuth2Client(customCredPath?: string): Promise<OAuth2Client> {
  const credentialsPath = customCredPath ? path.resolve(customCredPath) : await getCredentialsPath();
  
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
      `No se pudieron leer las credenciales. Asegúrate de que el archivo credentials.json existe en '${credentialsPath}'. Error: ${(error as Error).message}`
    );
  }
}

/**
 * Checks if the user is authenticated (both credentials and tokens files exist).
 */
export async function isAuthenticated(): Promise<boolean> {
  try {
    const credPath = await getCredentialsPath();
    const tokPath = await getTokensPath();
    await fs.access(credPath);
    await fs.access(tokPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Initiates the Google OAuth2 login flow.
 */
export async function startLoginFlow(customCredPath?: string): Promise<void> {
  const credentialsPath = customCredPath ? path.resolve(customCredPath) : await getCredentialsPath();
  
  // Validate credentials file
  try {
    const credContent = await fs.readFile(credentialsPath, "utf-8");
    const parsed = JSON.parse(credContent) as CredentialsStructure;
    if (!parsed.installed && !parsed.web) {
      throw new Error("Invalid format. Expected 'installed' or 'web' root keys.");
    }
  } catch (error) {
    throw new Error(`Failed to read/validate credentials file at '${credentialsPath}': ${(error as Error).message}`);
  }
  
  const oAuth2Client = await createOAuth2Client(credentialsPath);
  
  const authUrl = oAuth2Client.generateAuthUrl({
    access_type: "offline",
    scope: SCOPES,
    prompt: "consent"
  });
  
  console.log(picocolors.cyan("\n========================================================"));
  console.log(picocolors.bold("Google OAuth2 Authentication Flow"));
  console.log(picocolors.cyan("========================================================\n"));
  console.log("Opening your browser to authenticate with Google Drive...");
  console.log(`If it doesn't open automatically, visit this URL:\n\n${picocolors.blue(authUrl)}\n`);
  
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
          
          server.close();
          
          // Exchange code for tokens
          const { tokens } = await oAuth2Client.getToken(code);
          const tokensPath = await getTokensPath();
          
          // Ensure directory for tokens exists
          await fs.mkdir(path.dirname(tokensPath), { recursive: true });
          await fs.writeFile(tokensPath, JSON.stringify(tokens, null, 2), "utf-8");
          
          console.log(picocolors.green(`✔ Successfully authenticated! Tokens saved to '${tokensPath}'.`));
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
      const startCmd = process.platform === "win32" ? "start" : process.platform === "darwin" ? "open" : "xdg-open";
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
  const tokensPath = await getTokensPath();
  
  try {
    const tokenData = await fs.readFile(tokensPath, "utf-8");
    const tokens = JSON.parse(tokenData);
    oAuth2Client.setCredentials(tokens);
    
    oAuth2Client.on("tokens", async (newTokens) => {
      try {
        const currentTokensData = await fs.readFile(tokensPath, "utf-8");
        const currentTokens = JSON.parse(currentTokensData);
        const mergedTokens = { ...currentTokens, ...newTokens };
        await fs.writeFile(tokensPath, JSON.stringify(mergedTokens, null, 2), "utf-8");
      } catch (e) {
        // Ignore token save errors
      }
    });
    
    return google.drive({ version: "v3", auth: oAuth2Client });
  } catch (error) {
    throw new Error(
      `Failed to load Google Drive auth tokens from '${tokensPath}': ${(error as Error).message}`
    );
  }
}
