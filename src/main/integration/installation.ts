import { constants } from 'node:fs';
import { access, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { ProductionSettings } from './settings';

export type InstallationErrorCode =
  | 'code-root-unconfigured'
  | 'home-unconfigured'
  | 'code-root-invalid'
  | 'snapshot-missing'
  | 'snapshot-not-executable'
  | 'home-invalid'
  | 'home-structure-invalid'
  | 'projects-invalid';

export class InstallationError extends Error {
  constructor(readonly code: InstallationErrorCode, message: string) {
    super(message);
    this.name = 'InstallationError';
  }
}

export type ValidatedInstallation = {
  codeRoot: string;
  home: string;
  projectsDirectory: string;
  snapshotExecutable: string;
};

async function canonicalDirectory(candidate: string, code: InstallationErrorCode, label: string): Promise<string> {
  try {
    const configured = await lstat(candidate);
    if (!configured.isDirectory() || configured.isSymbolicLink()) throw new Error('unsafe-directory');
    const canonical = await realpath(candidate);
    const details = await lstat(canonical);
    if (!details.isDirectory()) throw new Error('not-directory');
    return canonical;
  } catch {
    throw new InstallationError(code, `${label} is not a readable directory.`);
  }
}

export async function validateFirstmateInstallation(settings: ProductionSettings): Promise<ValidatedInstallation> {
  if (!settings.firstmateCodeRoot) {
    throw new InstallationError('code-root-unconfigured', 'Choose the Firstmate code root before connecting.');
  }
  if (!settings.firstmateHome) {
    throw new InstallationError('home-unconfigured', 'Choose a Firstmate home before connecting.');
  }

  const codeRoot = await canonicalDirectory(settings.firstmateCodeRoot, 'code-root-invalid', 'The Firstmate code root');
  const snapshotCandidate = path.join(codeRoot, 'bin', 'fm-fleet-snapshot.sh');
  let snapshotExecutable: string;
  try {
    const details = await lstat(snapshotCandidate);
    if (!details.isFile() || details.isSymbolicLink()) throw new Error('not-regular');
    await access(snapshotCandidate, constants.X_OK);
    snapshotExecutable = await realpath(snapshotCandidate);
  } catch (error) {
    try {
      await access(snapshotCandidate, constants.F_OK);
    } catch {
      throw new InstallationError('snapshot-missing', 'The code root does not contain bin/fm-fleet-snapshot.sh.');
    }
    throw new InstallationError('snapshot-not-executable', 'bin/fm-fleet-snapshot.sh must be a regular executable file.');
  }

  const home = await canonicalDirectory(settings.firstmateHome, 'home-invalid', 'The Firstmate home');
  for (const child of ['state', 'data', 'config', 'projects']) {
    try {
      await canonicalDirectory(path.join(home, child), 'home-structure-invalid', `Firstmate home/${child}`);
    } catch {
      throw new InstallationError(
        'home-structure-invalid',
        `The Firstmate home is missing its expected ${child}/ directory.`,
      );
    }
  }

  const projectsDirectory = await canonicalDirectory(
    settings.projectsDirectory ?? path.join(home, 'projects'),
    'projects-invalid',
    'The projects directory',
  );
  return { codeRoot, home, projectsDirectory, snapshotExecutable };
}
