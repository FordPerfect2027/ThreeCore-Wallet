import { proxyProbe } from './proxy-probe.mjs';

const samples = process.argv[2] === undefined ? 1 : Number(process.argv[2]);
console.log(JSON.stringify(await proxyProbe({ samples }), null, 2));
