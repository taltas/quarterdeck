import { createHash } from 'node:crypto';
import { createConnection, createServer, type Server } from 'node:net';
import { chmod, lstat, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { SpawnCommandRunner, safeChildEnvironment, type CommandRunner } from './command';

export type ProcessObservation =
  | { state: 'absent' }
  | { state: 'ambiguous' }
  | { state: 'live'; pid: number; startToken: string; executable: string };

export interface ProcessInspector {
  inspect(pid: number): Promise<ProcessObservation>;
}

export class SystemProcessInspector implements ProcessInspector {
  constructor(private readonly runner: CommandRunner = new SpawnCommandRunner()) {}

  async inspect(pid: number): Promise<ProcessObservation> {
    if (!Number.isSafeInteger(pid) || pid <= 0) return { state: 'ambiguous' };
    try {
      process.kill(pid, 0);
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
      return code === 'ESRCH' ? { state: 'absent' } : { state: 'ambiguous' };
    }
    try {
      const result = await this.runner.run({
        executable: '/bin/ps',
        args: ['-p', String(pid), '-o', 'lstart=', '-o', 'comm='],
        env: safeChildEnvironment(process.env, { LC_ALL: 'C' }),
        timeoutMs: 2_000,
        maxOutputBytes: 8_192,
      });
      const line = result.stdout.trim();
      const match = /^(\S+\s+\S+\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+(.+)$/u.exec(line);
      if (!match?.[1] || !match[2]) return { state: 'ambiguous' };
      return { state: 'live', pid, startToken: match[1], executable: match[2].trim() };
    } catch {
      return { state: 'ambiguous' };
    }
  }
}

export function processMatches(
  observed: ProcessObservation,
  expected: { pid: number; startToken: string; executable: string },
): observed is Extract<ProcessObservation, { state: 'live' }> {
  return (
    observed.state === 'live' &&
    observed.pid === expected.pid &&
    observed.startToken === expected.startToken &&
    path.basename(observed.executable) === path.basename(expected.executable)
  );
}

export type FirstmatePrimaryObservation =
  | { state: 'absent' }
  | { state: 'ambiguous' }
  | { state: 'live'; pid: number };

export async function observeFirstmatePrimary(
  home: string,
  inspector: ProcessInspector,
): Promise<FirstmatePrimaryObservation> {
  let raw: string;
  try {
    raw = await readFile(path.join(home, 'state', '.lock'), { encoding: 'utf8' });
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    return code === 'ENOENT' ? { state: 'absent' } : { state: 'ambiguous' };
  }
  if (Buffer.byteLength(raw) > 1_024) return { state: 'ambiguous' };
  const match = /(?:^|\n)\s*(\d+)\s*(?:\n|$)/u.exec(raw);
  if (!match?.[1]) return { state: 'ambiguous' };
  const pid = Number(match[1]);
  const processState = await inspector.inspect(pid);
  if (processState.state === 'absent') return { state: 'absent' };
  if (processState.state === 'ambiguous') return { state: 'ambiguous' };
  return /(?:opencode|claude|codex|pi|grok)/iu.test(path.basename(processState.executable))
    ? { state: 'live', pid }
    : { state: 'ambiguous' };
}

async function socketState(socketPath: string): Promise<'connected' | 'stale' | 'ambiguous'> {
  return new Promise((resolve) => {
    const connection = createConnection(socketPath);
    let settled = false;
    const finish = (value: 'connected' | 'stale' | 'ambiguous'): void => {
      if (settled) return;
      settled = true;
      connection.destroy();
      resolve(value);
    };
    connection.once('connect', () => finish('connected'));
    connection.once('error', (error) => {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
      finish(['ECONNREFUSED', 'ENOENT'].includes(code) ? 'stale' : 'ambiguous');
    });
    connection.setTimeout(500, () => finish('ambiguous'));
  });
}

export class HomeOwnershipLock {
  private server: Server | undefined;
  private ownsSocket = false;
  readonly socketPath: string;

  constructor(_root: string, canonicalHome: string) {
    const key = createHash('sha256').update(canonicalHome).digest('hex').slice(0, 24);
    const uid = typeof process.getuid === 'function' ? process.getuid() : 'user';
    // Darwin limits Unix-domain socket paths to roughly 104 bytes. A fixed,
    // owner-mode runtime name also keeps the lock stable across app-data moves.
    this.socketPath = path.join('/tmp', `qd-${uid}-${key}.sock`);
  }

  async acquire(): Promise<boolean> {
    if (this.server) return true;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const server = createServer((connection) => connection.end());
      const outcome = await new Promise<'listening' | 'in-use' | 'failed'>((resolve) => {
        server.once('error', (error) => {
          const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
          resolve(code === 'EADDRINUSE' ? 'in-use' : 'failed');
        });
        server.listen(this.socketPath, () => resolve('listening'));
      });
      if (outcome === 'listening') {
        this.server = server;
        this.ownsSocket = true;
        await chmod(this.socketPath, 0o600);
        return true;
      }
      server.close();
      if (outcome === 'failed') return false;
      const state = await socketState(this.socketPath);
      if (state !== 'stale') return false;
      try {
        const details = await lstat(this.socketPath);
        if (!details.isSocket()) return false;
        await rm(this.socketPath);
      } catch {
        return false;
      }
    }
    return false;
  }

  release(): void {
    const server = this.server;
    this.server = undefined;
    if (server) server.close();
    if (this.ownsSocket) {
      this.ownsSocket = false;
      void rm(this.socketPath, { force: true });
    }
  }
}
