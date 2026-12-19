'use strict'
// Writes only after Edge has fully closed. No access to credentials or history.
// The backup only contains fields we are changing, never an entire profile.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto')
const cp=require('node:child_process'), {isDeepStrictEqual:eq}=require('node:util')
const mode=process.argv[2], pilot=process.argv.includes('--test')
if (!['plan','apply','restore','check'].includes(mode)||process.argv.slice(3).some(x=>x!=='--test')) throw Error('Choose plan, apply, restore or check.')
const root=path.join(process.env.LOCALAPPDATA,'ClashAIGuard-Poless')
const data=pilot?path.join(root,'tests','edge-rehearsal'):path.join(process.env.LOCALAPPDATA,'Microsoft','Edge','User Data')
const backup=pilot?path.join(root,'tests','rehearsal-fields.json'):path.join(root,'backup','edge-fields.json')
const profileNames=['Default']
if(fs.existsSync(path.join(data,'Profile 1')))profileNames.push('Profile 1')
const quic='enable-quic@2'
const legacyProxy={mode:'fixed_servers',server:'http://127.0.0.1:17897',bypass_list:'localhost;127.0.0.1;[::1]'}
const guardProxy={...legacyProxy,server:'http://127.0.0.1:17895'}
const entries=[{file:'Local State',changes:[
  [['dns_over_https','mode'],'off'],
  [['browser','enabled_labs_experiments'],quic]
]}]
for(const name of profileNames)entries.push({file:path.join(name,'Preferences'),changes:[
  [['webrtc','ip_handling_policy'],'disable_non_proxied_udp'],
  [['net','network_prediction_options'],2],
  [['proxy'],guardProxy]
]})
function edgeIsRunning(){
 const exe=path.join(process.env.SystemRoot,'System32','tasklist.exe')
 return /"msedge\.exe"/i.test(cp.execFileSync(exe,['/fi','IMAGENAME eq msedge.exe','/nh','/fo','csv'],{encoding:'utf8',windowsHide:true,timeout:8000}))
}
function ensureClosed(){
 if(!pilot && edgeIsRunning())throw Error('Edge is still running. Waiting for normal shutdown.')
}
function atomic(file,text,expected){
 const tmp=file+'.guard-'+randomUUID()+'.tmp'
 fs.writeFileSync(tmp,text,{flag:'wx',encoding:'utf8',flush:true,mode:0o600})
 try{
  // Publish the first backup without replacing an existing one.
  if(expected===undefined){fs.linkSync(tmp,file);return}
  if(fs.readFileSync(file,'utf8')!==expected)throw Error('File changed during update. Deferred.')
  fs.renameSync(tmp,file)
 }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
}
// Match raw JSON spans to keep every unrelated value byte-for-byte intact,
// including Chromium timestamps and 64-bit numbers.
function jsonValueEnd(s,i){
 if(s[i]==='"'){
  for(i++;i<s.length;i++){
   if(s[i]==='\\') i++
   else if(s[i]==='"')return i+1
  }
 } else if(s[i]==='{'||s[i]==='['){
  let level=1
  for(i++;i<s.length;i++){
   if(s[i]==='"')i=jsonValueEnd(s,i)-1
   else if(s[i]==='{'||s[i]==='[')level++
   else if(s[i]==='}'||s[i]===']'){if(--level===0)return i+1}
  }
 } else {
  while(i<s.length&&!/[\s,\]}]/.test(s[i]))i++
  return i
 }
 throw Error('Malformed JSON value')
}
function skip(s,i){while(/\s/.test(s[i]||''))i++;return i}
function edit(s,keys,next){
 const [key,...tail]=keys
 let i=skip(s,0)
 if(s[i]!=='{')throw Error('Expected JSON object')
 i=skip(s,i+1)
 let previousSeparator=-1
 while(i<s.length&&s[i]!=='}'){
  const start=i, end=jsonValueEnd(s,i)
  const name=JSON.parse(s.slice(i,end))
  i=skip(s,end)
  if(s[i]!==':')throw Error('Missing key separator')
  const startValue=skip(s,i+1), endValue=jsonValueEnd(s,startValue)
  const after=skip(s,endValue)
  if(name===key){
   if(!tail.length && next===undefined){
    if(s[after]===',')return s.slice(0,start)+s.slice(after+1)
    return s.slice(0,previousSeparator<0?start:previousSeparator)+s.slice(after)
   }
   const val=tail.length?edit(s.slice(startValue,endValue),tail,next):JSON.stringify(next)
   return s.slice(0,startValue)+val+s.slice(endValue)
  }
  if(s[after]===','){previousSeparator=after;i=skip(s,after+1)}
  else {previousSeparator=after;i=after;break}
 }
 if(next===undefined)return s
 const val=tail.length?edit('{}',tail,next):JSON.stringify(next)
 return s.slice(0,i)+(previousSeparator<0?'':',')+JSON.stringify(key)+':'+val+s.slice(i)
}
function get(obj,keys){return keys.reduce((o,k)=>o?.[k],obj)}
function flagParts(value){return (value||[]).filter(v=>typeof v==='string'&&v.split('@')[0]==='enable-quic')}
function withFlags(value,flags){return [...(value||[]).filter(v=>typeof v!=='string'||v.split('@')[0]!=='enable-quic'),...flags]}
function readInput(){
 return entries.map(({file,changes})=>{
  const full=path.join(data,file)
  const stat=fs.lstatSync(full)
  if(!stat.isFile()||stat.nlink!==1||stat.isSymbolicLink()||fs.lstatSync(path.dirname(full)).isSymbolicLink())throw Error('Refusing to modify linked profile file')
  const text=fs.readFileSync(full,'utf8'), parsed=JSON.parse(text)
  const planned=changes.map(([keys,wanted])=>{
   const old=get(parsed,keys), flag=wanted===quic
   const orig=flag?flagParts(old):old
   const parentMissing=keys.length>1&&parsed[keys[0]]===undefined
   const value=flag?[quic]:wanted
   return {keys,old:orig,missing:old===undefined,parentMissing,flag,wanted:value,applied:eq(orig,value)}
  })
  return {full,file,text,planned}
 })
}
function run(){
 if(['apply','restore'].includes(mode))ensureClosed()
 const inputs=readInput()
 if(mode==='plan'||mode==='check'){
   const report=inputs.map(x=>({file:x.file,fields:x.planned.map(c=>({key:c.keys.join('.'),present:!c.missing,applied:c.applied}))}))
   console.log(JSON.stringify(report))
   if(mode==='check' && inputs.some(f=>f.planned.some(p=>!p.applied)))process.exitCode=2
   return
 }
 if(!fs.existsSync(backup)){
   if(mode==='restore'){console.log('No profile changes need restoration.');return}
   for(const inp of inputs){
    const p=inp.planned.find(c=>c.keys[0]==='proxy')
    if(p&&!p.missing&&!p.applied&&(!['system','direct'].includes(p.old?.mode)||Object.keys(p.old).length!==1))throw Error('A separate explicit proxy was found. No changes made.')
   }
   fs.mkdirSync(path.dirname(backup),{recursive:true})
   atomic(backup,JSON.stringify(inputs.map(({file,planned})=>({file,planned})),null,2))
 }
 const backupStat=fs.lstatSync(backup)
 if(!backupStat.isFile()||backupStat.isSymbolicLink()||backupStat.nlink!==1)throw Error('Unexpected backup file')
 const savedText=fs.readFileSync(backup,'utf8')
 const saved=JSON.parse(savedText)
 if(!Array.isArray(saved)||saved.some(item=>!item||typeof item.file!=='string'||!Array.isArray(item.planned)))throw Error('Incomplete backup')
 let backupChanged=false
 const inputFiles=new Set(inputs.map(x=>x.file))
 if(mode==='apply')for(let i=saved.length-1;i>=0;i--){
  if(!inputFiles.has(saved[i].file)){saved.splice(i,1);backupChanged=true}
 }
 const jobs=inputs.map(({full,file,text,planned})=>{
  let record=saved.find(item=>item.file===file)
  if(!record){
   if(mode==='restore')return {full,file,text,out:text}
   record={file,planned};saved.push(record);backupChanged=true
  }
  if(record.planned.length!==planned.length)throw Error('Missing backup entry')
  let out=text
  for(let i=0;i<planned.length;i++){
   const cur=planned[i], old=record.planned[i]
   const legacy=eq(cur.keys,['proxy'])&&eq(old.wanted,legacyProxy)&&eq(cur.wanted,guardProxy)
   if(!eq(cur.keys,old.keys)||(!eq(cur.wanted,old.wanted)&&!legacy))throw Error('Backup mismatch')
   if(mode==='apply' && cur.applied)continue
   if(mode==='restore' && !cur.applied&&!(legacy&&eq(cur.old,legacyProxy)))continue
   if(mode==='apply' && !eq(cur.old,old.old)&&!(legacy&&eq(cur.old,legacyProxy)))throw Error('A setting changed while the installation was pending.')
   let next=mode==='apply'?cur.wanted:old.old
   if(cur.flag){
    next=withFlags(get(JSON.parse(out),cur.keys),next||[])
    if(!next.length&&old.missing&&mode==='restore')next=undefined
   }
   out=edit(out,cur.keys,next)
   if(mode==='restore' && old.parentMissing && eq(JSON.parse(out)[cur.keys[0]],{}))out=edit(out,[cur.keys[0]],undefined)
   if(!eq(get(JSON.parse(out),cur.keys),next))throw Error('Preference verification failed')
  }
  return {full,file,text,out}
 })
 if(backupChanged)atomic(backup,JSON.stringify(saved,null,2),savedText)
 ensureClosed()
 const done=[]
 try{
  for(const job of jobs){
   if(job.out===job.text)continue
   atomic(job.full,job.out,job.text)
   done.push(job)
  }
  if(jobs.some(job=>fs.readFileSync(job.full,'utf8')!==job.out))throw Error('Profile changed while verifying the update')
  if(mode==='apply'&&readInput().some(f=>f.planned.some(p=>!p.applied)))throw Error('Post-write verification failed')
 }catch(error){
  let conflict=false
  for(const job of done.reverse()){
   try{atomic(job.full,job.text,job.out)}catch{conflict=true}
  }
  if(conflict)throw Error('Rollback incomplete. Keep the backup and review the profile before retrying.')
  throw error
 }
 for(const {file} of jobs)console.log(mode+': '+file)
}
try{run()}catch(e){console.error((e.name==='SyntaxError'?'Invalid Edge JSON. No changes requested.':e.message).slice(0,190));process.exitCode=1}
