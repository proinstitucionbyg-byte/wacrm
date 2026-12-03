import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { navigationSafeClient } from './navigation-client.mjs';
test('an empty media return is reconciled only to a unique new native receipt with the exact file proof, without resending',async()=>{
 let sends=0,reads=0;const provider={id:{_serialized:'true_verified-media',fromMe:true}};
 class Base extends EventEmitter{pupPage={evaluate:async(fn,proof)=>{if(!proof)return;if(fn.name==='takePreparedMediaReceipt'){assert.equal(typeof proof,'string');return{filehash:'c'.repeat(43)+'='};}if(reads++)assert.equal(proof.filehash,'c'.repeat(43)+'=');else assert.equal(proof.filehash,undefined);return{chatId:'51900000002@c.us',ids:reads>1?['true_old','true_verified-media']:['true_old']};}};async sendMessage(){sends++;return undefined;}async getMessageById(id){assert.equal(id,provider.id._serialized);return provider;}}
 const client=new(navigationSafeClient(Base))();assert.equal(await client.sendMessage('51900000002@c.us',{mimetype:'audio/ogg',data:'aGVsbG8='}),provider);assert.equal(sends,1);
});
test('several new media candidates remain uncertain and never trigger another send',async()=>{
 let sends=0,reads=0;class Base extends EventEmitter{pupPage={evaluate:async(fn,proof)=>fn.name==='takePreparedMediaReceipt'?{filehash:'c'.repeat(43)+'='}:proof?{chatId:'51900000002@c.us',ids:reads++?['true_one','true_two']:[]}:undefined};async sendMessage(){sends++;return undefined;}async getMessageById(){throw Error('Ambiguous receipt must not be selected');}}
 const client=new(navigationSafeClient(Base))();assert.equal(await client.sendMessage('51900000002@c.us',{mimetype:'audio/ogg',data:'aGVsbG8='}),undefined);assert.equal(sends,1);
});
test('an own LID is normalized only from the official paired phone, never its digits',async()=>{
 let paired=null;class Base extends EventEmitter{info={wid:{server:'lid',user:'123456789012345'}};pupPage={evaluate:async()=>paired};async getState(){return 'CONNECTED';}}
 const client=new(navigationSafeClient(Base))();await client.getState();assert.equal(client.info.wid.server,'lid');
 paired={user:'51900000001',server:'c.us',_serialized:'51900000001@c.us'};await client.getState();assert.equal(client.info.wid.user,'51900000001');assert.equal(client.info.wid.server,'c.us');
});
test('native QR remains available while waiting for a new linked socket',async()=>{
 const calls=[];let callback;
 class Base extends EventEmitter {options={};pupPage={
   exposeFunction:async(name,fn)=>{calls.push(name);callback=fn;},
   evaluate:async(fn,...args)=>{calls.push(args.length?'observe':'evaluate');return false;},
   waitForFunction:async(_,options)=>{assert.equal(options.timeout,0);callback('data:image/png;base64,aGVsbG8=');},
 };async inject(){calls.push('inject');}}
 const Client=navigationSafeClient(Base),client=new Client();let qr;client.on('qr_image',value=>{qr=value;});
 await client.inject();assert.equal(qr,'data:image/png;base64,aGVsbG8=');assert.ok(calls.includes('observe'));assert.ok(calls.includes('inject'));
});
test('waits for a navigation-safe page condition before vendor injection',async()=>{
  const events=[];
  class Base extends EventEmitter { options={authTimeoutMs:7000};pupPage={waitForFunction:async(condition,options)=>{
    events.push('ready');assert.match(condition,/VERSION/);assert.equal(options.timeout,7000);
  }};async inject(){events.push('inject');return 'done';} }
  const Client=navigationSafeClient(Base);assert.equal(await new Client().inject(),'done');assert.deepEqual(events,['ready','inject']);
});
test('a page timeout prevents partial vendor injection',async()=>{
  let injected=false;
  class Base extends EventEmitter {options={};pupPage={waitForFunction:async()=>{throw Error('timeout');}};async inject(){injected=true;} }
  const Client=navigationSafeClient(Base);await assert.rejects(new Client().inject());assert.equal(injected,false);
});
test('only initial navigation interruption is retried, with a strict limit',async()=>{
  let count=0;
  class Base extends EventEmitter {options={};pupPage={waitForFunction:async()=>{}};async inject(){count++;throw Error('Execution context was destroyed.');} }
  const Client=navigationSafeClient(Base),client=new Client();await assert.rejects(client.inject());assert.equal(count,3);
  count=0;client.emit('ready');await assert.rejects(client.inject());assert.equal(count,1);
});
test('a later navigation failure is reported without killing the panel process',async()=>{
  class Base extends EventEmitter {options={};pupPage={waitForFunction:async()=>{}};async initialize(){}async inject(){throw Error('Execution context was destroyed.');}}
  const Client=navigationSafeClient(Base),client=new Client();let reported=false;client.on('session_error',()=>{reported=true;});
  await client.initialize();await client.inject();assert.equal(reported,true);
});

