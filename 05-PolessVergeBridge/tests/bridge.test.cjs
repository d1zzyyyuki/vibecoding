'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const path=require('node:path'),os=require('node:os'),fs=require('node:fs')
const {spawnSync}=require('node:child_process')
const {randomBytes}=require('node:crypto')
const {setImmediate:tick}=require('node:timers/promises')
const {makeRefresh,checkedSelection,clientEvents}=require('../regions/bridge.cjs')
const {list}=require('../regions/regions.cjs')
const {Selection}=require('../regions/gate.cjs')
const {validate,localSource,localProvider,endpoint,permitted}=require('../regions/verge-api.cjs')
const {follow,main}=require('../windows/Follow.cjs')
const {templates,prepare}=require('../tools/prepare-profiles.cjs')
const {protectedTable,protectedDns}=require('../windows/verify-verge.cjs')
const local='http://127.0.0.1:17898/'
const route='/providers/proxies/Poless-Local'
const profile=[
  'current: RPolessAI','items:','- uid: RPolessAI','  type: remote',
  '  file: RPolessAI.yaml','  url: '+local+'poless.yaml','- uid: Other','  type: local',''
].join('\n')
const pipe='\\\\.\\pipe\\verge-mihomo-sidecar-release-'+randomBytes(12).toString('hex')
const config=['port: 17895','mixed-port: 17896','mode: rule','allow-lan: false','tun:','  enable: false',
  "external-controller: ''",'external-controller-pipe: '+pipe,'secret: '+randomBytes(32).toString('hex'),
  'proxy-providers:','  Poless-Local:','    type: http','    url: '+local+'nodes.yaml',
  '    path: ./proxy_providers/poless-local.yaml','    proxy: DIRECT','    interval: 15',''
].join('\n')
const provider=type=>({name:'Poless-Local',vehicleType:'HTTP',proxies:[{name:'PolessVPN',type,...(type==='Socks5'?{udp:false}:{})}]})
const group=(now='PolessVPN')=>({name:'Poless',type:'Selector',all:['PolessVPN',...list.map(x=>x.name)],now})
function refreshFixture(){
  const a={time:0,tunnel:false,ready:false,type:'Reject',reads:0,writes:0}
  a.get=async (url,method='GET')=>{
    assert.equal(url,route)
    if(method==='GET'){a.reads++;return provider(a.type)}
    assert.equal(method,'PUT')
    a.writes++
    a.type=a.tunnel&&a.ready?'Socks5':'Reject'
  }
  a.refresh=makeRefresh(()=>a.get,()=>a.tunnel,()=>a.time)
  return a
}
test('late tunnel, late listener, cached rejection and disconnect reconcile without log events',async()=>{
  const t=refreshFixture()
  assert.equal(await t.refresh(),false)
  t.time=13000;t.tunnel=true
  assert.equal(await t.refresh(),true);assert.equal(t.type,'Reject')
  t.ready=true;t.time+=400
  assert.equal(await t.refresh(),false)
  t.time+=420
  assert.equal(await t.refresh(),true);assert.equal(t.type,'Socks5')
  t.tunnel=false;t.time+=950
  assert.equal(await t.refresh(),true);assert.equal(t.type,'Reject')
  t.tunnel=true;t.time+=1600
  assert.equal(await t.refresh(),true);assert.equal(t.type,'Socks5')
  assert.equal(t.writes,4)
})
test('refresh continues after warmup and is throttled under repeated notifications',async()=>{
  const t=refreshFixture()
  t.tunnel=true
  await t.refresh()
  for(let i=0;i<7;i++){t.time+=100;await t.refresh(true)}
  assert.equal(t.writes,1)
  t.time=19500;await t.refresh()
  t.ready=true;t.time+=3501
  await t.refresh()
  assert.equal(t.type,'Socks5')
})
test('controller failures, unrecognized provider and missing tunnel state cause no mutation',async()=>{
  for(const value of [null,{}, {...provider('Reject'),vehicleType:'File'},
    {...provider('Reject'),name:'Another'},provider('Direct'),
    {...provider('Socks5'),proxies:[{name:'PolessVPN',type:'Socks5',udp:true}]},
    {...provider('Reject'),proxies:[{name:'Other',type:'Reject'}]},
    {...provider('Reject'),proxies:Array(2).fill(provider('Reject').proxies[0])}]){
    let writes=0
    const refresh=makeRefresh(()=>async(route,method)=>{if(method)writes++;return value},()=>true)
    assert.equal(await refresh(),false);assert.equal(writes,0)
  }
  let calls=0
  for(const up of [()=>{throw Error('offline')},()=>undefined,()=>0]){
    const refresh=makeRefresh(()=>{calls++},up)
    assert.equal(await refresh(),false)
  }
  assert.equal(calls,0)
  assert.equal(await makeRefresh(()=>{throw Error('unavailable')},()=>true)(),false)
})
test('overlapping checks coalesce and do not act on an outdated tunnel observation',async()=>{
  const t=refreshFixture()
  let resolve
  t.tunnel=true
  const previous=t.get
  t.get=async (r,m)=>m?previous(r,m):new Promise(ok=>{resolve=ok})
  const pending=t.refresh()
  t.time+=2000
  assert.equal(await t.refresh(),false)
  t.tunnel=false
  resolve(provider('Reject'))
  assert.equal(await pending,false)
  assert.equal(t.writes,0)
})
function logPath(dir,at=new Date()){
  const pad=x=>String(x).padStart(2,'0')
  return path.join(dir,'app-'+at.getFullYear()+'-'+pad(at.getMonth()+1)+'-'+pad(at.getDate())+'.log')
}
test('client log watcher reads full increments and split lines without losing events',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'poless-events-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}))
  const file=logPath(dir)
  fs.writeFileSync(file,'startup\n')
  const watch=clientEvents(dir)
  assert.equal(watch().changed,false)
  assert.equal(watch().changed,false)
  fs.appendFileSync(file,'core terminated\n'+'x'.repeat(20000)+'\n')
  assert.equal(watch().changed,true)
  assert.equal(watch().changed,false)
  fs.appendFileSync(file,'core term')
  assert.equal(watch().changed,false)
  fs.appendFileSync(file,'inated\n')
  assert.equal(watch().changed,true)
  fs.writeFileSync(file,'restart vpn service to apply new config\n')
  let r=watch()
  assert.equal(r.changed,true);assert.equal(r.gap,true)
  fs.writeFileSync(file,'ordinary line\n')
  r=watch()
  assert.equal(r.changed,false);assert.equal(r.gap,true)
})
test('client log watcher detects events at the start of a >1 MiB increment and drains the backlog',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'poless-events-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}))
  const file=logPath(dir)
  fs.writeFileSync(file,'seed\n')
  const watch=clientEvents(dir)
  watch()
  fs.appendFileSync(file,'core terminated\n'+'z'.repeat(1048576)+'\n')
  let r=watch()
  assert.equal(r.changed,true)
  assert.equal(r.backlog,true)
  let guard=0
  while(r.backlog&&guard++<20)r=watch()
  assert.equal(r.backlog,false)
  assert.equal(r.changed,false)
})
test('client log watcher keeps long unterminated lines until their newline arrives',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'poless-events-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}))
  const file=logPath(dir)
  fs.writeFileSync(file,'seed\n')
  const watch=clientEvents(dir)
  watch()
  fs.appendFileSync(file,'core terminated '+'z'.repeat(20000))
  let r=watch()
  assert.equal(r.changed,false);assert.equal(r.gap,false)
  fs.appendFileSync(file,'\n')
  r=watch()
  assert.equal(r.changed,true)
})
test('client log watcher reports rotation, truncation and unreadable gaps',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'poless-events-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}))
  let now=Date.parse('2026-12-22T10:00:00')
  const fileA=logPath(dir,new Date(now))
  fs.writeFileSync(fileA,'seed\n')
  const watch=clientEvents(dir,{now:()=>now})
  assert.equal(watch().gap,false)
  fs.appendFileSync(fileA,'no event here\n')
  assert.equal(watch().gap,false)
  now+=86400000
  const fileB=logPath(dir,new Date(now))
  fs.writeFileSync(fileB,'core terminated\n')
  let r=watch()
  assert.equal(r.gap,true);assert.equal(r.changed,true)
  fs.writeFileSync(fileB,'tiny\n')
  r=watch()
  assert.equal(r.gap,true)
  fs.unlinkSync(fileB)
  r=watch()
  assert.equal(r.gap,true)
})
test('client log watcher detects a same-name same-length replacement and truncate-grow',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'poless-events-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}))
  const file=logPath(dir)
  const baseline=Buffer.from('x'.repeat(31)+'\n')
  fs.writeFileSync(file,baseline)
  const watch=clientEvents(dir)
  assert.equal(watch().changed,false)
  const event=Buffer.from('core terminated'+' '.repeat(16)+'\n')
  assert.equal(event.length,baseline.length)
  fs.writeFileSync(file,event)
  let r=watch()
  assert.equal(r.changed,true);assert.equal(r.gap,true);assert.equal(r.backlog,false)
  r=watch();assert.equal(r.changed,false);assert.equal(r.gap,false)
  fs.appendFileSync(file,'core term')
  assert.equal(watch().changed,false)
  fs.appendFileSync(file,'inated\n')
  r=watch();assert.equal(r.changed,true);assert.equal(r.gap,false)
  fs.writeFileSync(file,'tiny\n')
  r=watch();assert.equal(r.gap,true)
  fs.appendFileSync(file,'restart vpn service to apply new config\n')
  r=watch();assert.equal(r.changed,true);assert.equal(r.gap,false)
})
test('the managed URL must belong to the actual selected record and provider',()=>{
  for(const eol of ['\r\n','\n']){
    assert.ok(localSource(profile.replaceAll('\n',eol)))
    assert.ok(localProvider(config.replaceAll('\n',eol)))
  }
  for(const pair of [['current: RPolessAI','current: Other'],['type: remote','type: local'],['17898','17899'],
    ['file: RPolessAI.yaml','file: Other.yaml'],['  url:','  url: https://example.invalid\n  url:']])
    assert.equal(localSource(profile.replace(...pair)),false)
  assert.equal(localSource(profile+profile),false)
  assert.equal(localSource(profile.replace('17898','9999')+'  url: '+local+'poless.yaml\n'),false)
  for(const pair of [['17898','18000'],['type: http','type: file'],['proxy: DIRECT','proxy: Other'],['nodes.yaml','poless.yaml'],['interval: 15','interval: 150']])
    assert.equal(localProvider(config.replace(...pair)),false)
  assert.equal(localProvider(config+'  Poless-Local:\n'),false)
})
test('pipe-only protocol rejects wrong modes, open controllers, duplicate fields and nested paths',()=>{
  assert.equal(validate(config,profile).pipe,pipe)
  assert.equal(validate(config.replace('17896','17897'),profile).pipe,pipe)
  for(const pair of [['17895','8080'],['17896','1080'],['mode: rule','mode: direct'],['allow-lan: false','allow-lan: true'],
    ['enable: false','enable: true'],["controller: ''",'controller: 127.0.0.1:8080'],[pipe,pipe+'\\other'],
    [pipe,'not-a-pipe'],['secret: ','secret: x']])
    assert.throws(()=>validate(config.replace(...pair),profile))
  assert.throws(()=>endpoint(config+"\nexternal-controller: ''\n"))
  assert.throws(()=>endpoint(config+'\nsecret: '+randomBytes(32).toString('hex')+'\n'))
  assert.throws(()=>validate(config,profile.replace('RPolessAI','Other')))
})
test('only managed local refresh, follow and specific previous connections can change',()=>{
  for(const m of ['PUT','POST','DELETE','PATCH']){
    for(const r of ['/configs','/connections','/proxies/AI','/providers/proxies/Other',route+'?url=x'])
      assert.equal(permitted(r,m,true),false)
    assert.equal(permitted(route,m,false),false)
  }
  assert.ok(permitted(route,'PUT',true))
  assert.ok(permitted('/proxies/Poless','PUT',true))
  assert.ok(permitted('/connections/'+randomBytes(16).toString('hex'),'DELETE',true))
  assert.ok(!permitted('https://example.invalid','GET',true))
})
test('only a complete selector with unique known labels is accepted',()=>{
  assert.equal(checkedSelection(group()),'FOLLOW')
  for(const item of list)assert.equal(checkedSelection(group(item.name)),item.code)
  for(const item of [null,{...group(),all:[]},{...group(),type:'URLTest'},{...group(),all:Array(21).fill('PolessVPN')},group('Invalid')])
    assert.equal(checkedSelection(item),'')
})
function fixture(now='PolessVPN',ai='Poless',type='Socks5'){
  const v={p:provider(type),s:group(now),g:{type:'Selector',now:ai,all:['Poless','REJECT']},calls:[]}
  v.ask=async(r,m)=>{
    if(m){
      v.calls.push([r,m])
      if(r==='/proxies/Poless')v.s=group()
      return
    }
    return {'/proxies/AI':v.g,'/proxies/Poless':v.s,'/configs':{mode:'rule',port:17895,'mixed-port':17896,'allow-lan':false,tun:{enable:false}},[route]:v.p}[r]
  }
  return v
}
test('manual follow respects REJECT and never changes the selected VPN region',async()=>{
  const blocked=fixture(list[0].name,'REJECT')
  assert.equal(await follow(blocked.ask),'blocked')
  assert.deepEqual(blocked.calls,[])
  const open=fixture(list[0].name)
  assert.equal(await follow(open.ask),'ready')
  assert.deepEqual(open.calls,[['/proxies/Poless','PUT'],[route,'PUT']])
  const offline=fixture('PolessVPN','Poless','Reject')
  offline.s.all=['PolessVPN']
  assert.equal(await follow(offline.ask),'offline')
  assert.deepEqual(offline.calls,[[route,'PUT']])
})
test('manual follow checks the provider before changing anything and rechecks selection',async()=>{
  const x=fixture(list[1].name)
  x.p.vehicleType='File'
  await assert.rejects(follow(x.ask))
  assert.deepEqual(x.calls,[])
  const u=fixture(list[1].name);u.p.proxies[0].udp=true
  await assert.rejects(follow(u.ask))
  assert.deepEqual(u.calls,[])
  const y=fixture(list[1].name)
  let reads=0
  assert.equal(await follow((route,method)=>{
    if(route==='/proxies/Poless'&&++reads>1)return group(list[2].name)
    return y.ask(route,method)
  }),'changed')
  assert.deepEqual(y.calls,[])
})
test('Follow CLI is read-only by default and rejects unknown arguments without writing',async()=>{
  const lines=[]
  const io={log:s=>lines.push(s),err:s=>lines.push(s)}
  for(const args of [[],['--check']]){
    const x=fixture(list[1].name)
    assert.equal(await main(args,x.ask,io.log,io.err),2)
    assert.deepEqual(x.calls,[])
    assert.match(lines.at(-1),/只读|未修改/)
  }
  assert.equal(lines.some(s=>/--apply/.test(s)),true)
  for(const args of [['--typo'],['--check','--apply']]){
    const x=fixture(list[1].name)
    assert.equal(await main(args,x.ask,io.log,io.err),1)
    assert.deepEqual(x.calls,[])
  }
  const help=fixture(list[1].name)
  assert.equal(await main(['--help'],help.ask,io.log,io.err),0)
  assert.deepEqual(help.calls,[])
})
test('Follow --apply is the only mode that switches to follow and refreshes the provider',async()=>{
  const x=fixture(list[1].name)
  assert.equal(await main(['--apply'],x.ask,()=>{},()=>{}),0)
  assert.deepEqual(x.calls,[['/proxies/Poless','PUT'],[route,'PUT']])
  const y=fixture('PolessVPN')
  assert.equal(await main(['--check'],y.ask,()=>{},()=>{}),0)
  assert.deepEqual(y.calls,[])
})
test('Follow check and apply never override AI REJECT or a concurrent selection change',async()=>{
  const blocked=fixture(list[0].name,'REJECT')
  assert.equal(await main(['--check'],blocked.ask,()=>{},()=>{}),2)
  assert.equal(await main(['--apply'],blocked.ask,()=>{},()=>{}),2)
  assert.deepEqual(blocked.calls,[])
  const y=fixture(list[1].name)
  let reads=0
  assert.equal(await main(['--apply'],(route2,method)=>{
    if(route2==='/proxies/Poless'&&++reads>1)return group(list[2].name)
    return y.ask(route2,method)
  },()=>{},()=>{}),2)
  assert.deepEqual(y.calls,[])
})
test('Follow parses arguments before touching user configuration',t=>{
  const absent=path.join(os.tmpdir(),'poless-missing-'+process.pid+'-'+Date.now())
  const run=arg=>spawnSync(process.execPath,[path.join(__dirname,'..','windows','Follow.cjs'),arg],
    {windowsHide:true,encoding:'utf8',timeout:5000,
      env:{...process.env,APPDATA:absent,LOCALAPPDATA:absent,SystemRoot:process.env.SystemRoot||'C:\\Windows'}})
  const help=run('--help')
  assert.equal(help.status,0)
  assert.match(help.stdout,/Follow\.cjs \[/)
  assert.doesNotMatch(help.stderr,/ENOENT|\n\s+at /)
  const typo=run('--typo')
  assert.equal(typo.status,1)
  assert.match(typo.stderr,/Follow\.cjs \[/)
  assert.doesNotMatch(typo.stderr,/ENOENT|\n\s+at /)
  const check=run('--check')
  assert.equal(check.status,1)
  assert.match(check.stderr,/未就绪/)
  assert.doesNotMatch(check.stderr,/ENOENT|\n\s+at /)
  assert.equal(fs.existsSync(absent),false)
})
test('stale, resumed or changing sessions require new approval with no automatic click',async()=>{
  let calls=0,invalidated=0,finish
  const gate=new Selection({debounce:0,lifetime:10000,publish(){},invalidate(){invalidated++},
    stillSelected:async()=>true,panel:async(code,click)=>{if(click)calls++;return {current:code}},locate:async()=>'JP'})
  gate.observe('JP');gate.observe('JP');await tick()
  assert.ok(gate.allows('JP'))
  gate.last-=15000
  gate.observe('JP')
  assert.equal(gate.allows('JP'),false)
  assert.equal(gate.phase,'settling')
  gate.io.locate=()=>new Promise(r=>{finish=r})
  gate.observe('JP');await tick()
  assert.equal(gate.phase,'verifying')
  gate.clientChange();finish('JP');await tick()
  assert.equal(gate.allows('JP'),false)
  assert.ok(invalidated>=3)
  assert.equal(calls,0)
})
test('a transient pre-click failure keeps the pending click for the next retry',async()=>{
  let clicks=0,fail=true
  const gate=new Selection({debounce:0,publish(){},invalidate(){},stillSelected:async()=>true,
    closePrevious:async()=>{if(fail){fail=false;throw Error('transient')}},
    panel:async(code,click)=>{if(click)clicks++;return {current:click?code:'JP'}},
    locate:async()=>gate.target})
  gate.observe('JP');gate.observe('JP');await tick()
  assert.equal(gate.allows('JP'),true)
  gate.observe('SG');gate.observe('SG');await tick()
  assert.equal(gate.phase,'blocked')
  assert.equal(gate.pendingClick,true)
  gate.nextRetry=1;gate.observe('SG');await tick()
  assert.equal(gate.allows('SG'),true)
  assert.equal(clicks,1)
})
test('a client event before the panel call keeps the pending click without clicking twice',async()=>{
  let clicks=0,release,hold=false
  const gate=new Selection({debounce:0,publish(){},invalidate(){},stillSelected:async()=>true,
    closePrevious:async()=>{if(hold)await new Promise(r=>{release=r})},
    panel:async(code,click)=>{if(click){clicks++;return {current:code}}return {current:'JP'}},
    locate:async()=>gate.target})
  gate.observe('JP');gate.observe('JP');await tick()
  assert.equal(gate.allows('JP'),true)
  hold=true
  gate.observe('SG');gate.observe('SG');await tick()
  assert.equal(gate.phase,'switching')
  gate.clientChange()
  assert.equal(gate.pendingClick,true)
  release();await tick()
  hold=false;gate.due=0;gate.observe('SG');await tick()
  assert.equal(gate.allows('SG'),true)
  assert.equal(clicks,1)
})
test('a client event during the panel call never clicks a second time',async()=>{
  let clicks=0,release
  const gate=new Selection({debounce:0,publish(){},invalidate(){},stillSelected:async()=>true,
    closePrevious:async()=>{},
    panel:async(code,click)=>{if(click){clicks++;await new Promise(r=>{release=r})}return {current:code}},
    locate:async()=>gate.target})
  gate.observe('JP');gate.observe('JP');await tick()
  assert.equal(gate.allows('JP'),true)
  gate.observe('SG');gate.observe('SG');await tick()
  assert.equal(clicks,1)
  gate.clientChange();release();await tick()
  gate.due=0;gate.observe('SG');await tick()
  assert.equal(gate.allows('SG'),true)
  assert.equal(clicks,1)
})
test('closing previous connections cannot authorize a superseded click',async()=>{
  let still=true,clicks=0
  const gate=new Selection({debounce:0,publish(){},invalidate(){},stillSelected:async()=>still,
    closePrevious:async()=>{still=false},
    panel:async(code,click)=>{if(click)clicks++;return {current:'JP'}},
    locate:async()=>'JP'})
  gate.observe('JP');gate.observe('JP');await tick()
  assert.equal(gate.allows('JP'),true)
  gate.observe('SG');gate.observe('SG');await tick()
  assert.equal(clicks,0)
  assert.equal(gate.allows('SG'),false)
})
test('unchanged selector polling cannot extend an old egress confirmation',async()=>{
  let now=1_000_000,geo='JP',checks=0
  const gate=new Selection({debounce:0,retryDelay:0,lifetime:5000,confirmEvery:5000,now:()=>now,
    publish(){},invalidate(){},stillSelected:async()=>true,
    panel:async()=>({current:'JP'}),locate:async()=>{checks++;return geo}})
  gate.observe('JP');gate.observe('JP');await tick()
  assert.equal(gate.allows('JP'),true)
  const initial=checks
  geo='SG'
  for(let i=0;i<40;i++){
    now+=1000;gate.observe('JP')
    await new Promise(r=>setTimeout(r,20))
  }
  assert.equal(gate.allows('JP'),false)
  assert.equal(gate.phase,'blocked')
  assert.ok(checks>initial)
  assert.ok(gate.last>gate.confirmed)
})
test('a client-change notification withdraws approval and re-verifies without clicking',async()=>{
  let now=2_000_000,geo='JP',clicks=0
  const gate=new Selection({debounce:0,retryDelay:0,lifetime:5000,confirmEvery:5000,now:()=>now,
    publish(){},invalidate(){},stillSelected:async()=>true,
    panel:async(code,click)=>{if(click)clicks++;return {current:'JP'}},
    locate:async()=>geo})
  gate.observe('JP');gate.observe('JP');await tick()
  assert.equal(gate.allows('JP'),true)
  geo='SG';now+=1000;gate.clientChange()
  assert.equal(gate.allows('JP'),false)
  now+=600;gate.observe('JP')
  for(let i=0;i<100&&gate.busy;i++)await new Promise(r=>setTimeout(r,20))
  assert.equal(gate.phase,'blocked')
  assert.equal(clicks,0)
})
test('follow mode never probes egress and never approves a region',async()=>{
  let now=3_000_000,checks=0
  const gate=new Selection({debounce:0,lifetime:5000,confirmEvery:5000,now:()=>now,publish(){},invalidate(){},
    stillSelected:async()=>true,panel:async()=>({current:''}),locate:async()=>{checks++;return 'JP'}})
  gate.observe('FOLLOW');gate.observe('FOLLOW');await tick()
  assert.equal(gate.phase,'following')
  for(let i=0;i<60;i++){now+=1000;gate.observe('FOLLOW');await tick()}
  assert.equal(checks,0)
  for(const x of list)assert.equal(gate.allows(x.code),false)
})
test('active routing order and actual protected DNS upstreams matter',()=>{
  const r=[['GeoSite','google'],['RuleSet','ai-core'],['RuleSet','claude-core'],['RuleSet','ai-auth']].map(([type,payload])=>({type,payload,proxy:'AI'}))
  r.push({proxy:'DIRECT'},{type:'Match',proxy:'其他'})
  assert.ok(protectedTable(r))
  assert.ok(!protectedTable([{proxy:'DIRECT'},...r]))
  assert.ok(!protectedTable(r.toReversed()))
  assert.ok(!protectedTable([{...r[0],proxy:'其他'},...r.slice(1)]))
  const policy='  nameserver-policy:\n'+['geosite:google','rule-set:ai-core','rule-set:claude-core','rule-set:ai-auth'].map(k=>
    '    '+k+':\n    - https://1.1.1.1/dns-query#AI\n').join('')+'sniffer:\n'
  assert.ok(protectedDns(policy))
  assert.ok(!protectedDns(policy.replace('#AI','#DIRECT')))
  assert.ok(!protectedDns(policy.replace('#AI','#AI\n    - system')))
})
function sandbox(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'poless-unit-'))
  t.after(()=>{
    assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()))
    assert.match(path.basename(dir),/^poless-unit-[a-z0-9_-]{6}$/i)
    assert.ok(!fs.lstatSync(dir).isSymbolicLink())
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:120})
  })
  return dir
}
test('unrecognized templates or an existing output directory are never overwritten',t=>{
  const d=sandbox(t)
  for(const f of Object.keys(templates))fs.writeFileSync(path.join(d,f),'fixture')
  const out=path.join(d,'output')
  assert.throws(()=>prepare(d,out),/Template mismatch/)
  assert.equal(fs.existsSync(out),false)
  fs.mkdirSync(out)
  assert.throws(()=>prepare(d,out),/new output directory/)
})
function browser(t) {
  const home=sandbox(t)
  const root=path.join(home,'ClashAIGuard-Poless','tests','edge-rehearsal')
  fs.mkdirSync(root,{recursive:true})
  const local=path.join(root,'Local State')
  const initial='{"clock":9223372036854775807,"browser":{"enabled_labs_experiments":["other@2","enable-quic@1"]}}'
  fs.writeFileSync(local,initial)
  function add(name,data='{"other":9007199254740993}'){
    const location=path.join(root,name,'Preferences')
    fs.mkdirSync(path.dirname(location))
    fs.writeFileSync(location,data)
    return location
  }
  const run=(action,expected=0)=>{
    const r=spawnSync(process.execPath,[path.join(__dirname,'..','windows','edge-settings.cjs'),action,'--test'],
      {encoding:'utf8',windowsHide:true,env:{...process.env,LOCALAPPDATA:home}})
    assert.equal(r.status,expected,r.stderr)
    return r.stdout
  }
  return {initial,local,add,run}
}
test('Edge fixture keeps numeric precision, handles added or removed profiles and is reversible',t=>{
  const b=browser(t),file=b.add('Default')
  b.run('check',2);b.run('apply')
  const after=fs.readFileSync(file,'utf8')
  assert.match(after,/9007199254740993/)
  assert.match(after,/disable_non_proxied_udp/)
  b.run('apply')
  assert.equal(fs.readFileSync(file,'utf8'),after)
  const profile=b.add('Profile 12')
  const guest=b.add('Guest Profile')
  b.run('check',2)
  b.run('apply')
  const result=JSON.parse(b.run('check'))
  assert.equal(result.length,3)
  assert.ok(result.flatMap(x=>x.fields).every(x=>x.applied))
  assert.match(fs.readFileSync(profile,'utf8'),/127\.0\.0\.1:17895/)
  assert.doesNotMatch(fs.readFileSync(guest,'utf8'),/17895/)
  fs.unlinkSync(profile)
  const fresh=b.add('Profile 3')
  b.run('restore')
  assert.equal(fs.readFileSync(b.local,'utf8'),b.initial)
  assert.equal(fs.readFileSync(file,'utf8'),'{"other":9007199254740993}')
  assert.equal(fs.readFileSync(fresh,'utf8'),'{"other":9007199254740993}')
})
test('an explicit proxy aborts apply across all profiles and later edits survive restore',t=>{
  const b=browser(t),file=b.add('Default'),second=b.add('Profile 1','{"proxy":{"mode":"pac_script"}}')
  b.run('apply',1)
  assert.equal(fs.readFileSync(b.local,'utf8'),b.initial)
  fs.writeFileSync(second,'{}')
  b.run('apply')
  const custom=JSON.parse(fs.readFileSync(file,'utf8'))
  custom.proxy={mode:'system'}
  fs.writeFileSync(file,JSON.stringify(custom))
  b.run('restore')
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')).proxy,{mode:'system'})
})
test('Edge settings reports a missing profile directory without an uncaught stack trace',t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'poless-edge-missing-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:5,retryDelay:100}))
  const r=spawnSync(process.execPath,[path.join(__dirname,'..','windows','edge-settings.cjs'),'check','--test'],
    {encoding:'utf8',windowsHide:true,env:{...process.env,LOCALAPPDATA:home}})
  assert.equal(r.status,1)
  assert.match(r.stderr,/No supported Edge profiles found/)
  assert.doesNotMatch(r.stderr,/\n\s+at /)
})
