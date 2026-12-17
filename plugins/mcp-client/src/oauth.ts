import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { renameWithRetry } from '@unagent/contracts';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';

/** Where browser logins come back; fixed, because dynamic client registration records it. */
export const CALLBACK_PORT = 47615;
export const REDIRECT_URL = `http://127.0.0.1:${CALLBACK_PORT}/callback`;

interface Stored {
  /** The server URL the credentials belong to; a different URL starts over. */
  url: string;
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
}

/**
 * OAuth state of one MCP server, in a 0600 file under ~/.unAgent/credentials,
 * which the shell sandbox cannot read. The model never sees any of it.
 */
export class StoredOAuth implements OAuthClientProvider {
  private readonly file: string;
  /** The server these credentials belong to; a hub recreates the provider when the URL changes. */
  readonly url: string;
  private verifier = '';
  private stateValue = randomBytes(16).toString('hex');
  /** Set while a login runs; without it a needed redirect just fails the connection (needs login). */
  onRedirect: ((url: URL) => void) | undefined;

  constructor(file: string, url: string) {
    this.file = file;
    this.url = url;
  }

  get redirectUrl(): string {
    return REDIRECT_URL;
  }

  get clientMetadata(): OAuthClientMetadata {
    return { client_name: 'unAgent', redirect_uris: [REDIRECT_URL], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] };
  }

  state(): string {
    return this.stateValue;
  }

  /** A new random state for each login, checked when the browser comes back. */
  newState(): string {
    this.stateValue = randomBytes(16).toString('hex');
    return this.stateValue;
  }

  private async read(): Promise<Stored> {
    try {
      const stored = JSON.parse(await readFile(this.file, 'utf8')) as Stored;
      return stored.url === this.url ? stored : { url: this.url };
    } catch {
      return { url: this.url };
    }
  }

  private async write(change: Partial<Stored>): Promise<void> {
    const next = { ...(await this.read()), ...change, url: this.url };
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(temp, JSON.stringify(next), { mode: 0o600 });
    await renameWithRetry(temp, this.file);
  }

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    return (await this.read()).client;
  }

  async saveClientInformation(client: OAuthClientInformationMixed): Promise<void> {
    await this.write({ client });
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    return (await this.read()).tokens;
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    await this.write({ tokens });
  }

  redirectToAuthorization(url: URL): void {
    this.onRedirect?.(url);
  }

  saveCodeVerifier(verifier: string): void {
    this.verifier = verifier;
  }

  codeVerifier(): string {
    return this.verifier;
  }

  /** The SDK calls this when the server rejects stored credentials. */
  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): Promise<void> {
    if (scope === 'verifier') this.verifier = '';
    else if (scope === 'tokens') await this.write({ tokens: undefined });
    else if (scope === 'client') await this.write({ client: undefined, tokens: undefined });
    else if (scope === 'all') await this.forget();
  }

  async hasTokens(): Promise<boolean> {
    return (await this.read()).tokens !== undefined;
  }

  /** Logout: drops tokens and the registered client. Tokens are not revoked at the server. */
  async forget(): Promise<void> {
    await rm(this.file, { force: true });
  }
}
