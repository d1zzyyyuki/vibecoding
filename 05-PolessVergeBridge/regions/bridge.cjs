'use strict'
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process')
const {promisify}=require('node:util'),run=promisify(cp.execFile)
const os=require('node:os')
const {byCode,byName,list,local,upstream}=require('./regions.cjs')
const {createRelay}=require('./relay.cjs')
const {Selection}=require('./gate.cjs')
const controller=require('./verge-api.cjs')
const logs=path.join(process.env.APPDATA||'.','PolessVPN','PolessVPN','logs')
const statusFile=path.join(__dirname,'status.json')
const exe=path.join(__dirname,'PolessPanel.exe')
const curl=path.join(process.env.SystemRoot||'.','System32','curl.exe')
const expected=new Set(['PolessVPN',...list.map(v=>v.name)])
function readApi(){return controller.connect(true)}
function checkedSelection(p){
  if(!Array.isArray(p?.all)||p?.name!=='Poless'||p.type!=='Selector'||p.all?.length!==expected.size||!p.all.every(n=>expected.has(n))||new Set(p.all).size!==expected.size)return ''
  return p.now==='PolessVPN'?'FOLLOW':(byName.get(p.now)||'')
}
function localNode(p){
  if(p?.name!=='Poless-Local'||p.vehicleType!=='HTTP'||p.proxies?.length!==1)return ''
  const n=p.proxies[0]
  if(n?.name!=='PolessVPN')return ''
  if(n.type==='Reject')return 'Reject'
  if(n.type==='Socks5'&&n.udp===false)return 'Socks5'
  return ''
}
async function selected(){
  return checkedSelection(await readApi()('/proxies/Poless'))
}
async function closePrevious(){
  // Restrict to the legacy follow-mode connections belonging to the Poless selector.
  // All gated regional sockets are closed in-process when a choice changes.
  const q=readApi(),t=await q('/connections')
  const ids=(t.connections||[]).filter(c=>/^[A-Fa-f\d-]{32,40}$/.test(c.id)&&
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
    const r=await run(curl,args,{timeout:6100,windowsHide:true,encoding:'utf8',maxBuffer:6500})
    return r.stdout.match(/^loc=([A-Z]{2})\r?$/m)?.[1]||''
  }catch{return ''}
}
function clientEvents(logsDir=logs,opts={}){
  // Do not keep IPs, node tags or log messages. Watch only connection-state changes.
  // Read new bytes in bounded chunks, keep the exact byte offset and the whole
  // unterminated line. A gap, rotation, truncation or backlog is reported so
  // the caller can withdraw an old region approval and verify it again.
  const pattern=/core selected outbound changed:|core terminated|core launched pid=|disconnect requested|manual select nodeGroupKey=|restart vpn service to apply new config/
  const budget=opts.budget||262144
  const maxCarry=opts.maxCarry||1048576
  const clock=opts.now||Date.now
  let previous='',offset=0,carry='',seen=false,tail='',identity=''
  function digest(fd,at){
    const start=Math.max(0,at-64),len=at-start
    if(len<=0)return ''
    const b=Buffer.alloc(len)
    let got=0
    while(got<len){
      const n=fs.readSync(fd,b,got,len-got,start+got)
      if(n<=0)break
      got+=n
    }
    // Small self-contained digest: no logging of the watched bytes.
    let a=0x811c9dc5,d=0x9e3779b9
    for(let i=0;i<got;i++){
      a=Math.imul(a^b[i],0x01000193)>>>0
      d=(Math.imul(d^b[i],0x85ebca6b)+i)>>>0
    }
    return a.toString(16)+':'+d.toString(16)+':'+got
  }
  return ()=>{
    let f
    const result={changed:false,gap:false,backlog:false}
    try{
      const now=new Date(clock()),pad=x=>String(x).padStart(2,'0')
      const file=path.join(logsDir,'app-'+now.getFullYear()+'-'+pad(now.getMonth()+1)+'-'+pad(now.getDate())+'.log')
      const stat=fs.statSync(file)
      const id=(stat.ino||0)+':'+(stat.birthtimeMs||0)
      if(previous!==file){if(previous!=='')result.gap=true;previous=file;offset=0;carry='';tail='';identity=id}
      else if(identity&&id!=='0:0'&&identity!==id){result.gap=true;offset=0;carry='';tail=''}
      if(stat.size<offset){result.gap=true;offset=0;carry='';tail=''}
      if(offset>0&&tail){
        f=fs.openSync(file,'r')
        if(digest(f,offset)!==tail){result.gap=true;offset=0;carry='';tail=''}
      }
      if(stat.size>offset){
        const take=Math.min(stat.size-offset,budget)
        const buf=Buffer.alloc(take)
        if(f===undefined)f=fs.openSync(file,'r')
        let got=0
        while(got<take){
          const n=fs.readSync(f,buf,got,take-got,offset+got)
          if(n<=0)break
          got+=n
        }
        offset+=got
        const text=carry+buf.toString('utf8',0,got)
        const end=text.lastIndexOf('\n')
        let complete=''
        if(end>=0){complete=text.slice(0,end+1);carry=text.slice(end+1)}else carry=text
        if(carry.length>maxCarry){carry='';result.gap=true}
        if(complete&&pattern.test(complete))result.changed=true
        if(offset<stat.size)result.backlog=true
        tail=digest(f,offset)
      }
      identity=id
      seen=true
      return result
    }catch{
      // Once a stream was readable, losing it is uncertainty. A missing log
      // at startup is only "nothing observed yet".
      result.gap=seen
      return result
    }finally{if(f!==undefined)fs.closeSync(f)}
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
function localProviderApi(){return readApi()}
function tunnelUp(){
  return Object.entries(os.networkInterfaces()).some(([name,ips])=>
    name.toLowerCase()==='polessvpn' && ips?.some(ip=>!ip.internal))
}
function makeRefresh(getApi=localProviderApi,isUp=tunnelUp,now=()=>performance.now()){
  const route='/providers/proxies/Poless-Local'
  // The client may rotate its log, and the tunnel can appear before its SOCKS
  // socket. Continue reconciling after boot even without a log event.
  let until=now()+10000, next=0, busy=false, previous, lastPut=-Infinity
  return async function refresh(changed=false){
    const time=now()
    let up
    try{up=isUp()}catch{return false}
    if(typeof up!=='boolean')return false
    if(changed||previous!==up){
      until=time+10000
      next=time
      previous=up
    }
    if(busy||time<next)return false
    next=time+(time<until?800:3500)
    busy=true
    try{
      const q=getApi(),data=await q(route)
      const kind=localNode(data)
      if(!kind)return false
      if((kind==='Socks5')===up||isUp()!==up||time-lastPut<750)return false
      lastPut=time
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
  let lastSuccess=Date.now(), hadTunnel, wasUncertain=false, uncertainAt=0
  async function tick(){
    try{
      const up=tunnelUp()
      const ev=update()
      const uncertain=ev.gap||ev.backlog
      const changed=ev.changed||(hadTunnel!==undefined&&up!==hadTunnel)
      hadTunnel=up
      // A gap, rotation, truncation or backlog withdraws the old approval.
      // While it stays unconfirmable, re-verify at a bounded interval instead
      // of either keeping the approval or spinning on every tick.
      const now=Date.now()
      if(changed||(uncertain&&(!wasUncertain||now-uncertainAt>=5000))){
        if(uncertain){uncertainAt=now;wasUncertain=true}
        gate.clientChange()
      } else if(!uncertain)wasUncertain=false
      // A provider that has not initialized may also make selected() fail.
      // The refresh path has its own active-profile and URL checks.
      void refresh(changed||uncertain)
      const code=await selected()
      if(!code)gate.lost()
      else {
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
module.exports={panel,locate,checkedSelection,localNode,selected,clientEvents,readApi,makeRefresh,localProviderApi,tunnelUp}
