const { FusesPlugin } = require('@electron-forge/plugin-fuses');
const { WebpackPlugin } = require('@electron-forge/plugin-webpack');
const { FuseV1Options, FuseVersion } = require('@electron/fuses');
const { execFile } = require('node:child_process');
const { readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const plist = require('plist');

const execFileAsync = promisify(execFile);

const unusedPermissionDescriptions = [
  'NSAudioCaptureUsageDescription',
  'NSBluetoothAlwaysUsageDescription',
  'NSBluetoothPeripheralUsageDescription',
  'NSCameraUsageDescription',
  'NSMicrophoneUsageDescription',
];

async function hardenMacPackage(_forgeConfig, packageResult) {
  if (packageResult.platform !== 'darwin') return;
  if (_forgeConfig.packagerConfig.osxSign) {
    throw new Error('macOS metadata hardening must move before signing when Developer ID signing is configured.');
  }
  for (const outputPath of packageResult.outputPaths) {
    const appPath = path.join(outputPath, 'Quarterdeck.app');
    const infoPath = path.join(appPath, 'Contents', 'Info.plist');
    const info = plist.parse(await readFile(infoPath, 'utf8'));
    info.NSAppTransportSecurity = { NSAllowsArbitraryLoads: false, NSAllowsLocalNetworking: true };
    for (const key of unusedPermissionDescriptions) delete info[key];
    await writeFile(infoPath, plist.build(info));
    await execFileAsync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', appPath]);
  }
}

module.exports = {
  packagerConfig: {
    asar: true,
    appBundleId: 'dev.firstmate.quarterdeck',
    icon: undefined,
  },
  rebuildConfig: {},
  makers: [
    {
      name: '@electron-forge/maker-zip',
      platforms: ['darwin'],
    },
  ],
  hooks: {
    postPackage: hardenMacPackage,
  },
  plugins: [
    new WebpackPlugin({
      mainConfig: './webpack.main.config.js',
      renderer: {
        config: './webpack.renderer.config.js',
        entryPoints: [
          {
            html: './src/renderer/index.html',
            js: './src/renderer/index.tsx',
            name: 'main_window',
            preload: {
              js: './src/preload/index.ts',
            },
          },
        ],
      },
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};
