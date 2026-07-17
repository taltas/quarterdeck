import { appSnapshotSchema, type AppSnapshot } from '../../src/shared/contracts';
import { scenarioSnapshot, type ScenarioName } from '../../src/fixtures/scenarios';

export type ScreenshotFixture = {
  id:
    | 'idle'
    | 'one-worker'
    | 'two-workers'
    | 'needs-attention'
    | 'failure'
    | 'report'
    | 'disconnected'
    | 'invalid-install'
    | 'light'
    | 'dark'
    | 'narrow'
    | 'long-content';
  scenario: ScenarioName;
  theme: 'light' | 'dark';
  viewport: { width: number; height: number };
  barrier: string;
  actions?: readonly string[];
};

const desktop = { width: 1440, height: 1000 } as const;

export const screenshotFixtures: readonly ScreenshotFixture[] = [
  { id: 'idle', scenario: 'idle', theme: 'light', viewport: desktop, barrier: 'ui.idle.ready' },
  { id: 'one-worker', scenario: 'one-worker', theme: 'light', viewport: desktop, barrier: 'ui.task.auth-review.ready' },
  { id: 'two-workers', scenario: 'two-workers', theme: 'dark', viewport: desktop, barrier: 'ui.tasks.two.ready' },
  {
    id: 'needs-attention',
    scenario: 'needs-attention',
    theme: 'light',
    viewport: { width: 1280, height: 900 },
    barrier: 'ui.attention.audience.ready',
  },
  { id: 'failure', scenario: 'task-failure', theme: 'light', viewport: desktop, barrier: 'ui.failure.ready' },
  {
    id: 'report',
    scenario: 'report-completion',
    theme: 'light',
    viewport: desktop,
    barrier: 'ui.report.ready',
    actions: ['open-task:demo-home:auth-review', 'open-report:report-auth-review'],
  },
  { id: 'disconnected', scenario: 'disconnected', theme: 'dark', viewport: desktop, barrier: 'ui.disconnected.ready' },
  {
    id: 'invalid-install',
    scenario: 'invalid-install',
    theme: 'light',
    viewport: desktop,
    barrier: 'ui.invalid-install.ready',
  },
  { id: 'light', scenario: 'idle', theme: 'light', viewport: desktop, barrier: 'ui.theme.light.ready' },
  { id: 'dark', scenario: 'idle', theme: 'dark', viewport: desktop, barrier: 'ui.theme.dark.ready' },
  {
    id: 'narrow',
    scenario: 'two-workers',
    theme: 'light',
    viewport: { width: 760, height: 800 },
    barrier: 'ui.viewport.narrow.ready',
  },
  {
    id: 'long-content',
    scenario: 'long-content',
    theme: 'dark',
    viewport: { width: 760, height: 900 },
    barrier: 'ui.long-content.ready',
  },
];

export function prepareScreenshotFixture(fixture: ScreenshotFixture): AppSnapshot {
  const snapshot = scenarioSnapshot(fixture.scenario);
  snapshot.settings.theme = fixture.theme;
  snapshot.revision = `screenshot-${fixture.id}-r1`;
  return appSnapshotSchema.parse(snapshot);
}

export const screenshotIntegrationGap =
  'The installed stack can capture an Electron BrowserWindow, but the production screenshot entry point does not accept fixture viewport or invalid-install/long-content scenarios.';
