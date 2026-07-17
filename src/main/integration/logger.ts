import { appendFile, chmod, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { ProductionSettings } from './settings';
import { Redactor } from './redaction';

const priority: Record<ProductionSettings['logLevel'], number> = { error: 0, warn: 1, info: 2, debug: 3 };

export class SafeLogger {
  private pending: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string,
    private readonly level: ProductionSettings['logLevel'],
    private readonly redactor: Redactor,
  ) {}

  async initialize(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    await chmod(path.dirname(this.filePath), 0o700);
  }

  log(level: ProductionSettings['logLevel'], event: string, fields: Record<string, unknown> = {}): void {
    if (priority[level] > priority[this.level]) return;
    const safeEvent = event.replace(/[^a-z0-9._-]/giu, '_').slice(0, 80);
    const line = `${JSON.stringify({
      time: new Date().toISOString(),
      level,
      event: safeEvent,
      fields: this.redactor.redactValue(fields),
    })}\n`;
    this.pending = this.pending
      .then(async () => {
        await appendFile(this.filePath, line, { encoding: 'utf8', mode: 0o600 });
        await chmod(this.filePath, 0o600);
      })
      .catch(() => undefined);
  }

  async flush(): Promise<void> {
    await this.pending;
  }
}
