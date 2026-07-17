import { spawn } from 'node:child_process';
import { access, chmod, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const scriptPath = fileURLToPath(import.meta.url);
const defaultRoot = path.resolve(path.dirname(scriptPath), '..');
const defaultTimeoutMs = 45_000;
const defaultSettleDelayMs = 2_000;

function packagedExecutable(root) {
  const platform = process.platform === 'darwin' ? 'darwin' : process.platform;
  const executableName = process.platform === 'darwin' ? 'Quarterdeck.app/Contents/MacOS/Quarterdeck' : 'Quarterdeck';
  return path.join(root, 'out', `Quarterdeck-${platform}-${process.arch}`, executableName);
}

function validateScenarios(scenarios) {
  if (!Array.isArray(scenarios) || scenarios.length === 0) throw new Error('Screenshot matrix must not be empty.');
  const ids = new Set();
  for (const scenario of scenarios) {
    if (!scenario || typeof scenario !== 'object') throw new Error('Screenshot matrix entries must be objects.');
    if (typeof scenario.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/u.test(scenario.id)) {
      throw new Error('Screenshot matrix ids must contain only lowercase letters, numbers, and hyphens.');
    }
    if (ids.has(scenario.id)) throw new Error(`Duplicate screenshot matrix id: ${scenario.id}`);
    ids.add(scenario.id);
    if (typeof scenario.scenario !== 'string' || !scenario.scenario) {
      throw new Error(`Screenshot ${scenario.id} has an invalid scenario.`);
    }
    if (scenario.theme !== 'light' && scenario.theme !== 'dark') {
      throw new Error(`Screenshot ${scenario.id} has an invalid theme.`);
    }
    if (
      !Number.isInteger(scenario.width) ||
      scenario.width < 760 ||
      scenario.width > 4096 ||
      !Number.isInteger(scenario.height) ||
      scenario.height < 600 ||
      scenario.height > 4096
    ) {
      throw new Error(`Screenshot ${scenario.id} has invalid viewport dimensions.`);
    }
  }
}

function hasExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

function processGroupExists(child) {
  if (!child.pid) return false;
  if (process.platform === 'win32') return !hasExited(child);
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (error) {
    if (error?.code === 'ESRCH') return false;
    throw error;
  }
}

async function waitForProcessTreeExit(child, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (hasExited(child) && !processGroupExists(child)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return hasExited(child) && !processGroupExists(child);
}

function signalProcessTree(child, signal) {
  if (!child.pid) return;
  if (process.platform === 'win32') child.kill(signal);
  else process.kill(-child.pid, signal);
}

async function terminateProcessTree(child) {
  if (hasExited(child) && !processGroupExists(child)) return;
  try {
    signalProcessTree(child, 'SIGTERM');
  } catch {
    // Continue to the bounded SIGKILL attempt.
  }
  if (await waitForProcessTreeExit(child, 1_000)) return;
  try {
    signalProcessTree(child, 'SIGKILL');
  } catch {
    // The process group may have exited between checks.
  }
  if (!(await waitForProcessTreeExit(child, 5_000))) {
    throw new Error('Screenshot process tree did not terminate after SIGKILL.');
  }
}

function runCapture(executable, args, scenarioId, timeoutMs, cwd, abortSignal) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let terminating = false;
    const child = spawn(executable, args, {
      cwd,
      stdio: 'inherit',
      env: { ...process.env, TZ: 'UTC', LANG: 'en_US.UTF-8' },
      detached: process.platform !== 'win32',
    });
    const timeoutError = new Error(`Screenshot ${scenarioId} timed out after ${timeoutMs}ms`);
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      abortSignal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };
    const terminate = (reason) => {
      if (settled || terminating) return;
      terminating = true;
      clearTimeout(timeoutTimer);
      void terminateProcessTree(child).then(
        () => finish(reason),
        (terminationError) => finish(new AggregateError([reason, terminationError], `Screenshot ${scenarioId} cleanup failed.`)),
      );
    };
    const onAbort = () => terminate(abortSignal.reason instanceof Error
      ? abortSignal.reason
      : new Error(`Screenshot ${scenarioId} was interrupted.`));
    const timeoutTimer = setTimeout(() => terminate(timeoutError), timeoutMs);

    child.once('error', (error) => finish(error));
    child.once('close', (code, signal) => {
      if (terminating) return;
      terminating = true;
      const resultError = code === 0
        ? undefined
        : new Error(`Screenshot ${scenarioId} failed (${signal ?? code ?? 'unknown'})`);
      void terminateProcessTree(child).then(
        () => finish(resultError),
        (terminationError) => finish(resultError
          ? new AggregateError([resultError, terminationError], `Screenshot ${scenarioId} cleanup failed.`)
          : terminationError),
      );
    });
    abortSignal?.addEventListener('abort', onAbort, { once: true });
    if (abortSignal?.aborted) onAbort();
  });
}

