'use strict'
// Opt-in browser smoke test. No access to saved tabs, extensions or cookies.
// Use only known network fields, with no CLI proxy or DNS overrides.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {promisify}=require('node:util')
const run=promisify(require('node:child_process').execFile)
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'))
const targetHost='www.google.com'
const jobTypes=new Set(['HOST_RESOLVER_MANAGER_JOB','HOST_RESOLVER_MANAGER_REQUEST'])
function hostOf(value){
  if(typeof value!=='string')return ''
  let s=value.trim().toLowerCase()
  if(!s)return ''
  s=s.replace(/^[a-z][a-z0-9+.-]*:\/\//,'')
  if(s.includes('@'))s=s.slice(s.lastIndexOf('@')+1)
  if(s[0]==='['){
    const end=s.indexOf(']');if(end<0)return ''
    s=s.slice(0,end+1)
  }else{
    const cut=Math.min(...[s.indexOf('/'),s.indexOf('?'),s.indexOf('#')].filter(i=>i>=0).concat([s.length]))
    s=s.slice(0,cut)
    const colon=s.lastIndexOf(':')
    if(colon>=0&&s.indexOf(':')===colon)s=s.slice(0,colon)
  }
  return s.replace(/\.$/,'')
}
function eventHost(params){
  if(!params||typeof params!=='object')return ''
  for(const key of ['hostname','qname','host']){
    const host=hostOf(params[key]);if(host)return host
  }
  return ''
}
function dnsEvidence(data,target=targetHost){
  const map=data?.constants?.logEventTypes||{}
  const types=new Map(Object.entries(map).map(([name,id])=>[id,name]))
  const knownNames=new Set(Object.keys(map))
  const events=Array.isArray(data?.events)?data.events:[]
  const recognized=['HOST_RESOLVER_MANAGER_JOB','HOST_RESOLVER_MANAGER_REQUEST','HOST_RESOLVER_SYSTEM_TASK','DNS_TRANSACTION']
    .some(name=>knownNames.has(name))
  const jobHosts=new Map()
  const beginHosts=new Map()
  for(const ev of events){
    const name=types.get(ev?.type)||''
    const isBegin=ev?.phase===undefined||ev?.phase===1
    const host=eventHost(ev.params)
    if(!isBegin||!host||ev?.source?.id===undefined)continue
    const key=name+'|'+ev.source.id
    if(!beginHosts.has(key))beginHosts.set(key,host)
    if(jobTypes.has(name)&&!jobHosts.has(ev.source.id))jobHosts.set(ev.source.id,host)
  }
  function hostFor(ev,name){
    const direct=eventHost(ev.params)
    if(direct)return direct
    const sid=ev?.source?.id
    if(sid===undefined)return ''
    const paired=beginHosts.get(name+'|'+sid)||''
    if(paired)return paired
    return jobTypes.has(name)||name==='HOST_RESOLVER_SYSTEM_TASK'||/^DNS_TRANSACTION(?:_|$)/.test(name)
      ?jobHosts.get(sid)||'':''
  }
  let dnsTransactions=0,systemTasks=0,resolverJobs=0,unknown=0
  for(const ev of events){
    const name=types.get(ev?.type)||''
    if(jobTypes.has(name)){
      const host=hostFor(ev,name)
      if(!host)unknown++
      else if(host===target)resolverJobs++
      continue
    }
    if(name==='HOST_RESOLVER_SYSTEM_TASK'){
      const host=hostFor(ev,name)
      if(!host)unknown++
      else if(host===target)systemTasks++
      continue
    }
    if(/^DNS_TRANSACTION(?:_|$)/.test(name)){
      const host=hostFor(ev,name)
      if(host){if(host===target)dnsTransactions++}
      else if(name==='DNS_TRANSACTION')unknown++
    }
  }
  let evidence='clean'
  if(dnsTransactions>0)evidence='external-dns'
  else if(systemTasks>0)evidence='system-resolver'
  else if(resolverJobs>0)evidence='resolver-job'
  else if(unknown>0||!recognized)evidence='insufficient'
  return {evidence,dnsTransactions,systemTasks,resolverJobs,unknown}
}
function summary(data,dom){
  const types=new Map(Object.entries(data.constants.logEventTypes).map(([k,v])=>[v,k]))
  const e=data.events.filter(x=>x.params)
  const dns=dnsEvidence(data,targetHost)
  const modes=[...new Set(e.map(x=>x.params.secure_dns_mode).filter(n=>n!==undefined))]
  const quic=[...new Set([data.polledData].flat().map(x=>x?.quicInfo?.quic_enabled).filter(n=>typeof n==='boolean'))]
  const proxied=e.some(({params:p})=>String(p.new_config?.single_proxy||'').includes('127.0.0.1:17895'))
  const tunnel=e.some(x=>types.get(x.type)==='HTTP_TRANSACTION_SEND_TUNNEL_HEADERS'&&
    /CONNECT www\.google\.com:443\b/i.test(JSON.stringify(x.params)))
  const page=/<title[^>]*>\s*Google\s*<\/title>/i.test(dom)&&
    /<(?:textarea|input)\b[^>]*\bname="q"/i.test(dom)&&!/id="main-frame-error"/i.test(dom)
  return {page,tunnel,proxied,googleDnsTransactions:dns.dnsTransactions,dnsEvidence:dns.evidence,
    dnsSystemTasks:dns.systemTasks,dnsResolverJobs:dns.resolverJobs,dnsUnknownEvents:dns.unknown,
    secureDnsDisabled:modes.length===1&&modes[0]===0,quicDisabled:quic.length===1&&quic[0]===false}
}
async function check(name,data,exe){
  const settings=read(path.join(data,'Local State'))
  const profile=read(path.join(data,name,'Preferences'))
  const {mode,server,bypass_list}=profile.proxy||{}
  const experiments=(settings.browser?.enabled_labs_experiments||[]).filter(x=>x.startsWith('enable-quic@'))
  if(mode!=='fixed_servers'||server!=='http://127.0.0.1:17895'||bypass_list!=='localhost;127.0.0.1;[::1]'||
     profile.webrtc?.ip_handling_policy!=='disable_non_proxied_udp'||settings.dns_over_https?.mode!=='off'||
     profile.net?.network_prediction_options!==2||experiments.length!==1||experiments[0]!=='enable-quic@2')
    throw Error('profile-not-protected')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'poless-google-'))
  try{
    fs.mkdirSync(path.join(dir,name))
    fs.writeFileSync(path.join(dir,'Local State'),JSON.stringify({dns_over_https:{mode:'off'},browser:{enabled_labs_experiments:experiments}}))
    fs.writeFileSync(path.join(dir,name,'Preferences'),JSON.stringify({proxy:{mode,server,bypass_list},
      webrtc:{ip_handling_policy:profile.webrtc.ip_handling_policy},net:{network_prediction_options:profile.net.network_prediction_options}}))
    const log=path.join(dir,'net.json')
    const {stdout}=await run(exe,['--headless=new','--no-first-run','--no-default-browser-check',
      '--disable-background-networking','--user-data-dir='+dir,'--profile-directory='+name,'--log-net-log='+log,
      '--dump-dom','--timeout=16000','https://www.google.com/?hl=en'],{windowsHide:true,timeout:34000,maxBuffer:5*1024*1024})
    const result=summary(read(log),stdout)
    console.log(JSON.stringify({profile:name,...result}))
    return result.page&&result.tunnel&&result.proxied&&result.dnsEvidence==='clean'&&result.secureDnsDisabled&&result.quicDisabled
  }finally{
    if(path.dirname(path.resolve(dir))===path.resolve(os.tmpdir())&&/^poless-google-[\w-]{6}$/.test(path.basename(dir))&&
       !fs.lstatSync(dir).isSymbolicLink())fs.rmSync(dir,{recursive:true,force:true,maxRetries:14,retryDelay:250})
  }
}
async function main(){
  if(process.argv.length!==3||process.argv[2]!=='--run'||process.platform!=='win32'){
    console.error('Optional online check: node windows/edge-google.cjs --run')
    process.exitCode=2
    return
  }
  const {status}=require('./verify-verge.cjs')
  const s=await status()
  if(!s.active||s.mode!=='rule'||s.edgePort!==17895||s.allowLan||s.tun||!s.tcpControllerDisabled||
    !s.managedProvider||!s.protectedGroups||!s.protectedRules||!s.protectedDns||!s.aiDNS||!s.sameProfile||
    s.upstream!=='Socks5'||s.groups.AI!=='Poless'||s.regions&&!s.regions.ready)throw Error('not-ready')
  const data=path.join(process.env.LOCALAPPDATA,'Microsoft','Edge','User Data')
  const exe=path.join(process.env['ProgramFiles(x86)'],'Microsoft','Edge','Application','msedge.exe')
  const names=fs.readdirSync(data).filter(s=>/^(?:Default|Profile [1-9]\d*)$/.test(s)&&
    fs.existsSync(path.join(data,s,'Preferences'))).sort()
  if(!names.length)throw Error('no-profile')
  for(const name of names)if(!await check(name,data,exe))process.exitCode=1
}
module.exports={summary,dnsEvidence}
if(require.main===module&&!process.env.NODE_TEST_CONTEXT)main().catch(e=>{
  console.error('Edge Google check incomplete. Check the current profile, browser policy and PolessVPN connection.')
  process.exitCode=1
})
