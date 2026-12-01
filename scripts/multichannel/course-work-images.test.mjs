import {PGlite} from '../../output/multichannel-verification/node_modules/@electric-sql/pglite/dist/index.js';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
test('restores the own course image and keeps captions, question IDs, ranges and repeatability',async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create table automations(id uuid,account_id uuid);
   create table automation_steps(id uuid,automation_id uuid,parent_step_id uuid,position int,step_type text,step_config jsonb);
   insert into automations values('2bb22491-483a-4c28-bf14-573c7c1c9c0c','4d761b3c-4c6c-4986-bcd8-d95f1754fe35'),
   ('83fe0301-b7ec-4ef4-b083-9e51b2125c59','4d761b3c-4c6c-4986-bcd8-d95f1754fe35');
   insert into automation_steps values
   ('99121080-c248-40ff-ad93-961dee3dd757','2bb22491-483a-4c28-bf14-573c7c1c9c0c',null,47,'send_message','{"text":"💼 **CAMPO LABORAL | INICIAL**"}'),
   ('f379bf23-b304-4858-8a51-6dbdf6b7f134','83fe0301-b7ec-4ef4-b083-9e51b2125c59',null,47,'send_message','{"text":"💼 **CAMPO LABORAL | ADMIN**"}'),
   ('11111111-1111-4111-8111-111111111111','83fe0301-b7ec-4ef4-b083-9e51b2125c59',null,48,'send_buttons','{"body":"Pregunta siguiente"}');`);
  const sql=await readFile(new URL('../../supabase/migrations/20261201003200_restore_course_work_images.sql',import.meta.url),'utf8');
  const before=(await db.query('select * from automation_steps order by position,id')).rows;
  await db.exec(sql);
  const after=(await db.query('select * from automation_steps order by position,id')).rows;
  assert.equal(after.length,3);
  for(const [index,row]of after.entries()){
   assert.equal(row.id,before[index].id);assert.equal(row.position,before[index].position);
   if(row.position===48){assert.deepEqual(row,before[index]);continue;}
   assert.equal(row.step_type,'send_media');assert.equal(row.step_config.caption,before[index].step_config.text);
   assert.equal(row.step_config.media_type,'image');
   assert.ok(row.step_config.url.endsWith(row.id.startsWith('9912')?'INICIAL/INI89.png':'ADMIN/AD13.png'));
  }
  await db.exec(sql);assert.deepEqual((await db.query('select * from automation_steps order by position,id')).rows,after);
 }finally{await db.close();}
});
