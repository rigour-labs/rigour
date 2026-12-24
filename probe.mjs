import { spawnSync } from 'child_process'; import fs from 'fs'; import os from 'os'; import path from 'path';
const w = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pr-'))); const sub = `(subpath ${JSON.stringify(w)})`;
const base = `(version 1)\n(allow default)\n(deny file-write*)\n(allow file-write* (subpath "/dev") ${sub})\n(deny network*)\n`;
const P = {
  now: `(allow network* (local ip "localhost:*") (remote ip "localhost:*") ${sub})`,
  deniedAll: '',
  onlySub: `(allow network* ${sub})`,
  onlyLocal: `(allow network* (local ip "localhost:*"))`,
  onlyRemote: `(allow network* (remote ip "localhost:*"))`,
  split: `(allow network-bind (local ip "localhost:*"))\n(allow network-inbound (local ip "localhost:*"))\n(allow network-outbound (remote ip "localhost:*"))\n(allow network* ${sub})`,
  splitAnyBind: `(allow network-bind (local ip "*:*"))\n(allow network-inbound (local ip "localhost:*"))\n(allow network-outbound (remote ip "localhost:*"))\n(allow network-bind network-inbound network-outbound ${sub})`,
};
const script = `const net=require('net');const out={};
const to=(o,k)=>new Promise(r=>{const s=net.connect({timeout:3000,...o});s.on('connect',()=>{out[k]='connected';s.destroy();r()}).on('error',e=>{out[k]=e.code;r()}).on('timeout',()=>{out[k]='timeout';s.destroy();r()})});
const serve=(a,k,o)=>new Promise(r=>{const s=net.createServer(c=>c.end());s.on('error',e=>{out[k]='listen '+e.code;r()});s.listen(...a,async()=>{const ad=s.address();await to(o?o(ad):{host:'127.0.0.1',port:ad.port},k);s.close();r()})});
(async()=>{await to({host:'1.1.1.1',port:443},'far');await to({host:'example.com',port:443},'name');await serve([0,'127.0.0.1'],'own4');await serve([0,'::1'],'own6',ad=>({host:'::1',port:ad.port}));await serve([0],'ownAny');await serve([0],'ownAnyLocalhost',ad=>({host:'localhost',port:ad.port}));await serve(['${w}/s'],'unix',()=>({path:'${w}/s'}));
const d=require('dgram').createSocket('udp4');await new Promise(r=>d.send('x',53,'1.1.1.1',e=>{out.udp=e?e.code:'sent';d.close();r()}));
await require('dns').promises.lookup('example.com').then(()=>out.dns='resolved',e=>out.dns=e.code);
console.log(JSON.stringify(out));process.exit(0)})()`;
for (const [n, p] of Object.entries(P)) { const r = spawnSync('/usr/bin/sandbox-exec', ['-p', base + p, process.execPath, '-e', script], { encoding: 'utf8', timeout: 40000 }); console.log('PROBE', n, r.stdout.trim() || r.stderr.slice(0, 300)); }
