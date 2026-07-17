import { spawn } from 'node:child_process';

export type CommandResult = { stdout: string; stderr: string; exitCode: number };

export class BoundedCommandError extends Error {
  constructor(
    readonly code: 'spawn-failed' | 'timed-out' | 'output-limit' | 'non-zero-exit',
    message: string,
    readonly stderr = '',
  ) {
    super(message);
    this.name = 'BoundedCommandError';
  }
}

export type CommandRequest = {
  executable: string;
  args: string[];
  cwd?: string;
  env: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxOutputBytes?: number;
  acceptNonZero?: boolean;
};

export interface CommandRunner {
  run(request: CommandRequest): Promise<CommandResult>;
}

export class SpawnCommandRunner implements CommandRunner {
  run(request: CommandRequest): Promise<CommandResult> {
    const timeoutMs = request.timeoutMs ?? 10_000;
    const maxOutputBytes = request.maxOutputBytes ?? 1_048_576;
    return new Promise((resolve, reject) => {
      const child = spawn(request.executable, request.args, {
        cwd: request.cwd,
        env: request.env,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let outputBytes = 0;
      let settled = false;

      const finish = (callback: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        callback();
      };
      const failOutput = (): void => {
        child.kill('SIGKILL');
        finish(() => reject(new BoundedCommandError('output-limit', 'Command output exceeded the allowed size.')));
      };
      const collect = (target: Buffer[], chunk: Buffer): void => {
        outputBytes += chunk.length;
        if (outputBytes > maxOutputBytes) failOutput();
        else target.push(chunk);
      };

      child.stdout.on('data', (chunk: Buffer) => collect(stdout, chunk));
      child.stderr.on('data', (chunk: Buffer) => collect(stderr, chunk));
      child.once('error', () =>
        finish(() => reject(new BoundedCommandError('spawn-failed', 'The configured executable could not be started.'))),
      );
      child.once('exit', (code, signal) => {
        const result: CommandResult = {
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
          exitCode: code ?? (signal ? 128 : 1),
        };
        if (result.exitCode !== 0 && !request.acceptNonZero) {
          finish(() =>
            reject(new BoundedCommandError('non-zero-exit', 'The command reported a failure.', result.stderr)),
          );
        } else finish(() => resolve(result));
      });

      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish(() => reject(new BoundedCommandError('timed-out', 'The command did not finish in time.')));
      }, timeoutMs);
      timer.unref();
    });
  }
}

export function safeChildEnvironment(
  source: NodeJS.ProcessEnv,
  additions: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  const names = [
    'PATH',
    'HOME',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TZ',
    'SHELL',
    'SSH_AUTH_SOCK',
    'XDG_CONFIG_HOME',
    'XDG_CACHE_HOME',
    'XDG_DATA_HOME',
  ];
  const environment: NodeJS.ProcessEnv = {};
  for (const name of names) {
    if (source[name]) environment[name] = source[name];
  }
  for (const [name, value] of Object.entries(additions)) {
    if (value !== undefined) environment[name] = value;
  }
  return environment;
}
