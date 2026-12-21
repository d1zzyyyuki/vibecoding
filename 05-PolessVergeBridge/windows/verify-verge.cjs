'use strict'
// Read-only status via the current user's Verge sidecar pipe. Never expose an HTTP controller.
const fs=require('node:fs'),path=require('node:path')
const {strict:assert}=require('node:assert')
const dns=require('./dns-probe.cjs')
const controller=require(fs.existsSync(path.join(__dirname,'Regions','verge-api.cjs'))
  ?'./Regions/verge-api.cjs':'../regions/verge-api.cjs')
const base=path.join(process.env.APPDATA||'.','io.github.clash-verge-rev.clash-verge-rev')
const bridge=path.join(process.env.LOCALAPPDATA||'.','ClashAIGuard-Poless','Clash-Verge')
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
    result.launcher=/\/ regions managed\b/.test(fs.readFileSync(path.join(bridge,'route-status.txt'),'utf8'))
    result.startup=result.launcher||read('verge.yaml').split(/\r?\n/).some(l=>l.startsWith('startup_script:')&&l.includes(binding))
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
function api(endpoint){return controller.connect()(endpoint)}
function protectedTable(rules) {
  if(!Array.isArray(rules)||rules.at(-1)?.type!=='Match'||rules.at(-1)?.proxy!=='其他'||
     rules.filter(r=>r.type==='Match').length!==1)return false
  const firstDirect=rules.findIndex(r=>r.proxy==='DIRECT')
  const checks=[['GeoSite','google'],['RuleSet','ai-core'],['RuleSet','claude-core'],['RuleSet','ai-auth']]
  return firstDirect>0&&checks.every(([type,payload])=>{
    const n=rules.findIndex(r=>r.type===type&&r.payload===payload)
    return n>=0&&n<firstDirect&&rules[n].proxy==='AI'
  })
}
function protectedDns(raw) {
  const policy=raw.replace(/\r/g,'').split(/^  nameserver-policy:\n/m)[1]?.split(/^[^ ]|^  [^ ]/m)[0]||''
  return ['geosite:google','rule-set:ai-core','rule-set:claude-core','rule-set:ai-auth'].every(name=>{
    const lines=policy.split('    '+name+':\n')
    if(lines.length!==2)return false
    const entries=lines[1].split(/^    [^-]/m)[0].trimEnd().split('\n')
    return entries.length>=1&&entries.every(l=>/^    - https:\/\/(?:1\.1\.1\.1|8\.8\.8\.8)\/dns-query#AI$/.test(l))
  })
}
async function status(){
  const query=controller.connect()
  const [version,config,proxy,providers,rules,pr]=await Promise.all(['/version','/configs','/proxies','/providers/rules','/rules','/providers/proxies'].map(route=>query(route)))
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
  const dnsConfigured=/^  listen: 127\.0\.0\.1:17953\r?$/m.test(raw)
  const active=controller.localSource(remote)
  const managedNode=published?.proxies?.[0]
  const managedProvider=controller.localProvider(raw)&&published?.vehicleType==='HTTP'&&
    published.proxies?.length===1&&managedNode?.name==='PolessVPN'&&
    (managedNode.type==='Reject'||(managedNode.type==='Socks5'&&managedNode.udp===false))
  const probes=active&&dnsConfigured&&/^  enhanced-mode: fake-ip\r?$/m.test(raw)
    ?await dns.probe():{port:dns.port,udp:false,tcp:false}
  const settings=read('verge.yaml')
  const quiet=/^enable_auto_launch: false\r?$/m.test(settings)&&/^enable_silent_start: true\r?$/m.test(settings)&&/^auto_check_update: false\r?$/m.test(settings)
  const protectedGroups=['AI','其他'].every(k=>proxy.proxies[k]?.type==='Selector'&&
    proxy.proxies[k].all?.join(',')==='Poless,REJECT')
  const protectedRules=protectedTable(rules.rules)&&['GEOSITE,google,AI','RULE-SET,ai-core,AI','RULE-SET,claude-core,AI',
    'RULE-SET,loyal-cncidr,DIRECT,no-resolve','MATCH,其他'].every(r=>raw.includes('- '+r+'\n')||raw.includes('- '+r+'\r\n'))
  const result={checked:new Date().toISOString(),version:version.version,mode:config.mode,mixedPort:config['mixed-port'],edgePort:config.port,
    allowLan:config['allow-lan'],tun:config.tun?.enable,ipv6:config.ipv6,
    tcpControllerDisabled:/^external-controller: (?:''|"")\s*$/m.test(raw),
    active,managedProvider,protectedGroups,protectedRules,protectedDns:protectedDns(raw),quiet,
    safe:/^current: LSafeLocal\s*$/m.test(remote)&&raw.includes('RULE-SET,ai-core,REJECT'),
    sameProfile:read('profiles/RPolessAI.yaml').trim().replace(/\r/g,'')===local,groups,ruleCount:rules.rules.length,providers:counts,
    updated:published?.updatedAt,upstream:node?.type,udp:node?.udp,dns:probes,aiDNS:probes.udp&&probes.tcp,regions}
  return result
}
module.exports={api,status,protectedTable,protectedDns}
if(require.main===module)status().then(r=>{
  console.log(JSON.stringify(r,null,2))
  assert.equal(r.mode.toLowerCase(),'rule')
  assert.ok([17896,17897].includes(r.mixedPort))
  assert.equal(r.edgePort,17895)
  assert.equal(r.allowLan,false)
  assert.equal(r.tun,false)
  assert.equal(r.ipv6,false)
  assert.ok(r.active&&r.sameProfile&&r.tcpControllerDisabled&&r.aiDNS)
  assert.deepEqual(r.groups,{'AI':'Poless','其他':'Poless','DNS':'其他','Poless':r.regions?r.groups.Poless:'PolessVPN'})
  if(r.regions)assert.ok(r.regions.complete&&r.regions.ready&&r.regions.extended&&r.regions.startup)
  assert.equal(r.ruleCount,41)
  assert.ok(r.protectedGroups&&r.protectedRules&&r.protectedDns&&r.managedProvider&&r.quiet)
  assert.ok(Object.values(r.providers).every(n=>n>0))
  assert.equal(r.upstream?.toLowerCase(),'socks5')
  assert.equal(r.udp,false)
}).catch(e=>{if(!process.argv.includes('--quiet'))console.error(e.message.split('\n')[0].replace(/verge-mihomo-sidecar-release-\S+/g,'<sidecar>'));process.exitCode=1})
