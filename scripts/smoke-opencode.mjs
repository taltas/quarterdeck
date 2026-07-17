import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const startupOutputLimit = 65_536;

class SmokeUsageError extends Error {}

export function supportedOpenCodeVersion(raw) {
  if (typeof raw !== 'string') return false;
  const match = /(?:^|\s)v?(\d+)\.(\d+)\.(\d+)(?:\s|$)/u.exec(raw.trim());
  if (!match?.[1] || !match[2] || !match[3]) return false;
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return major === 1 && (minor > 18 || (minor === 18 && patch >= 3));
}

function hasExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

function processGroupExists(child) {
  if (!child?.pid) return false;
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
  if (!child?.pid) return;
  if (process.platform === 'win32') child.kill(signal);
  else process.kill(-child.pid, signal);
}

async function terminateChild(child, terminationGraceMs, killWaitMs) {
  if (!child) return;
  child.stdout?.resume();
  child.stderr?.resume();
  const ignoreProcessError = () => undefined;
  child.on('error', ignoreProcessError);
  try {
    if (!child.pid || (hasExited(child) && !processGroupExists(child))) return;
    try {
      signalProcessTree(child, 'SIGTERM');
    } catch {
      // Continue to the bounded SIGKILL attempt.
    }
    if (await waitForProcessTreeExit(child, terminationGraceMs)) return;
    try {
      signalProcessTree(child, 'SIGKILL');
    } catch {
      // The process may have exited between the check and signal.
    }
    if (!(await waitForProcessTreeExit(child, killWaitMs))) {
      throw new Error('OpenCode smoke process tree did not terminate after SIGKILL.');
    }
  } finally {
    child.off('error', ignoreProcessError);
    child.stdout?.destroy();
    child.stderr?.destroy();
  }
}

function waitForEndpoint(child, timeoutMs) {
  return new Promise((resolve, reject) => {
    const decoder = new StringDecoder('utf8');
    let startup = '';
    let startupBytes = 0;
    let settled = false;
    let timer;

    const removeStartupListeners = () => {
      clearTimeout(timer);
      child.stdout.off('data', inspect);
      child.stderr.off('data', inspect);
      child.off('error', onError);
      child.off('exit', onExit);
    };
    const settle = (error, endpoint) => {
      if (settled) return;
      settled = true;
      removeStartupListeners();
      child.stdout.resume();
      child.stderr.resume();
      if (error) reject(error);
      else resolve(endpoint);
    };
    const inspect = (chunk) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
      if (startupBytes + bytes > startupOutputLimit) {
        settle(new Error('OpenCode startup output exceeded the smoke limit.'));
        return;
      }
      startupBytes += bytes;
      startup += decoder.write(chunk);
      const match = /opencode server listening[^\r\n]*(http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+)/iu.exec(startup);
      if (match?.[1]) settle(undefined, match[1]);
    };
    const onError = (error) => settle(error);
    const onExit = (code, signal) => {
      settle(new Error(`OpenCode exited before readiness (${code ?? signal ?? 'unknown'}).`));
    };

    child.stdout.on('data', inspect);
    child.stderr.on('data', inspect);
    child.once('error', onError);
    child.once('exit', onExit);
    timer = setTimeout(() => settle(new Error('OpenCode did not report a loopback endpoint.')), timeoutMs);
  });
}

function smokeEnvironment(environment, paths, password) {
  return {
    PATH: environment.PATH,
    HOME: paths.userHome,
    TMPDIR: paths.tmp,
    XDG_CONFIG_HOME: paths.xdgConfig,
    XDG_CACHE_HOME: paths.xdgCache,
    XDG_DATA_HOME: paths.xdgData,
    FM_HOME: paths.fmHome,
    FM_ROOT_OVERRIDE: paths.codeRoot,
    FM_PROJECTS_OVERRIDE: path.join(paths.fmHome, 'projects'),
    OPENCODE_SERVER_PASSWORD: password,
    LANG: 'C',
    LC_ALL: 'C',
  };
}

