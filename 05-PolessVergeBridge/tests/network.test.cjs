'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const net=require('node:net')
const {once}=require('node:events')
const {setImmediate:tick}=require('node:timers/promises')
const {question,fakeReply,tcp}=require('../windows/dns-probe.cjs')
const {createRelay,chunk}=require('../regions/relay.cjs')
const {Selection}=require('../regions/gate.cjs')
const {summary,dnsEvidence}=require('../windows/edge-google.cjs')
const host='127.0.0.1'
async function listen(t,server){
  server.listen(0,host)
  await once(server,'listening')
  t.after(()=>server.close())
  return server.address().port
}
function answer(q){
  const reply=Buffer.concat([q,Buffer.from([192,12,0,1,0,1,0,0,0,30,0,4,198,19,0,22])])
  reply.writeUInt16BE(0x8180,2)
  reply.writeUInt16BE(1,6)
  return reply
}
test('matching DNS ID, request, complete answers and correct fake range are required',()=>{
  const q=question('www.google.com')
  const a=answer(q)
  assert.ok(fakeReply(q,a))
  for(const pos of [0,1,2,3,4,6,7,14,q.length+3,q.length+5,q.length+11,q.length+12,q.length+13]){
    const b=Buffer.from(a)
    // Flip the TC flag, not the valid recursion-desired bit.
    b[pos]^=pos===2?2:1
    assert.equal(fakeReply(q,b),false,'unexpected acceptance at byte '+pos)
  }
  for(let n=0;n<a.length;n++)assert.equal(fakeReply(q,a.subarray(0,n)),false)
  const many=Buffer.from(a);many.writeUInt16BE(2,6)
  assert.equal(fakeReply(q,many),false)
  for(const invalid of ['a..b','x'.repeat(64)+'.invalid','.bad','bad name'])assert.throws(()=>question(invalid))
})
test('partial TCP frames are reassembled, wrong responses and closed sockets fail',async t=>{
  let valid=true
  const s=net.createServer(c=>{
    c.on('error',()=>c.destroy())
    c.once('data',async b=>{
      const a=answer(b.subarray(2))
      if(!valid)a.writeUInt16BE(0x8185,2)
      const h=Buffer.alloc(2)
      h.writeUInt16BE(a.length)
      c.write(h.subarray(0,1));await tick()
      c.write(h.subarray(1));c.write(a.subarray(0,13));await tick()
      c.end(a.subarray(13))
    })
  })
  const port=await listen(t,s)
  assert.ok(await tcp('example.org',port))
  valid=false
  assert.equal(await tcp('example.org',port),false)
  await new Promise(r=>s.close(r))
  assert.equal(await tcp('example.org',port,250),false)
})
test('short reads cannot satisfy the expected authentication length',async t=>{
  const port=await listen(t,net.createServer(c=>c.end(Buffer.from([5]))))
  const c=net.connect(port,host)
  t.after(()=>c.destroy())
  await assert.rejects(chunk(c,2))
})
async function relayLab(t){
  const connections=new Set()
  const keep=s=>{connections.add(s);s.on('error',()=>s.destroy()).setTimeout(3000,()=>s.destroy());return s}
  let visits=0,generation=1
  const upstream=await listen(t,net.createServer(c=>{
    keep(c)
    visits++
    c.once('data',b=>{
      if(!b.equals(Buffer.from([5,1,0])))return c.destroy()
      c.write(Buffer.from([5,0]))
      c.pipe(c)
    })
  }))
  const relay=createRelay({allows:code=>code==='JP',epoch:()=>generation,pending:()=>false,blocked:()=>true},
    {upstreamPort:upstream})
  relay.server.listen(0,host)
  await once(relay.server,'listening')
  t.after(()=>{for(const c of connections)c.destroy();relay.close()})
  const open=async()=>{
    const c=keep(net.connect(relay.server.address().port,host))
    await once(c,'connect')
    return c
  }
  return {open,relay,visits:()=>visits,reset:()=>{generation++;relay.invalidate()}}
}
function label(code){
  return Buffer.concat([Buffer.from([1,2]),Buffer.from(code),Buffer.from([6]),Buffer.from('region')])
}
test('authenticated loopback route forwards only the approved label, then closes old sockets',async t=>{
  const lab=await relayLab(t)
  const c=await lab.open()
  c.write(Buffer.from([5,2,0,2]))
  assert.deepEqual([...(await chunk(c,2))],[5,2])
  c.write(label('JP'))
  assert.deepEqual([...(await chunk(c,2))],[1,0])
  c.write(Buffer.from('ping'))
  assert.equal((await chunk(c,4)).toString(),'ping')
  assert.equal(lab.visits(),1)
  const end=once(c,'close')
  c.resume()
  lab.reset()
  await end
  assert.equal(lab.relay.count(),0)
})
test('anonymous and unselected regional attempts never reach the upstream',async t=>{
  const lab=await relayLab(t)
  const a=await lab.open()
  a.write(Buffer.from([5,1,0]))
  assert.deepEqual([...(await chunk(a,2))],[5,255])
  a.destroy()
  const b=await lab.open()
  b.write(Buffer.from([5,1,2]))
  assert.deepEqual([...(await chunk(b,2))],[5,2])
  b.write(label('SG'))
  assert.deepEqual([...(await chunk(b,2))],[1,1])
  assert.equal(lab.visits(),0)
})
test('Google browser check classifies DNS evidence by source and exact hostname',()=>{
  const types={HTTP_TRANSACTION_SEND_TUNNEL_HEADERS:1,DNS_TRANSACTION:2,HOST_RESOLVER_MANAGER_JOB:3,HOST_RESOLVER_SYSTEM_TASK:4}
  const tx={type:1,params:{line:'CONNECT www.google.com:443 HTTP/1.1',new_config:{single_proxy:'PROXY 127.0.0.1:17895'},secure_dns_mode:0}}
  const data=events=>({constants:{logEventTypes:types},events:[tx,...events],polledData:{quicInfo:{quic_enabled:false}}})
  const good='<title>Google</title><textarea name="q"></textarea>'
  const clean=summary(data([]),good)
  assert.deepEqual({page:clean.page,tunnel:clean.tunnel,proxied:clean.proxied,googleDnsTransactions:clean.googleDnsTransactions,
    dnsEvidence:clean.dnsEvidence,secureDnsDisabled:clean.secureDnsDisabled,quicDisabled:clean.quicDisabled},
  {page:true,tunnel:true,proxied:true,googleDnsTransactions:0,dnsEvidence:'clean',secureDnsDisabled:true,quicDisabled:true})
  assert.equal(summary(data([]),'<title>Google</title>').page,false)
  assert.equal(summary(data([]),good+'<div id="main-frame-error">').page,false)
  const dns=summary(data([{type:2,params:{hostname:'www.google.com'}}]),good)
  assert.equal(dns.googleDnsTransactions,1);assert.equal(dns.dnsEvidence,'external-dns')
  const inline=summary(data([{type:4,params:{hostname:'www.google.com'}}]),good)
  assert.equal(inline.googleDnsTransactions,0);assert.equal(inline.dnsEvidence,'system-resolver');assert.equal(inline.dnsSystemTasks,1)
  const s={id:712,type:42}
  const job=summary(data([{type:3,source:s,phase:1,params:{host:'https://www.google.com:443'}},
    {type:4,source:s,phase:1},{type:4,source:s,phase:2,params:{address_list:['192.0.2.1']}}]),good)
  assert.equal(job.dnsEvidence,'system-resolver');assert.ok(job.dnsSystemTasks>=1)
  const unrelated=summary(data([{type:3,source:s,params:{host:'https://unrelated.example:443'}},
    {type:4,source:s,phase:1}]),good)
  assert.equal(unrelated.dnsEvidence,'clean')
  const suffix=summary(data([{type:4,params:{hostname:'www.google.com.example'}}]),good)
  assert.equal(suffix.dnsEvidence,'clean');assert.equal(suffix.googleDnsTransactions,0)
  const jobOnly=summary(data([{type:3,params:{host:'www.google.com:443'}}]),good)
  assert.equal(jobOnly.dnsEvidence,'resolver-job')
  assert.equal(summary(data([{type:3,params:{host:''}}]),good).dnsEvidence,'insufficient')
  assert.equal(summary(data([{type:4,source:{id:900,type:42},phase:1}]),good).dnsEvidence,'insufficient')
  const noTypes=summary({constants:{logEventTypes:{HTTP_TRANSACTION_SEND_TUNNEL_HEADERS:1}},events:[tx],
    polledData:{quicInfo:{quic_enabled:false}}},good)
  assert.equal(noTypes.dnsEvidence,'insufficient')
  assert.equal(summary({...data([]),events:[{type:1,params:{line:'GET / HTTP/1.1'}}]},good).tunnel,false)
})
test('DNS evidence pairs same-source begin/end records and rejects unattributed queries',()=>{
  const logEventTypes={HOST_RESOLVER_MANAGER_REQUEST:1,HOST_RESOLVER_SYSTEM_TASK:2,DNS_TRANSACTION:3}
  const source={id:68,type:1}
  const evaluate=events=>dnsEvidence({constants:{logEventTypes},events})
  const start={type:1,phase:1,source,params:{host:'https://unrelated.example:443'}}
  let r=evaluate([start])
  assert.equal(r.evidence,'clean');assert.equal(r.unknown,0)
  r=evaluate([start,{type:1,phase:2,source}])
  assert.equal(r.evidence,'clean');assert.equal(r.unknown,0)
  r=evaluate([{type:3,phase:1,source}])
  assert.equal(r.evidence,'insufficient');assert.ok(r.unknown>=1)
  r=evaluate([{type:3,phase:1,source,params:{hostname:'www.google.com'}},{type:3,phase:2,source}])
  assert.equal(r.evidence,'external-dns');assert.equal(r.unknown,0)
  r=evaluate([{type:3,phase:2,source}])
  assert.equal(r.evidence,'insufficient')
  r=evaluate([{type:1,phase:1,source,params:{host:'https://www.google.com:443'}},{type:2,phase:1,source}])
  assert.equal(r.evidence,'system-resolver');assert.equal(r.dnsTransactions,0)
})
const wait=ms=>new Promise(r=>setTimeout(r,ms))
async function stableLab(t,gate){
  const echo=net.createServer(c=>{
    c.on('error',()=>c.destroy())
    c.once('data',buf=>{
      if(!buf.equals(Buffer.from([5,1,0])))return c.destroy()
      c.write(Buffer.from([5,0]));c.pipe(c)
    })
  })
  echo.listen(0,host);await once(echo,'listening')
  t.after(()=>echo.close())
  const relay=createRelay(gate,{upstreamPort:echo.address().port})
  relay.server.listen(0,host);await once(relay.server,'listening')
  t.after(()=>relay.close())
  const client=net.connect(relay.server.address().port,host)
  t.after(()=>client.destroy())
  await once(client,'connect')
  client.write(Buffer.from([5,1,2]));assert.deepEqual([...(await chunk(client,2))],[5,2])
  client.write(Buffer.concat([Buffer.from([1,2]),Buffer.from('JP'),Buffer.from([6]),Buffer.from('region')]))
  assert.deepEqual([...(await chunk(client,2))],[1,0])
  await wait(10)
  return {relay,client}
}
test('a stable hand-picked region keeps its long connection across renewal cycles',async t=>{
  let now=0,checks=0,clicks=0,relayRef
  const gate=new Selection({now:()=>now,debounce:0,retryDelay:0,confirmEvery:6000,renewLead:2000,
    publish(){},invalidate(){relayRef?.invalidate()},stillSelected:async()=>true,
    panel:async(code,click)=>{if(click)clicks++;return {current:'JP'}},locate:async()=>{checks++;return 'JP'}})
  gate.observe('JP');gate.observe('JP');await tick()
  assert.equal(gate.allows('JP'),true)
  const {relay,client}=await stableLab(t,gate);relayRef=relay
  client.write('ping');assert.equal(String(await chunk(client,4)),'ping')
  for(let step=0;step<14;step++){now+=1000;gate.observe('JP');await wait(15)}
  assert.equal(gate.allows('JP'),true)
  assert.equal(clicks,0)
  assert.ok(checks>=4,'initial plus at least two renewals')
  assert.equal(relay.count(),1)
  client.write('still');assert.equal(String(await chunk(client,5)),'still')
  assert.equal(clicks,0)
})
test('a missed renewal deadline cuts the connection and ignores a late success',async t=>{
  let now=0,checks=0,finish,relayRef
  const gate=new Selection({now:()=>now,debounce:0,retryDelay:0,confirmEvery:6000,renewLead:2000,
    publish(){},invalidate(){relayRef?.invalidate()},stillSelected:async()=>true,
    panel:async()=>({current:'JP'}),locate:async()=>{checks++;return checks===1?'JP':new Promise(r=>{finish=r})}})
  gate.observe('JP');gate.observe('JP');await tick()
  const {relay}=await stableLab(t,gate);relayRef=relay
  for(let step=1;step<=4;step++){now=step*1000;gate.observe('JP');await wait(15)}
  assert.equal(gate.phase,'verifying');assert.equal(relay.count(),1)
  now=6000;gate.observe('JP');await wait(15)
  assert.equal(gate.allows('JP'),false);assert.equal(relay.count(),0);assert.equal(gate.phase,'blocked')
  finish('JP');await wait(20)
  assert.equal(gate.allows('JP'),false);assert.notEqual(gate.phase,'ready')
})
test('a renewal mismatch or a client-change event cuts established region connections',async t=>{
  let now=0,geo='JP',relayRef
  const gate=new Selection({now:()=>now,debounce:0,retryDelay:0,confirmEvery:6000,renewLead:2000,
    publish(){},invalidate(){relayRef?.invalidate()},stillSelected:async()=>true,
    panel:async()=>({current:'JP'}),locate:async()=>geo})
  gate.observe('JP');gate.observe('JP');await tick()
  const first=await stableLab(t,gate);relayRef=first.relay
  geo='SG'
  for(let step=1;step<=4;step++){now=step*1000;gate.observe('JP');await wait(15)}
  await wait(30)
  assert.equal(gate.allows('JP'),false);assert.equal(first.relay.count(),0);assert.equal(gate.phase,'blocked')
  let now2=0,second=null
  const gate2=new Selection({now:()=>now2,debounce:0,retryDelay:0,confirmEvery:6000,renewLead:2000,
    publish(){},invalidate(){second?.relay.invalidate()},stillSelected:async()=>true,
    panel:async()=>({current:'JP'}),locate:async()=>'JP'})
  gate2.observe('JP');gate2.observe('JP');await tick()
  second=await stableLab(t,gate2)
  assert.equal(gate2.allows('JP'),true);assert.equal(second.relay.count(),1)
  gate2.clientChange();await wait(10)
  assert.equal(gate2.allows('JP'),false);assert.equal(second.relay.count(),0)
})

