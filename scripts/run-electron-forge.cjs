const { spawn } = require('node:child_process');
const { join } = require('node:path');

const forgeBin = process.platform === 'win32' ? 'electron-forge.cmd' : 'electron-forge';
const forgePath = join(__dirname, '..', 'node_modules', '.bin', forgeBin);
const args = process.argv.slice(2);
const env = { ...process.env };

delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(forgePath, args, {
  cwd: join(__dirname, '..'),
  env,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

child.on('close', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }

  process.exit(code ?? 0);
});
