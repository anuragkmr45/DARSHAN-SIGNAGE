import 'dotenv/config';
import { config } from '../src/config/index.js';
import { initializeLiveAuthorityEpoch } from '../src/services/live-authority-epoch.js';

// Configuration-only: no listener, database write, media grant or restart.
try {
  initializeLiveAuthorityEpoch();
  process.stdout.write(JSON.stringify({ valid: true, enabled: config.DARSHAN_LIVE_RUNTIME_ENABLED }) + '\n');
} catch {
  process.stderr.write(JSON.stringify({ valid: false, enabled: config.DARSHAN_LIVE_RUNTIME_ENABLED, code: 'LIVE_CONFIGURATION_INVALID' }) + '\n');
  process.exitCode = 1;
}
