import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const acceptanceCanaries = {
  FMX_PAIRING_TOKEN: 'fmx_pairing_QD_7b9f2',
  CMUX_SOCKET_PASSWORD: 'cmux_password_QD_11d42',
  GH_TOKEN: 'ghp_QD_2aa31_distinct',
  GITHUB_TOKEN: 'github_pat_QD_76ef1',
  ANTHROPIC_API_KEY: 'sk-ant-QD_02af9',
  OPENAI_API_KEY: 'sk-openai-QD_51be3',
  XAI_API_KEY: 'xai-QD_a8801',
  AWS_SECRET_ACCESS_KEY: 'aws_secret_QD_f134a',
  QUARTERDECK_TEST_PASSWORD: 'quarterdeck_password_QD_8ae20',
  authorization: 'Bearer auth_QD_e7590',
  urlUserinfo: 'https://url-user-QD:pass-48bd@example.invalid/private',
  cliStderr: 'fake-cli-stderr-QD-c1809',
  report: 'private-report-QD-991fa',
  captain: 'captain-text-QD-4c8bd',
} as const;

export const lifecycleCommands = ['spawn', 'recover', 'teardown', 'drain-wakes', 'session-start'] as const;

const executableNames = [
  'bash',
  'cmux',
  'curl',
  'env',
  'gh',
  'git',
  'jq',
  'node',
  'no-mistakes',
  'open',
  'opencode',
  'osascript',
  'python3',
  'screencapture',
  'security',
  'sh',
  'tmux',
  'treehouse',
] as const;

const sensitiveKey = /(?:authorization|cookie|credential|password|secret|token|api[_-]?key)/iu;

export type SafeCommandLedgerEntry = {
  kind: string;
  target: string;
  byteCount: number;
  result: 'accepted' | 'rejected' | 'unknown';
};

export class AcceptanceWorld {
  readonly home: string;
  readonly secondHome: string;
  readonly appData: string;
  readonly fakebin: string;
  readonly runtime: string;
  readonly logs: string;
  readonly diagnostics: string;
  readonly screenshots: string;
  readonly temporary: string;
  readonly commandLedger: string;

  private constructor(readonly root: string) {
    this.home = path.join(root, 'firstmate-home');
    this.secondHome = path.join(root, 'second-firstmate-home');
    this.appData = path.join(root, 'app-data');
    this.fakebin = path.join(root, 'fakebin');
    this.runtime = path.join(root, 'runtime');
    this.logs = path.join(root, 'logs');
    this.diagnostics = path.join(root, 'diagnostics');
    this.screenshots = path.join(root, 'screenshots');
    this.temporary = path.join(root, 'tmp');
    this.commandLedger = path.join(this.runtime, 'safe-command-ledger.jsonl');
  }

  static async create(): Promise<AcceptanceWorld> {
    const root = await mkdtemp(path.join(os.tmpdir(), 'quarterdeck-acceptance-'));
    await chmod(root, 0o700);
    const world = new AcceptanceWorld(root);
    const directories = [
      world.appData,
      world.fakebin,
      world.runtime,
      world.logs,
      world.diagnostics,
      world.screenshots,
      world.temporary,
      path.join(root, 'home'),
    ];
    for (const home of [world.home, world.secondHome]) {
      directories.push(
        home,
        path.join(home, 'data'),
        path.join(home, 'state'),
        path.join(home, 'config'),
        path.join(home, 'projects'),
      );
    }
    for (const directory of directories) await mkdir(directory, { recursive: true, mode: 0o700 });
    for (const executable of executableNames) {
      const file = path.join(world.fakebin, executable);
      await writeFile(file, '#!/bin/sh\nexit 97\n', { encoding: 'utf8', mode: 0o700 });
      await chmod(file, 0o700);
    }
    return world;
  }

