import { spawn } from 'node:child_process';
import crypto from 'node:crypto';

console.log('================================================================');
console.log('  VELOZTIX FULL-STACK DEV ORCHESTRATOR');
console.log('  IA (:8001) | Backend (:8000) | Publica (:5173) | Admin (:5174)');
console.log('================================================================\n');

const isWindows = process.platform === 'win32';
const npmCmd = isWindows ? 'npm.cmd' : 'npm';

// Author's anti-vibecoding note: secretos efímeros compartidos en memoria sin hardcodeo
const sharedAiToken =
  process.env.AI_INTERNAL_TOKEN || crypto.randomBytes(24).toString('hex');
const sharedAdminToken =
  process.env.ADMIN_INTERNAL_TOKEN || crypto.randomBytes(24).toString('hex');
const sharedEnv = {
  ...process.env,
  AI_INTERNAL_TOKEN: sharedAiToken,
  ADMIN_INTERNAL_TOKEN: sharedAdminToken,
};

console.log(`[VelozTix Admin] Consola RegTech aislada: http://localhost:5174`);
console.log(`[VelozTix Admin] X-Admin-Token de sesión: ${sharedAdminToken}\n`);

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

const adminFrontend = spawn(npmCmd, ['run', 'dev:admin'], {
  stdio: 'inherit',
  shell: true,
});

function cleanup() {
  console.log('\n[VelozTix] Deteniendo servicios...');
  try {
    aiEngine.kill();
    backend.kill();
    frontend.kill();
    adminFrontend.kill();
  } catch {
    // ignore
  }
  process.exit(0);
}

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
