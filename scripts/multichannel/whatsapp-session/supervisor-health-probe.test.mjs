import test from 'node:test';import assert from 'node:assert/strict';
import {probeLocalWorker} from './supervisor-health-probe.mjs';
const config={accountId:'11111111-1111-4111-8111-111111111111',lineKey:'WA-owner'};
const read=async path=>JSON.stringify(path.endsWith('worker-config.json')?config:{origin:'http://127.0.0.1:8788',token:'private-local-token'});
for(const status of ['ready','awaiting_qr','disconnected'])test('a responsive local executor stays alive when a line is '+status,async()=>{
 const result=await probeLocalWorker({read,request:async(url,options)=>{assert.equal(url.origin,'http://127.0.0.1:8788');assert.equal(options.redirect,'error');return Response.json({defaultLine:'WA-owner',lines:[{lineKey:'WA-owner',active:true,status}]});}});
 assert.equal(result.responsive,true);assert.equal(result.readyLines,status==='ready'?1:0);assert.ok(!JSON.stringify(result).includes('token'));
});
test('a public or foreign panel address is rejected before sending credentials',async()=>{
 let requests=0;assert.equal((await probeLocalWorker({read:async path=>JSON.stringify(path.endsWith('worker-config.json')?config:{origin:'https://outside.example',token:'secret'}),request:async()=>{requests++;}})).responsive,false);assert.equal(requests,0);
});
test('an unavailable or malformed local panel never counts as healthy',async()=>{
 for(const request of [async()=>{throw Error('timeout');},async()=>Response.json({}, {status:401}),async()=>Response.json({lines:[]})])assert.equal((await probeLocalWorker({read,request})).responsive,false);
});
