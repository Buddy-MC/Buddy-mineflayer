// SPDX-License-Identifier: LGPL-3.0-only
// Part of Buddy (https://github.com/Buddy-MC/Buddy).

import { BuddyRoster } from './bot/roster.mjs';
import { loadConfig } from './msp/config.mjs';
import { MspMode } from './msp/mode.mjs';
import { createLog } from './log.mjs';

function argument(name) {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === name || args[i] === `--${name}`) return args[i + 1];
    if (args[i].startsWith(`--${name}=`)) return args[i].slice(name.length + 3);
  }
  return undefined;
}

const log = createLog('buddy-mf');
let config;
try {
  config = loadConfig(argument('config'));
} catch (bad) {
  log.error(`could not load config: ${bad.message}`);
  process.exit(1);
}

log.info(`config ${config.path}`);
log.info(`skills ${config.skills_path}`);
log.info(`data ${config.data_path}`);
log.info(`server ${config.server.host}:${config.server.port} (${config.server.version}, ${config.server.auth})`);
if (!config.msp.enabled) {
  log.warn('MSP is disabled in the config; only the bots will run');
} else {
  log.info(`MSP node ${config.msp.node_id} on ${config.msp.host}:${config.msp.port}`);
}

const roster = new BuddyRoster({ config, log: log.child('bot') });
const mode = new MspMode({ config, roster, log: log.child('msp') });

try {
  await mode.start();
} catch (bad) {
  log.error(`could not start the MSP node: ${bad.message}`);
  process.exit(1);
}
roster.startConfigured();

let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  log.info(`${signal}: shutting down`);
  try {
    mode.shutdown();
    roster.stop();
  } finally {
    setTimeout(() => process.exit(0), 250).unref();
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (bad) => {
  log.error(`unhandled rejection: ${bad?.stack ?? bad}`);
});
process.on('uncaughtException', (bad) => {
  log.error(`uncaught exception: ${bad?.stack ?? bad}`);
});
