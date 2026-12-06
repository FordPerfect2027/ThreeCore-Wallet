import { h2Probe } from './h2-probe.mjs';
console.log(JSON.stringify(await h2Probe(), null, 2));
