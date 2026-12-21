'use strict'
// Optional Windows integration test. A private test core gets copies of public
// databases/rules and a generated profile. No live config/controller is used.
// Both the HTTP provider and the simulated SOCKS server are loopback-only.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const net = require('node:net')
const assert = require('node:assert/strict')
const {randomBytes,createHash} = require('node:crypto')
const {once} = require('node:events')
const {spawn} = require('node:child_process')
const {setTimeout:wait} = require('node:timers/promises')
const {outputs} = require('./prepare-profiles.cjs')
const {makeRefresh} = require('../regions/bridge.cjs')
const {chunk} = require('../regions/relay.cjs')
const dns = require('../windows/dns-probe.cjs')
const loop = '127.0.0.1'
const digest = file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const id = randomBytes(12).toString('hex')
const pipe = '\\\\.\\pipe\\bridge-lab-'+id
const secret = randomBytes(32).toString('hex')
const socks = new Set()
const listeners = []
const seen=[]
let up=false, relay, provider, direct, mixed, edge, resolver, directory, child, failed, apiReady
async function listen(s) {
  s.listen(0,loop)
  await once(s,'listening')
  listeners.push(s)
  return s.address().port
}
async function freePort() {
  const socket = net.createServer()
  const port=await listen(socket)
  await new Promise(resolve=>socket.close(resolve))
  return port
}
const track=c=>{
  socks.add(c)
  c.once('close',()=>socks.delete(c))
  c.on('error',()=>c.destroy())
  c.setTimeout(3500,()=>c.destroy())
}
async function fakeExit(c) {
  track(c)
  const greeting = await chunk(c,2)
  assert.equal(greeting[0],5)
  const methods=await chunk(c,greeting[1])
  assert.ok(methods.includes(0))
  c.write(Buffer.from([5,0]))
  assert.deepEqual([...(await chunk(c,4))],[5,1,0,3])
  const name=(await chunk(c,(await chunk(c,1))[0])).toString()
  const port=(await chunk(c,2)).readUInt16BE()
  assert.equal(port,443)
  assert.ok(['www.google.com','chatgpt.com','claude.ai'].includes(name))
  seen.push(name)
  c.write(Buffer.from([5,0,0,1,127,0,0,1,0,1]))
  const data=(await once(c,'data'))[0].toString()
  assert.ok(data.startsWith('GET /'+id+' '))
  c.end('HTTP/1.1 200 OK\r\nContent-Length: '+id.length+'\r\nConnection: close\r\n\r\n'+id)
}
async function startFixtures(){
  relay=await listen(net.createServer(c=>fakeExit(c).catch(e=>{failed=e;c.destroy()})))
  provider=await listen(http.createServer((req,res)=>{
    if(req.url!=='/nodes.yaml')return res.writeHead(404).end()
    const entry=up?'socks5, server: 127.0.0.1, port: '+relay+', udp: false':'reject'
    res.writeHead(200,{'Content-Type':'application/yaml','Cache-Control':'no-store'})
    res.end('proxies:\n  - {name: PolessVPN, type: '+entry+'}\n')
  }))
  direct=await listen(http.createServer((req,res)=>{
    if(req.url!=='/'+id)return res.writeHead(404).end()
    res.setHeader('Connection','close')
    res.end(id)
  }))
  mixed=await freePort()
  edge=await freePort()
  resolver=await freePort()
  assert.equal(new Set([relay,provider,direct,mixed,edge,resolver]).size,6)
}
function api(route,method='GET'){
  return new Promise((resolve,reject)=>{
    const req=http.request({socketPath:pipe,path:route,method,timeout:2400,agent:false,
      headers:{Authorization:'Bearer '+secret}},res=>{
      let data=''
      res.on('error',reject).on('data',d=>{data+=d}).on('end',()=>{
        if(![200,204].includes(res.statusCode))return reject(Error('lab API '+res.statusCode))
        try{resolve(data?JSON.parse(data):null)}catch(e){reject(e)}
      })
    })
    req.once('timeout',()=>req.destroy(Error('lab request timeout'))).once('error',reject).end()
  })
}
async function until(check,ms=25000){
  const start=performance.now()
  while(performance.now()-start<ms){
    if(failed)throw failed
    if(child?.exitCode!=null)throw Error('test core exited '+child.exitCode)
    if(await check())return Math.round(performance.now()-start)
    await wait(100)
  }
  throw Error('lab deadline: '+String(check).slice(0,95))
}
function probe(port,name){
  // CONNECT alone is not success. Only the mock origin knows the body.
  const host=name?name+':443':loop+':'+direct
  return new Promise(resolve=>{
    let data=''
    const c=net.connect(port,loop)
    track(c)
    c.once('connect',()=>c.write('CONNECT '+host+' HTTP/1.1\r\nHost: '+host+'\r\n\r\n'+
      'GET /'+id+' HTTP/1.1\r\nHost: '+host+'\r\nConnection: close\r\n\r\n'))
    c.on('data',d=>{data+=d;if(data.endsWith(id))c.destroy()})
    c.once('close',()=>resolve({ok:data.endsWith(id),connected:/^HTTP\/1\.[01] 200/.test(data)}))
  })
}
function fixtureFile(home,rel) {
  const file=path.join(home,rel)
  const item=fs.lstatSync(file)
  assert.ok(item.isFile()&&!item.isSymbolicLink()&&item.size>64)
  fs.copyFileSync(file,path.join(directory,rel),fs.constants.COPYFILE_EXCL)
}
async function stop(){
  if(child&&child.exitCode===null&&child.signalCode===null){
    const completed=once(child,'exit')
    child.kill()
    await completed
  }
  child=null
}
async function start(exe,profiles,safe){
  const filename=safe?'LSafeLocal.yaml':'Poless-Clash.yaml'
  const file=path.join(profiles,filename)
  assert.equal(digest(file),outputs[filename])
  const raw=fs.readFileSync(file,'utf8')
  // Local files instead of downloads. Disable OS and public resolvers for the lab.
  const [head,body]=raw.split('\nrule-providers:\n')
  let text=head.replace('127.0.0.1:17898/nodes.yaml',loop+':'+provider+'/nodes.yaml')
    +'\nrule-providers:\n'+body.replace(/^    type: http$/gm,'    type: file')
      .replace(/^    (url|proxy|interval): .+\n/gm,'')
  text=text.replace('127.0.0.1:17953',loop+':'+resolver)
    .replace(/^  default-nameserver:[\s\S]*?(?=^sniffer:)/m,
      "  nameserver: ['rcode://refused']\n  nameserver-policy:\n    'geosite:google': 'rcode://refused'\n")
  assert.ok(!text.includes('https://')&&!text.includes(':17898/'))
  const config=path.join(directory,'lab.yaml')
  fs.writeFileSync(config,'mixed-port: '+mixed+'\nport: '+edge+
    '\nsecret: '+secret+'\nlog-level: silent\n'+text)
  child=spawn(exe,['-d',directory,'-f',config,'-ext-ctl-pipe',pipe],{cwd:directory,windowsHide:true,stdio:'ignore'})
  child.on('error',e=>{failed=e})
  await until(()=>api('/version').then(()=>true,()=>false))
  apiReady=performance.now()
  await until(async()=>(await probe(mixed)).ok&&(await probe(edge)).ok)
  const r=(await api('/rules')).rules
  for(const [type,payload] of [['GeoSite','google'],['RuleSet','ai-core'],['RuleSet','claude-core']])
    assert.ok(r.some(x=>x.type===type&&x.payload===payload&&x.proxy===(safe?'REJECT':'AI')))
  assert.equal(r.at(-1).proxy,safe?'DIRECT':'其他')
  if(!safe){
    assert.equal(r.length,41)
    assert.ok(await dns.tcp('www.google.com',resolver))
    const loaded=(await api('/providers/rules')).providers
    assert.equal(Object.values(loaded).filter(p=>p.vehicleType==='File'&&p.ruleCount>0).length,8)
  }
  console.log('Loopback traffic ready '+Math.round(performance.now()-apiReady)+' ms after API ('+(safe?'standby':'primary')+').')
}
async function main(exe,profiles,cache){
  assert.equal(process.platform,'win32')
  exe=path.resolve(exe)
  assert.equal(digest(exe),'0b4c7353057a78de8a09db445351aadec7d72a4f48adc7d99691f3c5ff74d3da')
  directory=fs.mkdtempSync(path.join(os.tmpdir(),'poless-lab-'))
  try{
    for(const d of ['ruleset','proxy_providers']) fs.mkdirSync(path.join(directory,d))
    for(const f of ['geoip.dat','geosite.dat','ASN.mmdb','country.mmdb']) fixtureFile(cache,f)
    for(const name of ['meta-ai-noncn','loyal-private','loyal-reject','loyal-proxy','loyal-direct','loyal-lancidr','loyal-cncidr','loyal-telegramcidr'])
      fixtureFile(cache,'ruleset/poless-'+name+'.yaml')
    await startFixtures()
    await start(exe,profiles,false)
    const route='/providers/proxies/Poless-Local'
    const refresh=makeRefresh(()=>api,()=>up)
    for(const online of [false,true,false,true]){
      up=online
      const elapsed=await until(async()=>{
        await refresh()
        return (await api(route)).proxies[0]?.type===(up?'Socks5':'Reject')
      },10000)
      for(const port of [edge,mixed]){
        assert.ok((await probe(port)).ok)
        for(const name of ['www.google.com','chatgpt.com','claude.ai']){
          const before=seen.length
          const result=await probe(port,name)
          if(failed)throw failed
          assert.equal(result.ok,up,'mock origin response: '+name)
          assert.equal(seen.length,before+Number(up))
          if(up)assert.equal(seen.at(-1),name)
        }
      }
      console.log('Mock upstream '+(up?'Socks5':'Reject')+' reconciled in '+elapsed+' ms. Both proxies and all three destinations passed.')
    }
    await stop()
    await start(exe,profiles,true)
    assert.equal((await probe(edge,'www.google.com')).ok,false)
    assert.equal((await probe(mixed,'chatgpt.com')).ok,false)
    console.log('Standby rules and loopback handover passed.')
  }finally{
    await stop()
    for(const c of socks)c.destroy()
    for(const s of listeners){s.closeAllConnections?.();if(s.listening)s.close()}
    if(path.dirname(path.resolve(directory))===path.resolve(os.tmpdir())&&/^poless-lab-[\w-]{6}$/.test(path.basename(directory))&&
        !fs.lstatSync(directory).isSymbolicLink())
      fs.rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:200})
  }
}
if(require.main===module){
  if(process.argv[2]!=='--run'||process.argv.length!==6) {
    console.error('Usage: node tools/core-lab.cjs --run <verge-mihomo.exe> <generated profiles> <public asset cache>')
    process.exitCode=2
  } else main(...process.argv.slice(3)).catch(e=>{console.error(e.code||e.message);process.exitCode=1})
}
