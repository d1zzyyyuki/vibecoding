'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const net=require('node:net')
const {once}=require('node:events')
const {setImmediate:tick}=require('node:timers/promises')
const {question,fakeReply,tcp}=require('../windows/dns-probe.cjs')
const {createRelay,chunk}=require('../regions/relay.cjs')
const {summary}=require('../windows/edge-google.cjs')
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
