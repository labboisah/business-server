const { spawn, execSync } = require('node:child_process');
const { join } = require('node:path');

// Kill any process already listening on the API port before starting
function freePort(port) {
  try {
    if (process.platform === 'win32') {
      const out = execSync(`netstat -ano | findstr :${port}`, { encoding: 'utf8', stdio: 'pipe' });
      const pids = [...new Set(
        out.trim().split('\n')
          .map((line) => line.trim().split(/\s+/).pop())
          .filter((pid) => pid && /^\d+$/.test(pid) && pid !== '0'),
      )];
      for (const pid of pids) {
        try { execSync(`taskkill /F /PID ${pid}`, { stdio: 'pipe' }); } catch { /* already gone */ }
      }
    } else {
      execSync(`lsof -ti tcp:${port} | xargs kill -9`, { stdio: 'pipe' });
    }
  } catch { /* port was already free */ }
}

freePort(4090);
freePort(4091);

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
