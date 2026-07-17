import { randomBytes, randomUUID } from 'node:crypto';
import { safeStorage } from 'electron';
import { z } from 'zod';
import { AtomicJsonStore } from '../persistence/atomic-store';
import type { CredentialStore } from './opencode-primary-session-adapter';

const credentialFileSchema = z
  .object({
    schema: z.literal('qd.encrypted-credentials.v1'),
    values: z.record(z.string(), z.string()),
  })
  .strict();

export class ElectronCredentialStore implements CredentialStore {
  constructor(private readonly store: AtomicJsonStore) {}

  async create(): Promise<{ ref: string; secret: string }> {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('macOS credential encryption is unavailable.');
    const state =
      (await this.store.read('encrypted-credentials.v1.json', credentialFileSchema)) ?? {
        schema: 'qd.encrypted-credentials.v1' as const,
        values: {},
      };
    const ref = `credential-${randomUUID()}`;
    const secret = randomBytes(32).toString('base64url');
    state.values[ref] = safeStorage.encryptString(secret).toString('base64');
    await this.store.write('encrypted-credentials.v1.json', state, credentialFileSchema);
    return { ref, secret };
  }

  async read(ref: string): Promise<string | undefined> {
    if (!safeStorage.isEncryptionAvailable()) return undefined;
    const state = await this.store.read('encrypted-credentials.v1.json', credentialFileSchema);
    const encrypted = state?.values[ref];
    if (!encrypted) return undefined;
    try {
      return safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
    } catch {
      return undefined;
    }
  }

  async remove(ref: string): Promise<void> {
    const state = await this.store.read('encrypted-credentials.v1.json', credentialFileSchema);
    if (!state?.values[ref]) return;
    delete state.values[ref];
    await this.store.write('encrypted-credentials.v1.json', state, credentialFileSchema);
  }
}
