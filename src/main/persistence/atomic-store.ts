import { constants } from 'node:fs';
import { access, chmod, mkdir, open, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import type { z } from 'zod';

export class AtomicJsonStore {
  constructor(private readonly root: string) {}

  async initialize(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await chmod(this.root, 0o700);
  }

  async exists(name: string): Promise<boolean> {
    try {
      await access(this.filePath(name), constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }

  async read<T>(name: string, schema: z.ZodType<T>): Promise<T | undefined> {
    try {
      const raw = await readFile(this.filePath(name), { encoding: 'utf8' });
      return schema.parse(JSON.parse(raw) as unknown);
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : '';
      if (code === 'ENOENT') return undefined;
      throw error;
    }
  }

  async write<T>(name: string, value: T, schema: z.ZodType<T>): Promise<void> {
    const validated = schema.parse(value);
    const target = this.filePath(name);
    const temporary = `${target}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(`${JSON.stringify(validated, null, 2)}\n`, { encoding: 'utf8' });
      await file.sync();
    } finally {
      await file.close();
    }
    await chmod(temporary, 0o600);
    await rename(temporary, target);
    await chmod(target, 0o600);

    const directory = await open(this.root, 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }

  getRoot(): string {
    return this.root;
  }

  private filePath(name: string): string {
    if (!/^[a-z0-9.-]+$/u.test(name)) throw new Error('Unsafe state file name');
    return path.join(this.root, name);
  }
}