test('a renewal resolving after the deadline but before the next poll cannot keep a session',async t=>{
  let now=0,finish,relayRef
  const gate=new Selection({now:()=>now,debounce:0,retryDelay:0,confirmEvery:6000,renewLead:2000,
    publish(){},invalidate(){relayRef?.invalidate()},stillSelected:async()=>true,
    panel:async()=>({current:'JP'}),locate:async()=>now===0?'JP':new Promise(r=>{finish=r})})
  gate.observe('JP');gate.observe('JP');await tick()
  const {relay}=await stableLab(t,gate);relayRef=relay
  for(const ms of [2000,4000,5900]){now=ms;gate.observe('JP');await tick()}
  assert.equal(gate.phase,'verifying')
  assert.equal(relay.count(),1)
  now=6001;finish('JP');await tick()
  assert.equal(gate.allows('JP'),false)
  assert.equal(relay.count(),0)
})
test('a confirmed different exit revokes established traffic before any retry',async t=>{
  let now=0,relayRef
  const gate=new Selection({now:()=>now,debounce:0,retryDelay:100,confirmEvery:6000,renewLead:2000,
    publish(){},invalidate(){relayRef?.invalidate()},stillSelected:async()=>true,
    panel:async()=>({current:'JP'}),locate:async n=>now===0||n>0?'JP':'SG'})
  gate.observe('JP');gate.observe('JP');await tick()
  const {relay}=await stableLab(t,gate);relayRef=relay
  for(const ms of [2000,4000]){now=ms;gate.observe('JP');await tick()}
  assert.equal(gate.allows('JP'),false)
  assert.equal(relay.count(),0)
})
