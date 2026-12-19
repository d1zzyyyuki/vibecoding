'use strict'
// Fixtures only. The TCP pair below uses the OS-assigned loopback port.
const test=require('node:test'),assert=require('node:assert/strict')
const net=require('node:net'),{once}=require('node:events')
const {list,marker}=require('../regions/regions.cjs')
const {sidecar,hasProvider,activeProfile,localProviderApi,providerRoute}=require('../regions/controller.cjs')
const {checkedSelection,makeRefresh,closePrevious,clientEvents}=require('../regions/bridge.cjs')
const {follow}=require('../windows/Follow.cjs')
const {chunk,createRelay}=require('../regions/relay.cjs')
const profile=['current: RPolessAI','items:','- uid: RPolessAI','  file: RPolessAI.yaml',
  '  url: http://127.0.0.1:17898/poless.yaml'].join('\n')
const config=['mode: rule','mixed-port: 17896','port: 17895','allow-lan: false',"external-controller: ''",
  'external-controller-pipe: \\\\.\\pipe\\verge-mihomo-sidecar-release-fixture','secret: '+'a'.repeat(64),
  'proxy-providers:','  Poless-Local:','    type: http','    proxy: DIRECT',
  "    url: 'http://127.0.0.1:17898/nodes.yaml'"].join('\n')
const selector=()=>({name:'Poless',type:'Selector',now:'PolessVPN',all:['PolessVPN',...list.map(p=>p.name)]})
const provider=(type='Socks5')=>({name:'Poless-Local',vehicleType:'HTTP',proxies:[{name:'PolessVPN',type,udp:false}]})