  explicitChildEnvironment(home = this.home): NodeJS.ProcessEnv {
    this.assertInside(home);
    return {
      FM_HOME: home,
      FM_STATE_OVERRIDE: path.join(home, 'state'),
      FM_DATA_OVERRIDE: path.join(home, 'data'),
      FM_CONFIG_OVERRIDE: path.join(home, 'config'),
      FM_PROJECTS_OVERRIDE: path.join(home, 'projects'),
      FM_BACKEND_CMUX_BUNDLE_BIN: path.join(this.fakebin, 'cmux'),
      HOME: path.join(this.root, 'home'),
      TMPDIR: this.temporary,
      PATH: this.fakebin,
      TZ: 'UTC',
      LC_ALL: 'C',
    };
  }

  async writePrivate(relativePath: string, value: string): Promise<string> {
    const target = path.join(this.root, relativePath);
    this.assertInside(target);
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(target, value, { encoding: 'utf8', mode: 0o600 });
    await chmod(target, 0o600);
    return target;
  }

  async appendSafeCommand(entry: SafeCommandLedgerEntry): Promise<void> {
    const existing = await readFile(this.commandLedger, 'utf8').catch(() => '');
    await writeFile(this.commandLedger, `${existing}${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
    await chmod(this.commandLedger, 0o600);
  }

  safeCommand(kind: string, target: string, literalText: string, result: SafeCommandLedgerEntry['result']): SafeCommandLedgerEntry {
    return { kind, target, byteCount: Buffer.byteLength(literalText), result };
  }

  sanitize(value: unknown): unknown {
    const knownValues = Object.values(acceptanceCanaries);
    const visit = (candidate: unknown, key?: string): unknown => {
      if (key && sensitiveKey.test(key)) return '<redacted>';
      if (Array.isArray(candidate)) return candidate.map((item) => visit(item));
      if (candidate && typeof candidate === 'object') {
        return Object.fromEntries(
          Object.entries(candidate as Record<string, unknown>).map(([childKey, child]) => [childKey, visit(child, childKey)]),
        );
      }
      if (typeof candidate !== 'string') return candidate;
      let sanitized = candidate;
      for (const canary of knownValues) sanitized = sanitized.replaceAll(canary, '<redacted>');
      return sanitized
        .replace(/Authorization\s*:\s*Bearer\s+[^\s,;]+/giu, 'Authorization: Bearer <redacted>')
        .replace(/Bearer\s+[^\s,;]+/giu, 'Bearer <redacted>')
        .replace(/https?:\/\/[^\s/@:]+:[^\s/@]+@/giu, 'https://<redacted>@')
        .replace(/([?&](?:access_)?token=)[^&#\s]+/giu, '$1<redacted>');
    };
    return visit(value);
  }

  async scanPublicArtifacts(): Promise<string[]> {
    const files = (
      await Promise.all(
        [this.logs, this.diagnostics, this.runtime, this.screenshots].map((directory) => this.filesBelow(directory)),
      )
    ).flat();
    const leaks: string[] = [];
    for (const file of files) {
      const contents = await readFile(file).catch(() => Buffer.alloc(0));
      const text = contents.toString('utf8');
      for (const [name, canary] of Object.entries(acceptanceCanaries)) {
        if (text.includes(canary) || path.basename(file).includes(canary)) leaks.push(`${name}:${path.relative(this.root, file)}`);
      }
    }
    return leaks;
  }

  async assertPrivateModes(): Promise<{ root: number; files: number[]; executables: number[] }> {
    const privateFiles = await this.filesBelow(this.root);
    const files: number[] = [];
    const executables: number[] = [];
    for (const file of privateFiles) {
      const mode = (await stat(file)).mode & 0o777;
      if (file.startsWith(`${this.fakebin}${path.sep}`)) executables.push(mode);
      else files.push(mode);
    }
    return { root: (await stat(this.root)).mode & 0o777, files, executables };
  }

  async cleanup(): Promise<void> {
    await rm(this.root, { recursive: true, force: true });
  }

  assertInside(candidate: string): void {
    const relative = path.relative(this.root, path.resolve(candidate));
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Fixture path escaped its acceptance world');
  }

  private async filesBelow(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
      const candidate = path.join(directory, entry.name);
      const metadata = await lstat(candidate);
      if (metadata.isSymbolicLink()) continue;
      if (metadata.isDirectory()) files.push(...(await this.filesBelow(candidate)));
      else if (metadata.isFile()) files.push(candidate);
    }
    return files;
  }
}