async function readStructuredEvent(response, label) {
  if (!response.headers.get('content-type')?.toLowerCase().includes('text/event-stream') || !response.body) {
    throw new Error(`OpenCode ${label} did not expose an event-stream body.`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  let bytes = 0;
  try {
    while (bytes <= startupOutputLimit) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > startupOutputLimit) break;
      buffered += decoder.decode(value, { stream: true });
      const frames = buffered.split(/\r?\n\r?\n/u);
      buffered = frames.pop() ?? '';
      for (const frame of frames) {
        const data = frame
          .split(/\r?\n/u)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (!data) continue;
        const event = JSON.parse(data);
        if (!event || typeof event !== 'object') throw new Error(`OpenCode ${label} returned a non-object event.`);
        return event;
      }
    }
    throw new Error(`OpenCode ${label} did not emit a bounded structured event.`);
  } finally {
    reader.releaseLock();
  }
}

export async function runSmoke({
  environment = process.env,
  artifactsDirectory = path.join(root, 'artifacts'),
  startupTimeoutMs = 20_000,
  terminationGraceMs = 1_000,
  killWaitMs = 1_000,
  signal,
} = {}) {
  if (environment.QUARTERDECK_REAL_OPENCODE_SMOKE !== '1') {
    throw new SmokeUsageError('Set QUARTERDECK_REAL_OPENCODE_SMOKE=1 to run this isolated smoke.');
  }

  const codeRoot = environment.QUARTERDECK_FIRSTMATE_ROOT;
  const executable = environment.QUARTERDECK_OPENCODE_EXECUTABLE;
  if (!codeRoot || !path.isAbsolute(codeRoot) || !executable || !path.isAbsolute(executable)) {
    throw new SmokeUsageError('Set absolute QUARTERDECK_FIRSTMATE_ROOT and QUARTERDECK_OPENCODE_EXECUTABLE paths.');
  }
  await access(path.join(codeRoot, 'bin', 'fm-fleet-snapshot.sh'));
  await access(executable);

  let child;
  let eventsController;
  let world;
  let abortChild;
  try {
    await mkdir(artifactsDirectory, { recursive: true, mode: 0o700 });
    await chmod(artifactsDirectory, 0o700);
    world = await mkdtemp(path.join(artifactsDirectory, 'real-opencode-smoke-'));

    const paths = {
      codeRoot,
      fmHome: path.join(world, 'firstmate-home'),
      userHome: path.join(world, 'user-home'),
      tmp: path.join(world, 'tmp'),
      xdgConfig: path.join(world, 'xdg-config'),
      xdgCache: path.join(world, 'xdg-cache'),
      xdgData: path.join(world, 'xdg-data'),
    };
    for (const directory of [
      path.join(paths.fmHome, 'data'),
      path.join(paths.fmHome, 'state'),
      path.join(paths.fmHome, 'config'),
      path.join(paths.fmHome, 'projects'),
      paths.userHome,
      paths.tmp,
      paths.xdgConfig,
      paths.xdgCache,
      paths.xdgData,
    ]) await mkdir(directory, { recursive: true, mode: 0o700 });

    const password = randomBytes(32).toString('base64url');
    const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
    child = spawn(executable, ['serve', '--hostname', '127.0.0.1', '--port', '0'], {
      cwd: codeRoot,
      env: smokeEnvironment(environment, paths, password),
      detached: process.platform !== 'win32',
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    abortChild = () => {
      try {
        signalProcessTree(child, 'SIGTERM');
      } catch {
        // The cleanup boundary performs the confirmed termination attempt.
      }
    };
    signal?.addEventListener('abort', abortChild, { once: true });
    if (signal?.aborted) abortChild();

    const endpoint = await waitForEndpoint(child, startupTimeoutMs);
    const requestSignal = () => signal
      ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
      : AbortSignal.timeout(10_000);
    const request = async (pathname, init = {}) => {
      const response = await fetch(new URL(pathname, endpoint), {
        ...init,
        headers: {
          Accept: 'application/json',
          Authorization: authorization,
          'Content-Type': 'application/json',
          ...(init.headers ?? {}),
        },
        signal: requestSignal(),
      });
      if (!response.ok) throw new Error(`OpenCode ${pathname} returned HTTP ${response.status}.`);
      return response;
    };

    const globalHealth = await (await request('/global/health')).json();
    const version = globalHealth && typeof globalHealth === 'object' && typeof globalHealth.version === 'string'
      ? globalHealth.version
      : 'unknown';
    if (!supportedOpenCodeVersion(version)) {
      throw new Error('Quarterdeck requires a verified OpenCode 1.x version at or above 1.18.3.');
    }
    await request('/api/health');
    eventsController = new AbortController();
    const events = await fetch(new URL('/api/event', endpoint), {
      headers: { Authorization: authorization },
      signal: AbortSignal.any([eventsController.signal, requestSignal()]),
    });
    if (!events.ok) throw new Error('OpenCode did not expose structured events.');
    await readStructuredEvent(events, 'initial event connection');

    const sessionId = `ses_${randomBytes(16).toString('hex')}`;
    const createdRaw = await (await request('/api/session', {
      method: 'POST',
      body: JSON.stringify({ id: sessionId, location: { directory: codeRoot } }),
    })).json();
    const created = createdRaw.data ?? createdRaw;
    if (created.id !== sessionId || path.resolve(created.location?.directory ?? '') !== path.resolve(codeRoot)) {
      throw new Error('OpenCode did not preserve the isolated session identity and directory.');
    }
    const fetchedRaw = await (await request(`/api/session/${sessionId}`)).json();
    const fetched = fetchedRaw.data ?? fetchedRaw;
    if (fetched.id !== sessionId) throw new Error('OpenCode could not reconnect to the created session.');
    const activeRaw = await (await request('/api/session/active')).json();
    if (!activeRaw || typeof activeRaw !== 'object') throw new Error('OpenCode returned an invalid structured status payload.');
    const messagesRaw = await (await request(`/api/session/${sessionId}/message?limit=200&order=desc`)).json();
    if (!Array.isArray(messagesRaw.data)) throw new Error('OpenCode returned an invalid structured message payload.');
    await request(`/api/session/${sessionId}/interrupt`, { method: 'POST' });

    eventsController.abort();
    const reconnectEvents = await fetch(new URL('/api/event', endpoint), {
      headers: { Authorization: authorization },
      signal: requestSignal(),
    });
    if (!reconnectEvents.ok) throw new Error('OpenCode event reconnect failed.');
    await readStructuredEvent(reconnectEvents, 'reconnected event connection');
    await reconnectEvents.body.cancel();
    const reconnectedRaw = await (await request(`/api/session/${sessionId}`)).json();
    if ((reconnectedRaw.data ?? reconnectedRaw).id !== sessionId) throw new Error('OpenCode session reconnect changed identity.');

    console.log(JSON.stringify({
      server: 'ok',
      version,
      sessionCreate: 'ok',
      structuredStatus: 'ok',
      structuredMessages: 'empty-list-ok',
      structuredEvents: 'frame-reconnect-ok',
      interrupt: 'accepted',
      providerMessage: 'not-run',
      pluginHosting: 'not-qualified',
    }));
  } finally {
    if (abortChild) signal?.removeEventListener('abort', abortChild);
    eventsController?.abort();
    try {
      await terminateChild(child, terminationGraceMs, killWaitMs);
    } finally {
      if (world) await rm(world, { recursive: true, force: true });
    }
  }
}

async function main(signal) {
  try {
    await runSmoke({ signal });
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return error instanceof SmokeUsageError ? 2 : 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error('Quarterdeck OpenCode smoke was interrupted.'));
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    process.exitCode = await main(controller.signal);
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