test('controller requires a single local rule configuration with the expected ports and pipe',()=>{
  for(const port of [17896,17897])assert.ok(sidecar(config.replace('17896',String(port)).replaceAll('\n','\r\n')).pipe)
  for(const raw of [config.replace('17896','17895'),config.replace('17895','17897'),config.replace('mode: rule','mode: global'),
    config.replace('false','true'),config.replace("''",'127.0.0.1:1'),config.replace('secret: ','other: '),
    config.replace('release-fixture','release-fixture\\extra'),config+'\nport: 17895',config+'\nsecret: test'])assert.throws(()=>sidecar(raw))
})
test('provider and profile URLs must belong to the correct item, without duplicates',()=>{
  assert.ok(hasProvider(config))
  assert.ok(activeProfile(profile))
  for(const raw of [profile.replace('current: RPolessAI','current: LSafeLocal'),profile.replace('  url:','- uid: Other\n  url:'),
    profile+'\ncurrent: RPolessAI',profile.replace('17898','17900')])assert.equal(activeProfile(raw),false)
  for(const raw of [config.replace('proxy-providers:','rule-providers:'),config.replace('    url:', '  Other:\n    url:'),
    config.replace('DIRECT','AI'),config.replace('nodes.yaml','nodes.yaml?other'),config+'\n    url: ignored'])assert.equal(hasProvider(raw),false)
})
test('controller blocks unexpected writes and rechecks the active profile before PUT',async()=>{
  const files={'profiles.yaml':profile,'clash-verge.yaml':config},seen=[]
  const q=localProviderApi(name=>files[name],async(_,route,method,body)=>seen.push([route,method,body]))
  await q('/proxies/Poless','PUT')
  assert.deepEqual(seen,[['/proxies/Poless','PUT','{"name":"PolessVPN"}']])
  await assert.rejects(q('/proxies/AI','PUT'))
  await assert.rejects(q('/connections','DELETE'))
  files['profiles.yaml']=profile.replace('current: RPolessAI','current: Other')
  await assert.rejects(q(providerRoute,'PUT'))
  files['profiles.yaml']=profile;files['clash-verge.yaml']=config.replace('17896','17897')
  await assert.rejects(q(providerRoute,'PUT'))
  assert.equal(seen.length,1)
})
test('only the complete Poless selector is eligible',()=>{
  const good=selector()
  assert.equal(checkedSelection(good),'FOLLOW')
  for(const item of list)assert.equal(checkedSelection({...good,now:item.name}),item.code)
  const duplicate=[...good.all];duplicate[1]=duplicate[2]
  for(const item of [{name:'different'},{type:'URLTest'},{now:'missing'},{all:duplicate},{all:{length:21}},{all:[]}])
    assert.equal(checkedSelection({...good,...item}),'')
})
test('client changes survive split writes, log rotation and temporary unavailability',t=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-log-'))
  const now=new Date(),pad=n=>String(n).padStart(2,'0')
  const file=path.join(temp,'app-'+now.getFullYear()+'-'+pad(now.getMonth()+1)+'-'+pad(now.getDate())+'.log')
  t.after(()=>{if(fs.existsSync(file))fs.unlinkSync(file);fs.rmdirSync(temp)})
  const changed=clientEvents(temp)
  fs.writeFileSync(file,'core terminated\n')
  assert.equal(changed(),false)
  fs.appendFileSync(file,'测试 core selected out')
  assert.equal(changed(),false)
  fs.appendFileSync(file,'bound changed:')
  assert.equal(changed(),true)
  fs.appendFileSync(file,' status\n')
  assert.equal(changed(),false)
  fs.writeFileSync(file,'short\n')
  assert.equal(changed(),true)
  fs.unlinkSync(file)
  assert.equal(changed(),true);assert.equal(changed(),false)
  fs.writeFileSync(file,'new\n')
  assert.equal(changed(),true);assert.equal(changed(),false)
})
test('refresh reconciles Reject and Socks5 only in the startup or reconnect window',async()=>{
  let now=0,online=true,entry=provider('Reject'),gets=0,puts=0
  const q=async(route,method='GET')=>{
    assert.equal(route,providerRoute)
    if(method==='GET'){gets++;return entry}
    assert.equal(method,'PUT');puts++
  }
  const refresh=makeRefresh(()=>q,()=>online,()=>now)
  assert.equal(await refresh(),true)
  now=899;assert.equal(await refresh(),false);assert.equal(gets,1)
  now=900;entry=provider();assert.equal(await refresh(),false)
  now=10000;online=false;assert.equal(await refresh(),false);assert.equal(gets,2)
  assert.equal(await refresh(true),true)
  now+=901;entry=provider('Reject');assert.equal(await refresh(),false)
  assert.equal(puts,2)
})
test('refresh survives a wall-clock rollback inside the reconnect window',async()=>{
  let now=10000,gets=0,puts=0
  const q=async(_,method='GET')=>{if(method==='GET'){gets++;return provider('Reject')}puts++}
  const refresh=makeRefresh(()=>q,()=>true,()=>now)
  assert.equal(await refresh(),true)
  now=0
  assert.equal(await refresh(true),true)
  assert.equal(gets,2);assert.equal(puts,2)
})
test('overlapping refreshes coalesce, errors recover, unexpected providers are never changed',async()=>{
  let now=0,finish,reads=0,changes=0
  const q=async(_,method='GET')=>{
    if(method!=='GET'){changes++;return}
    if(++reads===1)return new Promise(resolve=>{finish=resolve})
    if(reads===2)throw Error('offline fixture')
    return provider('Reject')
  }
  const refresh=makeRefresh(()=>q,()=>true,()=>now)
  const pending=refresh()
  now+=1000;assert.equal(await refresh(true),false);assert.equal(reads,1)
  finish(provider());await pending
  assert.equal(await refresh(),false)
  now+=1000;assert.equal(await refresh(),true);assert.equal(changes,1)
  for(const data of [null,{...provider(),name:'foreign'},{...provider(),vehicleType:'File'},provider('Direct'),
    {...provider(),proxies:[]},{...provider(),proxies:[{name:'PolessVPN',type:'Socks5',udp:true}]}]){
    const action=makeRefresh(()=>async(_,method)=>{if(method)changes++;return data},()=>false)
    assert.equal(await action(),false)
  }
  assert.equal(changes,1)
})
test('cleanup only touches connections carrying both follow group names',async()=>{
  const ids=[],good='a'.repeat(32)
  const connections=[{id:good,chains:['AI','Poless','PolessVPN']},{id:'b'.repeat(32),chains:['Poless']},
    {id:'c'.repeat(32),chains:['PolessVPN']},{id:'invalid',chains:['Poless','PolessVPN']},null]
  await closePrevious(async(route,method)=>method==='DELETE'?ids.push(route):{connections})
  assert.deepEqual(ids,['/connections/'+good])
})
function model(){
  const main=selector();main.now=list[0].name
  const ai={name:'AI',type:'Selector',now:'Poless'},entry=provider()
  const runtime={mode:'rule',port:17895,'mixed-port':17897,'allow-lan':false,tun:{enable:false}}
  const writes=[]
  const q=async(route,method='GET')=>{
    if(method==='PUT'){
      writes.push(route)
      if(route==='/proxies/Poless')main.now='PolessVPN'
      return
    }
    return structuredClone({'/proxies/Poless':main,'/proxies/AI':ai,'/configs':runtime,[providerRoute]:entry}[route])
  }
  return {main,ai,entry,runtime,writes,q}
}
test('follow checks are read-only and never unlock a rejected AI group',async()=>{
  const m=model()
  assert.equal(await follow(false,m.q),'regional')
  m.ai.now='REJECT'
  assert.equal(await follow(true,m.q),'preserved')
  m.ai.now='Poless';m.entry.name='foreign'
  await assert.rejects(follow(true,m.q))
  assert.deepEqual(m.writes,[])
})
test('explicit follow changes just the selector and provider, with an offline result on Reject',async()=>{
  const m=model()
  assert.equal(await follow(true,m.q),'ready')
  assert.deepEqual(m.writes,['/proxies/Poless',providerRoute])
  m.entry.proxies[0].type='Reject'
  assert.equal(await follow(true,m.q),'offline')
  assert.deepEqual(m.writes,['/proxies/Poless',providerRoute,providerRoute])
})
test('follow preserves an intervening user selection',async()=>{
  const m=model()
  let seen=0
  const q=async(route,method)=>{
    if(route==='/proxies/Poless'&&++seen===2)m.main.now=list[1].name
    return m.q(route,method)
  }
  assert.equal(await follow(true,q),'preserved')
  assert.deepEqual(m.writes,[])
})
async function listen(server){
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  return server.address().port
}
async function relayFixture(t){
  let allowed=true,epoch=1,count=0
  const sockets=new Set()
  const upstream=net.createServer(s=>{
    count++;sockets.add(s);s.on('error',()=>s.destroy())
    chunk(s,3).then(hello=>{
      if(!hello.equals(Buffer.from([5,1,0])))return s.destroy()
      s.write(Buffer.from([5,0]));s.pipe(s)
    }).catch(()=>s.destroy())
  })
  const gate={allows:code=>allowed&&code==='JP',pending:()=>false,blocked:()=>true,epoch:()=>epoch}
  const r=createRelay(gate,{upstreamPort:await listen(upstream)})
  t.after(()=>{r.close();for(const s of sockets)s.destroy();upstream.close()})
  const port=await listen(r.server)
  const client=net.connect(port,'127.0.0.1')
  sockets.add(client);client.on('error',()=>client.destroy())
  await once(client,'connect')
  client.write(Buffer.from([5,1,2]))
  assert.deepEqual(await chunk(client,2),Buffer.from([5,2]))
  const login=code=>client.write(Buffer.concat([Buffer.from([1,2]),Buffer.from(code),Buffer.from([marker.length]),Buffer.from(marker)]))
  return {r,client,login,invalidate(){allowed=false;epoch++;r.invalidate()},get count(){return count}}
}
test('a loopback relay forwards confirmed TCP data and closes on invalidation',{timeout:6000},async t=>{
  const f=await relayFixture(t)
  f.login('JP')
  assert.deepEqual(await chunk(f.client,2),Buffer.from([1,0]))
  f.client.write('test');assert.equal((await chunk(f.client,4)).toString(),'test')
  assert.equal(f.count,1)
  const closed=once(f.client,'close')
  f.invalidate();await closed
  assert.equal(f.r.count(),0)
})
test('invalidation also retires incomplete handshakes',{timeout:6000},async t=>{
  const f=await relayFixture(t)
  assert.equal(f.r.count(),1)
  f.invalidate()
  assert.equal(f.r.count(),0);assert.equal(f.count,0)
})
test('a probe for a different region cannot open the upstream socket',{timeout:6000},async t=>{
  const f=await relayFixture(t)
  f.login('SG')
  assert.deepEqual(await chunk(f.client,2),Buffer.from([1,1]))
  assert.equal(f.count,0)
})
