// SPDX-License-Identifier: LGPL-3.0-only
// Part of Buddy (https://github.com/Buddy-MC/Buddy) — see the repository LICENSE, NOTICE and ATTRIBUTION.md.

function stamp() {
  return new Date().toISOString().replace('T', ' ').replace('Z', '');
}

function line(level, scope, message) {
  const tag = scope ? `[${scope}] ` : '';
  console.log(`${stamp()} ${level} ${tag}${message}`);
}

export function createLog(scope = '') {
  return {
    info: (message) => line('INFO ', scope, message),
    warn: (message) => line('WARN ', scope, message),
    error: (message) => line('ERROR', scope, message),
    child: (child) => createLog(scope ? `${scope}:${child}` : child),
  };
}
