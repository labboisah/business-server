import type { ForgeConfig } from '@electron-forge/shared-types';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const nativeRuntimeModules = [
  '@phc/format',
  'argon2',
  'better-sqlite3',
  'bindings',
  'file-uri-to-path',
  'node-addon-api',
  'node-gyp-build',
  'prebuild-install',
];

const config: ForgeConfig = {
  packagerConfig: {
    asar: {
      unpack: '**/*.node',
    },
    executableName: 'MarketLens Shop App',
    win32metadata: {
      CompanyName: 'MarketLens',
      ProductName: 'MarketLens Shop App',
      FileDescription: 'MarketLens local shop server',
      OriginalFilename: 'MarketLens Shop App.exe',
    },
  },
  rebuildConfig: {
    onlyModules: ['better-sqlite3'],
  },
  makers: [
    {
      name: '@electron-forge/maker-squirrel',
      config: {
        name: 'marketlens_shop_app',
        authors: 'MarketLens',
        description: 'MarketLens local Shop App server and administration console',
        setupIcon: undefined,
      },
    },
    { name: '@electron-forge/maker-zip', platforms: ['darwin'] },
    { name: '@electron-forge/maker-deb' },
    { name: '@electron-forge/maker-rpm' },
  ],
  hooks: {
    packageAfterCopy: async (_forgeConfig, buildPath) => {
      const sourceNodeModules = join(process.cwd(), 'node_modules');
      const targetNodeModules = join(buildPath, 'node_modules');

      mkdirSync(targetNodeModules, { recursive: true });
      for (const moduleName of nativeRuntimeModules) {
        const sourcePath = join(sourceNodeModules, ...moduleName.split('/'));
        const targetPath = join(targetNodeModules, ...moduleName.split('/'));

        if (!existsSync(sourcePath)) continue;

        mkdirSync(join(targetPath, '..'), { recursive: true });
        cpSync(sourcePath, targetPath, { recursive: true });
      }
    },
  },
  plugins: [
    new VitePlugin({
      build: [
        {
          entry: 'src/main/index.ts',
          config: 'vite.main.config.ts',
          target: 'main',
        },
        {
          entry: 'src/preload/index.ts',
          config: 'vite.preload.config.ts',
          target: 'preload',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'vite.renderer.config.ts',
        },
      ],
    }),
  ],
};

export default config;
