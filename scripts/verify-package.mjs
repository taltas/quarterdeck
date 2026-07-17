import { execFile } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import plist from 'plist';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appPath = path.resolve(
  process.argv[2] ?? path.join(root, 'out', `Quarterdeck-darwin-${process.arch}`, 'Quarterdeck.app'),
);
const infoPath = path.join(appPath, 'Contents', 'Info.plist');
const permissionDescriptions = [
  'NSAudioCaptureUsageDescription',
  'NSBluetoothAlwaysUsageDescription',
  'NSBluetoothPeripheralUsageDescription',
  'NSCameraUsageDescription',
  'NSMicrophoneUsageDescription',
];

if (process.platform !== 'darwin') throw new Error('Quarterdeck package verification currently requires macOS.');
await access(infoPath);
const info = plist.parse(await readFile(infoPath, 'utf8'));
if (info.CFBundleDisplayName !== 'Quarterdeck' || info.CFBundleIdentifier !== 'dev.firstmate.quarterdeck') {
  throw new Error('The packaged application identity is invalid.');
}
if (
  info.NSAppTransportSecurity?.NSAllowsArbitraryLoads !== false ||
  info.NSAppTransportSecurity?.NSAllowsLocalNetworking !== true
) {
  throw new Error('The packaged application transport-security policy is invalid.');
}
for (const key of permissionDescriptions) {
  if (key in info) throw new Error(`The packaged application declares unused permission metadata: ${key}.`);
}

await execFileAsync('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath]);
const fuseExecutable = path.join(root, 'node_modules', '.bin', 'electron-fuses');
const { stdout: fuseOutput } = await execFileAsync(fuseExecutable, ['read', '--app', appPath]);
for (const expected of [
  'RunAsNode is Disabled',
  'EnableCookieEncryption is Enabled',
  'EnableNodeOptionsEnvironmentVariable is Disabled',
  'EnableNodeCliInspectArguments is Disabled',
  'EnableEmbeddedAsarIntegrityValidation is Enabled',
  'OnlyLoadAppFromAsar is Enabled',
  'GrantFileProtocolExtraPrivileges is Enabled',
]) {
  if (!fuseOutput.includes(expected)) throw new Error(`Packaged fuse verification failed: ${expected}.`);
}

console.log(JSON.stringify({ app: appPath, plist: 'hardened', signature: 'valid-ad-hoc', fuses: 'verified' }));
