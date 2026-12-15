'use strict'
// Read-only status via the current user's Verge sidecar pipe. Never expose an HTTP controller.
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),net=require('node:net')
const {strict:assert}=require('node:assert')
const {Resolver}=require('node:dns').promises
const base=path.join(process.env.APPDATA,'io.github.clash-verge-rev.clash-verge-rev')
const bridge=path.join(process.env.LOCALAPPDATA,'ClashAIGuard-Poless','Clash-Verge')
const read=name=>fs.readFileSync(path.join(base,name),'utf8')
function regionState(provider,group){
  if(!provider)return null
  const dir=path.join(bridge,'Regions')
  const result={count:provider.proxies?.length||0,phase:'unavailable',ready:false,running:false}
  try{
    const list=JSON.parse(fs.readFileSync(path.join(dir,'catalog.json'),'utf8'))
    const names=new Map(list.map(([code,label])=>[label+' · '+code,code]))
    const target=group.now==='PolessVPN'?'FOLLOW':names.get(group.now)
    const active=JSON.parse(fs.readFileSync(path.join(dir,'status.json'),'utf8'))
    const binding=path.join(dir,'StartRegions.ps1')
    result.startup=read('verge.yaml').split(/\r?\n/).some(l=>l.startsWith('startup_script:')&&l.includes(binding))
    result.extended=read('profiles/sExtPolessAI.js').replace(/\r/g,'')===fs.readFileSync(path.join(dir,'sExtPolessAI.js'),'utf8').replace(/\r/g,'')
    result.complete=result.count===20&&names.size===20&&group.all?.length===21&&group.all.includes('PolessVPN')&&
      [...names.keys()].every(n=>group.all.includes(n)&&provider.proxies.some(p=>p.name===n&&p.type==='Socks5'&&p.udp===false))
    result.selected=target
    result.phase=active.phase
    result.client=active.client
    result.exit=active.exit
    result.reason=active.reason||''
    if(Number.isInteger(active.pid)&&active.pid>0){process.kill(active.pid,0);result.running=true}
    result.ready=!!(result.running&&result.complete&&target&&target===active.selected&&
      (target==='FOLLOW'?active.phase==='following':active.phase==='ready'&&active.client===target&&active.exit===target))
  }catch{}
  return result
}
function api(endpoint){
  const raw=read('clash-verge.yaml')
  const pipe=raw.match(/^external-controller-pipe: ['"]?([^\r\n'"]+)/m)?.[1]
  if(!pipe?.startsWith('\\\\.\\pipe\\verge-mihomo-sidecar-release-')||!/^[\w-]+$/.test(pipe.split('\\').pop()))throw Error('Unexpected sidecar pipe')
  const secret=raw.match(/^secret: ['"]?([a-f0-9]{64})['"]?\s*$/m)?.[1]
  return new Promise((resolve,reject)=>{
    const req=http.get({socketPath:pipe,path:endpoint,headers:secret?{Authorization:'Bearer '+secret}:{},agent:false,timeout:4500},res=>{
      let body=''
      res.setEncoding('utf8').on('data',c=>body+=c).on('error',reject).on('end',()=>{
        if(res.statusCode!==200)return reject(Error('Mihomo '+endpoint+' returned '+res.statusCode))
        try{resolve(JSON.parse(body))}catch{reject(Error('Bad response from '+endpoint))}
      })
    })
    req.on('timeout',()=>req.destroy(new Error('timeout'))).on('error',reject)
  })
}
async function status(){
  const [version,config,proxy,providers,rules,pr]=await Promise.all(['/version','/configs','/proxies','/providers/rules','/rules','/providers/proxies'].map(api))
  const names=['ai-list','loyal-private','loyal-reject','loyal-proxy','loyal-direct','loyal-lancidr','loyal-cncidr','loyal-telegramcidr']
  const counts=Object.fromEntries(names.map(name=>[name,providers.providers[name]?.ruleCount||0]))
  const groups=Object.fromEntries(['AI','其他','DNS','Poless'].map(k=>[k,proxy.proxies[k]?.now]))
  const published=pr.providers['Poless-Local']
  const regional=pr.providers['Poless-Regions']
  const regions=regionState(regional,proxy.proxies.Poless)
  const node=groups.Poless==='PolessVPN'?published?.proxies?.find(p=>p.name==='PolessVPN'):regional?.proxies?.find(p=>p.name===groups.Poless)
  const raw=read('clash-verge.yaml')
  const remote=read('profiles.yaml')
  const local=fs.readFileSync(path.join(bridge,'Poless-Clash.yaml'),'utf8').trim().replace(/\r/g,'')
  const d=new Resolver({timeout:3000,tries:1})
  d.setServers(['127.0.0.1:1053'])
  const fake=await Promise.all(['chatgpt.com','claude.ai','gemini.google.com'].map(async h=>{
    const ips=await d.resolve4(h).catch(()=>[])
    return ips.length>0&&ips.every(ip=>net.isIPv4(ip)&&ip.startsWith('198.19.'))
  }))
  const result={checked:new Date().toISOString(),version:version.version,mode:config.mode,mixedPort:config['mixed-port'],
    allowLan:config['allow-lan'],tun:config.tun?.enable,ipv6:config.ipv6,
    tcpControllerDisabled:/^external-controller: (?:''|"")\s*$/m.test(raw),
    active:/^current: RPolessAI\s*$/m.test(remote)&&remote.includes('http://127.0.0.1:17898/poless.yaml'),
    safe:/^current: LSafeLocal\s*$/m.test(remote)&&raw.includes('RULE-SET,ai-core,REJECT'),
    sameProfile:read('profiles/RPolessAI.yaml').trim().replace(/\r/g,'')===local,groups,ruleCount:rules.rules.length,providers:counts,
    updated:published?.updatedAt,upstream:node?.type,udp:node?.udp,aiDNS:fake.every(Boolean),regions}
  return result
}
module.exports={api,status}
if(require.main===module)status().then(r=>{
  console.log(JSON.stringify(r,null,2))
  assert.equal(r.mode.toLowerCase(),'rule')
  assert.equal(r.mixedPort,17897)
  assert.equal(r.allowLan,false)
  assert.equal(r.tun,false)
  assert.equal(r.ipv6,false)
  assert.ok(r.active&&r.sameProfile&&r.tcpControllerDisabled&&r.aiDNS)
  assert.deepEqual(r.groups,{'AI':'Poless','其他':'Poless','DNS':'其他','Poless':r.regions?r.groups.Poless:'PolessVPN'})
  if(r.regions)assert.ok(r.regions.complete&&r.regions.ready&&r.regions.extended&&r.regions.startup)
  assert.equal(r.ruleCount,37)
  assert.ok(Object.values(r.providers).every(n=>n>0))
  assert.equal(r.upstream?.toLowerCase(),'socks5')
  assert.equal(r.udp,false)
}).catch(e=>{if(!process.argv.includes('--quiet'))console.error(e.message.split('\n')[0].replace(/verge-mihomo-sidecar-release-\S+/g,'<sidecar>'));process.exitCode=1})
