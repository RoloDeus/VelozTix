import { spawn } from 'node:child_process';
import crypto from 'node:crypto';

console.log('================================================================');
console.log('  VELOZTIX FULL-STACK DEV ORCHESTRATOR');
console.log('  Iniciando Motor IA (:8001), Backend Merchant (:8000) y Frontend React (:5173)');
console.log('================================================================\n');

const isWindows = process.platform === 'win32';
const npmCmd = isWindows ? 'npm.cmd' : 'npm';

// Author's anti-vibecoding note: secreto efímero compartido en memoria entre Backend y FastAPI sin hardcodeo
const sharedAiToken =
  process.env.AI_INTERNAL_TOKEN || crypto.randomBytes(24).toString('hex');
const sharedEnv = {
  ...process.env,
  AI_INTERNAL_TOKEN: sharedAiToken,
};

const aiEngine = spawn(npmCmd, ['run', 'dev:ai'], {
  stdio: 'inherit',
  shell: true,
  env: sharedEnv,
});

const backend = spawn(npmCmd, ['--prefix', 'backend', 'run', 'dev'], {
  stdio: 'inherit',
  shell: true,
  env: sharedEnv,
});

const frontend = spawn(npmCmd, ['run', 'dev'], {
  stdio: 'inherit',
  shell: true,
});

function cleanup() {
  console.log('\n[VelozTix] Deteniendo servicios...');
  try {
    aiEngine.kill();
    backend.kill();
    frontend.kill();
  } catch {
    // ignore
  }
  process.exit(0);
}

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
