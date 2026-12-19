'use strict'
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process')
const {promisify}=require('node:util'),run=promisify(cp.execFile)
const os=require('node:os')
const {byCode,byName,list,local,upstream}=require('./regions.cjs')
const {createRelay}=require('./relay.cjs')
const {Selection}=require('./gate.cjs')
const {readApi,localProviderApi,localNode,providerRoute}=require('./controller.cjs')
const statusFile=path.join(__dirname,'status.json')
const exe=path.join(__dirname,'PolessPanel.exe')
const expected=new Set(['PolessVPN',...list.map(v=>v.name)])
function checkedSelection(p){
  if(p?.name!=='Poless'||p.type!=='Selector'||!Array.isArray(p.all)||p.all.length!==expected.size||!p.all.every(n=>expected.has(n))||new Set(p.all).size!==expected.size)return ''
  return p.now==='PolessVPN'?'FOLLOW':(byName.get(p.now)||'')
}
async function selected(){
  return checkedSelection(await localProviderApi()('/proxies/Poless'))
}
async function closePrevious(q=localProviderApi()){
  // Restrict to the legacy follow-mode connections belonging to the Poless selector.
  // All gated regional sockets are closed in-process when a choice changes.
  const t=await q('/connections')
  const ids=(t.connections||[]).filter(c=>typeof c?.id==='string'&&/^[A-Fa-f\d-]{32,40}$/.test(c.id)&&
    Array.isArray(c.chains)&&c.chains.includes('Poless')&&c.chains.includes('PolessVPN'))
  for(let i=0;i<ids.length;i+=12)await Promise.all(ids.slice(i,i+12).map(c=>q('/connections/'+c.id,'DELETE').catch(()=>null)))
}
async function panel(code,request){
  if(!byCode.has(code))throw Error('Unsupported region')
  const args=request?['switch',code]:['inspect']
  const r=await run(exe,args,{cwd:__dirname,timeout:14500,windowsHide:true,maxBuffer:16384,encoding:'utf8'})
     .catch(e=>({stdout:e.stdout||'{}'}))
  const data=JSON.parse(r.stdout.replace(/^\uFEFF/,''))
  const safeError=/^[a-zA-Z-]{1,50}$/.test(data.error||'')?data.error:''
  return {current:byCode.has(data.current)?data.current:'',method:data.method||'verify',error:safeError||(!data.current?'client-not-ready':'')}
}
async function locate(n){
  // No account cookies, referrer or credentials are used. Only the two-letter region survives.
  const site=n%2===0?'chatgpt.com':'www.cloudflare.com'
  const args=['-q','--silent','--fail','--max-time','5','--connect-timeout','4','--max-filesize','4096',
    '--noproxy','','--socks5-hostname','127.0.0.1:'+upstream,'https://'+site+'/cdn-cgi/trace']
  try{
    const curl=path.join(process.env.SystemRoot,'System32','curl.exe')
    const r=await run(curl,args,{timeout:6100,windowsHide:true,encoding:'utf8',maxBuffer:6500})
    return r.stdout.match(/^loc=([A-Z]{2})\r?$/m)?.[1]||''
  }catch{return ''}
}
function clientEvents(logs=path.join(process.env.APPDATA,'PolessVPN','PolessVPN','logs')){
  // Do not keep IPs, node tags or log messages. Watch only connection-state changes.
  let previous='',size=-1,stamp=0,missing=false
  return ()=>{
    const now=new Date(),pad=x=>String(x).padStart(2,'0')
    const file=path.join(logs,'app-'+now.getFullYear()+'-'+pad(now.getMonth()+1)+'-'+pad(now.getDate())+'.log')
    let f,buf
    try{
      const stat=fs.statSync(file)
      if(!missing&&previous===file&&stat.size===size&&stamp===stat.mtimeMs)return false
      const oldSize=size,delta=stat.size-oldSize
      const first=!previous&&!missing
      const reset=missing||previous!==file||delta<=0||delta>16384
      previous=file;size=stat.size;stamp=stat.mtimeMs
      missing=false
      if(first)return false
      // Rotation, truncation or a long gap requires a fresh check.
      if(reset)return true
      // Read a small overlap so an event split between writes is seen once.
      const overlap=Math.min(64,oldSize),length=delta+overlap
      f=fs.openSync(file,'r')
      buf=Buffer.alloc(length)
      if(fs.readSync(f,buf,0,length,size-length)!==length)return true
      const events=/core selected outbound changed:|core terminated|core launched pid=|disconnect requested|manual select nodeGroupKey=|restart vpn service to apply new config/g
      // The markers are ASCII. latin1 keeps indices in bytes.
      for(const hit of buf.toString('latin1').matchAll(events))if(hit.index+hit[0].length>overlap)return true
      return false
    }catch{
      const lost=!!previous&&!missing
      missing=true
      return lost
    }finally{buf?.fill(0);if(f!==undefined)fs.closeSync(f)}
  }
}
function publish(info){
  const state={at:new Date().toISOString(),pid:process.pid,local,choices:byCode.size,...info}
  try{
    const tmp=statusFile+'.'+process.pid+'.new'
    fs.writeFileSync(tmp,JSON.stringify(state,null,2)+'\n',{mode:0o600});fs.renameSync(tmp,statusFile)
  }catch{}
}
// Keep the 15 s provider timer as a fallback. On sign-in and connection
// changes, only refresh the managed loopback provider when its state lags.
// Do not change any group, touch the Poless controller or issue a test URL.
function makeRefresh(getApi=localProviderApi,isUp=()=>!!os.networkInterfaces().PolessVPN?.length,now=Date.now){
  const route=providerRoute
  let until=now()+10000, next=0, busy=false, last=0
  return async function refresh(changed=false){
    const time=now()
    if(changed)until=time+10000
    if(time<last)next=0
    last=time
    if(busy||time>=until||time<next)return false
    next=time+900
    busy=true
    try{
      const q=getApi(),data=await q(route)
      const p=localNode(data)
      if(!p)return false
      if((p.type==='Socks5')===isUp())return false
      await q(route,'PUT')
      return true
    }catch{return false}finally{busy=false}
  }
}
function manager(){
  if(process.argv.length!==3||String(process.ppid)!==process.argv[2])throw Error('Require local relay parent')
  const parent=process.ppid
  const update=clientEvents()
  const refresh=makeRefresh()
  let relay
  const gate=new Selection({invalidate(){relay?.invalidate()},stillSelected:async code=>await selected()===code,
    publish,panel,locate,closePrevious})
  relay=createRelay(gate)
  function end(){
    gate.lost();relay.close();process.exit(0)
  }
  let lastSuccess=Date.now()
  async function tick(){
    try{
      const code=await selected()
      if(!code)gate.lost()
      else {
        const changed=update()
        if(changed)gate.clientChange()
        void refresh(changed)
        gate.observe(code)
      }
      lastSuccess=Date.now()
    }catch{if(Date.now()-lastSuccess>2300)gate.lost()}
    setTimeout(tick,gate.target?350:1250)
  }
  relay.server.on('error',()=>{publish({phase:'unavailable',reason:'region-port'});process.exit(4)})
  relay.server.listen({host:'127.0.0.1',port:local,exclusive:true},()=>{
    publish({phase:'idle',reason:'waiting-for-verge'})
    tick()
  })
  process.on('SIGTERM',end)
  setInterval(()=>{
    try{process.kill(parent,0)}catch{end()}
    if(Date.now()-lastSuccess>3000)gate.lost()
  },700)
}
if(require.main===module)manager()
module.exports={panel,locate,checkedSelection,selected,clientEvents,readApi,makeRefresh,localProviderApi,closePrevious}
