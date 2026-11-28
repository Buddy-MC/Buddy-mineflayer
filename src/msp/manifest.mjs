// SPDX-License-Identifier: LGPL-3.0-only
// Ported from buddy-api/common/src/main/java/com/buddymc/buddy/msp/MspManifest.java.

export function buildManifest(tools, signals) {
  return {
    version: Math.max(1, tools.length + signals.length),
    patterns: ['msp/publish-subscribe', 'msp/request-reply'],
    patternMetadata: {},
    capabilities: ['pub', 'rep', 'req', 'sub'],
    signals: signals.map((s) => ({ path: s.path, description: s.description ?? '' })),
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description ?? '',
      inputSchema: t.inputSchema ?? {},
      outputTypes: [],
      annotations: {},
    })),
    resources: [],
    prompts: [],
    clientCapabilities: { sampling: false, elicitation: false, roots: false },
  };
}

export function peerCanRequest(manifest) {
  if (manifest == null || Object.keys(manifest).length === 0) return true;
  const caps = manifest.capabilities;
  if (!Array.isArray(caps)) return true;
  return caps.includes('req');
}
