import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

// Check the local executor independently of the CRM/web deployment. A live
// executor with revoked/QR sessions must not be restarted to repair its auth.
export async function probeLocalWorker({root='/app/output/multichannel-private/whatsapp-session',read=readFile,request=fetch}={}){
 try{
  const config=JSON.parse(await read(join(root,'worker-config.json'),'utf8'));
  if(!/^[0-9a-f-]{36}$/i.test(config.accountId??'')||!/^WA-[A-Za-z0-9_-]{1,60}$/.test(config.lineKey??''))return {responsive:false};
  const scope=createHash('sha256').update(config.accountId+':'+config.lineKey).digest('hex');
  const access=JSON.parse(await read(join(root,scope,'panel-access.json'),'utf8'));
  const origin=new URL(access.origin);
  if(origin.protocol!=='http:'||origin.hostname!=='127.0.0.1'||!origin.port||origin.pathname!=='/'||origin.username||origin.password||origin.search||origin.hash||typeof access.token!=='string'||!access.token)return {responsive:false};
  const response=await request(new URL('/api/lines',origin),{headers:{Authorization:'Bearer '+access.token},redirect:'error',signal:AbortSignal.timeout(5000)});
  if(!response.ok)return {responsive:false};
  const text=await response.text();if(text.length>30000)return {responsive:false};
  const state=JSON.parse(text);
  if(!Array.isArray(state.lines)||!state.lines.some(line=>line.lineKey===state.defaultLine)||state.lines.some(line=>!/^WA-[A-Za-z0-9_-]{1,60}$/.test(line.lineKey??'')))return {responsive:false};
  return {responsive:true,activeLines:state.lines.filter(line=>line.active).length,readyLines:state.lines.filter(line=>line.active&&line.status==='ready').length};
 }catch{return {responsive:false};}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const result=await probeLocalWorker();console.log(JSON.stringify(result));process.exitCode=result.responsive?0:1;}
