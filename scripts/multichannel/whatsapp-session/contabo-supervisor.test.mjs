import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs';import {spawnSync} from 'node:child_process';import {tmpdir} from 'node:os';import {join} from 'node:path';
const script=readFileSync(new URL('./contabo-supervisor.sh',import.meta.url),'utf8').replaceAll('\r\n','\n');
const shell=process.platform==='win32'?'C:/Program Files/Git/bin/bash.exe':'/bin/sh';
function run({state='running',age='999',healthy=true}){
 const folder=mkdtempSync(join(tmpdir(),'wa-supervisor-test-')),audit=join(folder,'audit.txt');writeFileSync(audit,'');
 const harness=`audit='${audit.replaceAll('\\','/')}'
sleeps=0
sleep(){ sleeps=$((sleeps+1)); if [ "$sleeps" -ge 6 ]; then exit 0; fi; }
docker(){
 case "$1" in
 inspect) echo '${state}';;
 exec) if [ "$2" = personal_supabase-migration-export-db-1 ]; then echo '${age}'; else echo PROBE >>"$audit"; return ${healthy?0:1}; fi;;
 stop) echo STOP >>"$audit"; exit 0;;
 *) echo UNEXPECTED_DOCKER_CALL; exit 9;;
 esac
}
${script}`;
 try{const r=spawnSync(shell,['-s'],{input:harness,encoding:'utf8',timeout:5000});assert.equal(r.status,0,r.stderr);assert.ok(!r.stdout.includes('UNEXPECTED'));return r.stdout+readFileSync(audit,'utf8');}finally{unlinkSync(audit);rmdirSync(folder);}
}
test('stale CRM heartbeat does not stop a responsive executor',()=>{const out=run({});assert.ok(out.includes('PROBE'));assert.ok(!out.includes('STOP'));});
test('database failure does not stop a responsive executor',()=>{assert.ok(!run({age:''}).includes('STOP'));});
test('fresh heartbeat does not trigger recovery',()=>{const out=run({age:'5'});assert.ok(!out.includes('PROBE'));assert.ok(!out.includes('STOP'));});
test('global recovery requires three failed local checks',()=>{const out=run({healthy:false});assert.equal(out.match(/PROBE/g)?.length,3);assert.ok(out.includes('STOP'));});
test('an actually exited executor can still be recovered',()=>{assert.ok(run({state:'exited',age:'5'}).includes('STOP'));});
