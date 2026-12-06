import { startCanary } from './staging-origin.mjs';
import { runStagingProbe } from './staging-probe.mjs';

const canary = await startCanary();
try {
  const results = [];
  for (const id of ['ed-inline', 'pqc-inline', 'dual-inline', 'pqc-body']) {
    const { origin: _, ...result } = await runStagingProbe({ manifest: canary.manifest, id });
    results.push(result);
  }
  console.log(JSON.stringify({ runtime: process.version, scope: 'synthetic-loopback-canary',
    blockchainRpcUsed: false, results }, null, 2));
} finally {
  await canary.stop();
}
