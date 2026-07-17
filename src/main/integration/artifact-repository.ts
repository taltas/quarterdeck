import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { ArtifactDocument, BridgeResult } from '../../shared/contracts';
import type { ValidatedInstallation } from './installation';
import type { FirstmateFleetSnapshotSource } from './fleet-snapshot-source';
import { Redactor } from './redaction';

const MAX_REPORT_BYTES = 256_000;

export class ArtifactRepository {
  constructor(
    private readonly installation: ValidatedInstallation,
    private readonly fleet: FirstmateFleetSnapshotSource,
    private readonly redactor: Redactor,
  ) {}

  async read(artifactId: string): Promise<BridgeResult<ArtifactDocument>> {
    const association = Object.values(this.fleet.associations()).find(
      (candidate) => `report-${candidate.taskUid.replace(':', '-')}` === artifactId,
    );
    if (!association?.reportPath) return this.unavailable();

    try {
      const rawPath = association.reportPath;
      const details = await lstat(rawPath);
      if (!details.isFile() || details.isSymbolicLink() || details.size > MAX_REPORT_BYTES) return this.unavailable();
      const canonicalData = await realpath(path.join(this.installation.home, 'data'));
      const canonicalReport = await realpath(rawPath);
      const relative = path.relative(canonicalData, canonicalReport);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return this.unavailable();

      const file = await open(canonicalReport, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const before = await file.stat();
        if (!before.isFile() || before.nlink !== 1 || before.size > MAX_REPORT_BYTES) return this.unavailable();
        const markdown = await file.readFile({ encoding: 'utf8' });
        const after = await file.stat();
        if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
          return {
            ok: false,
            error: { code: 'artifact-unavailable', message: 'This report is still being updated.', retryable: true },
          };
        }
        const artifactState = this.fleet
          .read()
          ?.tasks.flatMap((task) => task.artifacts)
          .find((artifact) => artifact.artifactId === artifactId)?.state;
        return {
          ok: true,
          value: {
            artifactId,
            format: 'markdown',
            markdown: this.redactor.redactText(markdown, MAX_REPORT_BYTES),
            modifiedAt: after.mtime.toISOString(),
            state: artifactState ?? 'available',
          },
        };
      } finally {
        await file.close();
      }
    } catch {
      return this.unavailable();
    }
  }

  private unavailable(): BridgeResult<ArtifactDocument> {
    return {
      ok: false,
      error: { code: 'artifact-unavailable', message: 'This report is no longer available.', retryable: true },
    };
  }
}