async function validatePng(file, scenario) {
  const image = await readFile(file);
  let decoded;
  try {
    decoded = PNG.sync.read(image, { checkCRC: true });
  } catch {
    throw new Error(`Screenshot ${scenario.id} did not produce a valid PNG.`);
  }
  if (decoded.width !== scenario.width || decoded.height !== scenario.height) {
    throw new Error(
      `Screenshot ${scenario.id} bitmap was ${decoded.width}x${decoded.height}; expected ${scenario.width}x${scenario.height}.`,
    );
  }
}

async function pathExists(candidate) {
  try {
    await access(candidate);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

export async function recoverReleaseSet(output, renameOperation = rename) {
  const backup = `${output}.previous`;
  const [hasOutput, hasBackup] = await Promise.all([pathExists(output), pathExists(backup)]);
  if (!hasBackup) return;
  if (!hasOutput) await renameOperation(backup, output);
  else await rm(backup, { recursive: true, force: true });
}

export async function replaceReleaseSet(stagedOutput, output, renameOperation = rename) {
  const backup = `${output}.previous`;
  await recoverReleaseSet(output, renameOperation);
  let hasBackup = false;
  try {
    try {
      await renameOperation(output, backup);
      hasBackup = true;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    await renameOperation(stagedOutput, output);
  } catch (error) {
    if (hasBackup) {
      try {
        await renameOperation(backup, output);
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'Screenshot publication and rollback both failed.');
      }
    }
    throw error;
  }
  if (hasBackup) await rm(backup, { recursive: true, force: true });
}

export async function captureScreenshots(options = {}) {
  const root = path.resolve(options.root ?? defaultRoot);
  const output = path.resolve(options.output ?? path.join(root, 'docs', 'assets', 'screenshots'));
  const executable = path.resolve(options.executable ?? packagedExecutable(root));
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
  const settleDelayMs = options.settleDelayMs ?? defaultSettleDelayMs;
  const abortSignal = options.signal;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new Error('Screenshot timeout must be a positive integer.');
  if (!Number.isInteger(settleDelayMs) || settleDelayMs < 0) {
    throw new Error('Screenshot settle delay must be a non-negative integer.');
  }
  const scenarios =
    options.scenarios ?? JSON.parse(await readFile(path.join(root, 'scripts', 'screenshot-matrix.json'), 'utf8'));
  validateScenarios(scenarios);

  const outputParent = path.dirname(output);
  await mkdir(outputParent, { recursive: true });
  await recoverReleaseSet(output);
  if (abortSignal?.aborted) throw abortSignal.reason;
  const temporaryRoot = await mkdtemp(path.join(outputParent, '.quarterdeck-screenshot-capture-'));
  await chmod(temporaryRoot, 0o700);
  const stagedOutput = path.join(temporaryRoot, 'screenshots');
  const stateRoot = path.join(temporaryRoot, 'app-data');

  try {
    await mkdir(stagedOutput, { recursive: true, mode: 0o700 });
    await mkdir(stateRoot, { recursive: true, mode: 0o700 });
    for (const [index, scenario] of scenarios.entries()) {
      const scenarioRoot = path.join(stateRoot, scenario.id);
      const quarterdeckDataRoot = path.join(scenarioRoot, 'quarterdeck');
      const electronDataRoot = path.join(scenarioRoot, 'electron');
      const screenshot = path.join(stagedOutput, `${scenario.id}.png`);
      await mkdir(quarterdeckDataRoot, { recursive: true, mode: 0o700 });
      await mkdir(electronDataRoot, { recursive: true, mode: 0o700 });
      await runCapture(
        executable,
        [
          '--demo',
          `--scenario=${scenario.scenario}`,
          `--screenshot-theme=${scenario.theme}`,
          `--screenshot-width=${scenario.width}`,
          `--screenshot-height=${scenario.height}`,
          `--quarterdeck-data-dir=${quarterdeckDataRoot}`,
          `--user-data-dir=${electronDataRoot}`,
          `--capture-screenshot=${screenshot}`,
        ],
        scenario.id,
        timeoutMs,
        root,
        abortSignal,
      );
      await validatePng(screenshot, scenario);
      if (settleDelayMs > 0 && index < scenarios.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, settleDelayMs));
      }
    }
    await replaceReleaseSet(stagedOutput, output);
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }

  return output;
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error('Quarterdeck screenshot capture was interrupted.'));
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const output = await captureScreenshots({ signal: controller.signal });
    console.log(`Quarterdeck window screenshots written to ${path.relative(defaultRoot, output)}`);
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
