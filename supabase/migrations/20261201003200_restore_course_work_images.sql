-- Keep the existing block IDs, positions, captions and outgoing links.
-- Assets were inspected against their actual course images in Storage.
update public.automation_steps s
set step_type='send_media',step_config=jsonb_build_object(
 'url','https://personal-wacrm-data.exjald.easypanel.host/storage/v1/object/public/media/IMAGENES/DONDE%20TRABAJAR/'||v.asset,
 'media_type','image','caption',s.step_config->>'text','filename','')
from public.automations a,(values
 ('99121080-c248-40ff-ad93-961dee3dd757','2bb22491-483a-4c28-bf14-573c7c1c9c0c','INICIAL/INI89.png'),
 ('f379bf23-b304-4858-8a51-6dbdf6b7f134','83fe0301-b7ec-4ef4-b083-9e51b2125c59','ADMIN/AD13.png')
) as v(step_id,flow_id,asset)
where s.id=v.step_id::uuid and s.automation_id=v.flow_id::uuid and a.id=s.automation_id
 and a.account_id='4d761b3c-4c6c-4986-bcd8-d95f1754fe35'
 and s.parent_step_id is null and s.position=47 and s.step_type='send_message'
 and s.step_config->>'text' like '💼 **CAMPO LABORAL | %';