test('incoming lookup restores native identifiers before the first send and fails closed when unavailable',async()=>{
 const calls=[];class Base extends EventEmitter{pupPage={evaluate:async fn=>{calls.push(fn.name);}};async getMessageById(id){calls.push('lookup');return{id:{_serialized:id}};}}
 const client=new(navigationSafeClient(Base))();const message=await client.getMessageById('false_verified');assert.equal(message.id._serialized,'false_verified');assert.deepEqual(calls,['installMessageModelCompatibility','lookup']);
 calls.length=0;client.pupPage.evaluate=async()=>{throw Error('page unavailable');};await assert.rejects(client.getMessageById('false_verified'));assert.deepEqual(calls,[]);
});

test('a stalled media send is quarantined without destroying the linked browser or retrying',async()=>{
 let sends=0,closed=0,reason;class Base extends EventEmitter{pupPage={evaluate:async(fn,proof)=>fn.name==='snapshotMediaReceipts'?{chatId:'51900000002@c.us',ids:[]}:undefined};pupBrowser={close:async()=>{closed++;}};async sendMessage(){sends++;return new Promise(()=>{});}}
 const client=new(navigationSafeClient(Base,{mediaSendTimeoutMs:10}))();client.on('session_error',value=>{reason=value;});await assert.rejects(client.sendMessage('51900000002@c.us',{mimetype:'video/mp4',data:'aGVsbG8='}),/timed out/);assert.equal(sends,1);assert.equal(closed,0);assert.equal(reason,'media_send_timeout');
 await assert.rejects(client.sendMessage('51900000002@c.us','otro mensaje'),/still pending/);assert.equal(sends,1);
 await assert.rejects(client.getState(),/still pending/);
});

test('a stalled receipt preflight has a deadline and never calls the provider',async()=>{
 let sends=0;class Base extends EventEmitter{pupPage={evaluate:async fn=>fn.name==='snapshotMediaReceipts'?new Promise(()=>{}):undefined};async sendMessage(){sends++;}}
 const client=new(navigationSafeClient(Base,{mediaReadTimeoutMs:10}))();
 await assert.rejects(client.sendMessage('51900000002@c.us',{mimetype:'video/mp4'}),/receipt preflight timed out/);assert.equal(sends,0);
});

test('a real provider result is returned immediately without a fallible optional receipt read',async()=>{
 const sent={id:{_serialized:'true_confirmed'}};class Base extends EventEmitter{pupPage={evaluate:async fn=>{if(fn.name==='takePreparedMediaReceipt')throw Error('Must not delay a confirmed result');return fn.name==='snapshotMediaReceipts'?{chatId:'51900000002@c.us',ids:[]}:undefined;}};async sendMessage(){return sent;}}
 assert.equal(await new(navigationSafeClient(Base))().sendMessage('51900000002@c.us',{mimetype:'video/mp4'}),sent);
});

test('every connected state check reinstalls media protection after a native page reinjection',async()=>{
 let checks=0,protectedPage=false;class Base extends EventEmitter{pupPage={evaluate:async fn=>{assert.equal(fn.name,'installMediaModelCompatibility');protectedPage=true;checks++;}};async getState(){return'CONNECTED';}}
 const client=new(navigationSafeClient(Base))();await client.getState();assert.equal(protectedPage,true);
 protectedPage=false;await client.getState();assert.equal(protectedPage,true);assert.equal(checks,2);
});

test('a late provider completion releases quarantine without repeating the original send',async()=>{
 let complete,sends=0;class Base extends EventEmitter{pupPage={evaluate:async fn=>fn.name==='snapshotMediaReceipts'?{chatId:'51900000002@c.us',ids:[]}:undefined};async getState(){return'CONNECTED';}sendMessage(){sends++;return new Promise(resolve=>{complete=resolve;});}}
 const client=new(navigationSafeClient(Base,{mediaSendTimeoutMs:10}))();client.on('session_error',()=>{});
 await assert.rejects(client.sendMessage('51900000002@c.us',{mimetype:'video/mp4'}),/timed out/);
 complete({id:{_serialized:'true_late_provider_id'}});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(await client.getState(),'CONNECTED');assert.equal(sends,1);
});
