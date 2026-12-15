'use strict'
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),cp=require('node:child_process')
const {promisify}=require('node:util'),run=promisify(cp.execFile)
const {byCode,byName,list,local,upstream}=require('./regions.cjs')
const {createRelay}=require('./relay.cjs')
const {Selection}=require('./gate.cjs')
const verge=path.join(process.env.APPDATA,'io.github.clash-verge-rev.clash-verge-rev')
const logs=path.join(process.env.APPDATA,'PolessVPN','PolessVPN','logs')
const statusFile=path.join(__dirname,'status.json')
const exe=path.join(__dirname,'PolessPanel.exe')
const curl=path.join(process.env.SystemRoot,'System32','curl.exe')
const expected=new Set(['PolessVPN',...list.map(v=>v.name)])
function readApi(){
  const raw=fs.readFileSync(path.join(verge,'clash-verge.yaml'),'utf8')
  const pipe=raw.match(/^external-controller-pipe: ['"]?([^\r\n'"]+)/m)?.[1]
  const secret=raw.match(/^secret: ['"]?([a-f0-9]{64})['"]?\s*$/m)?.[1]
  if(!pipe?.startsWith('\\\\.\\pipe\\verge-mihomo-sidecar-release-')||!/^[\w-]+$/.test(pipe.split('\\').pop())||!secret)throw Error('verge-inactive')
  if(!/^mixed-port:\s*17897\s*$/m.test(raw)||!/^mode:\s*rule\s*$/m.test(raw))throw Error('mode')
  return function query(route,method='GET'){
    return new Promise((resolve,reject)=>{
      const req=http.request({socketPath:pipe,path:route,method,agent:false,timeout:1700,headers:{Authorization:'Bearer '+secret}},res=>{
        let data=''
        res.setEncoding('utf8').on('data',p=>{
          if(data.length+p.length>16*1024*1024)req.destroy(Error('unexpected size'));else data+=p
        }).on('error',reject).on('end',()=>{
          if(![200,204].includes(res.statusCode))return reject(Error('local request failed'))
          try{resolve(data?JSON.parse(data):null)}catch{reject(Error('invalid response'))}
        })
      })
      req.once('error',reject);req.once('timeout',()=>req.destroy(Error('timeout')));req.end()
    })
  }
}
function checkedSelection(p){
  if(p?.name!=='Poless'||p.type!=='Selector'||p.all?.length!==expected.size||!p.all.every(n=>expected.has(n))||new Set(p.all).size!==expected.size)return ''
  return p.now==='PolessVPN'?'FOLLOW':(byName.get(p.now)||'')
}
async function selected(){
  const profile=fs.readFileSync(path.join(verge,'profiles.yaml'),'utf8')
  if(!/^current: RPolessAI\s*$/m.test(profile))return ''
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
function clientEvents(){
  // Do not keep IPs, node tags or log messages. Watch only connection-state changes.
  let previous='',size=-1,stamp=0
  return ()=>{
    const now=new Date(),pad=x=>String(x).padStart(2,'0')
    const file=path.join(logs,'app-'+now.getFullYear()+'-'+pad(now.getMonth()+1)+'-'+pad(now.getDate())+'.log')
    let f
    try{
      const stat=fs.statSync(file)
      if(previous===file&&stat.size===size&&stamp===stat.mtimeMs)return false
      const start=previous===file&&size>=0&&stat.size>=size?size:stat.size
      previous=file;size=stat.size;stamp=stat.mtimeMs
      const length=Math.min(16384,size-start)
      if(length<=0)return false
      f=fs.openSync(file,'r')
      const buf=Buffer.alloc(length)
      fs.readSync(f,buf,0,length,size-length)
      const changed=/core selected outbound changed:|core terminated|core launched pid=|disconnect requested|manual select nodeGroupKey=|restart vpn service to apply new config/.test(buf.toString('utf8'))
      buf.fill(0);return changed
    }catch{return false}finally{if(f!==undefined)fs.closeSync(f)}
  }
}
function publish(info){
  const state={at:new Date().toISOString(),pid:process.pid,local,choices:byCode.size,...info}
  try{
    const tmp=statusFile+'.'+process.pid+'.new'
    fs.writeFileSync(tmp,JSON.stringify(state,null,2)+'\n',{mode:0o600});fs.renameSync(tmp,statusFile)
  }catch{}
}
function manager(){
  if(process.argv.length!==3||String(process.ppid)!==process.argv[2])throw Error('Require local relay parent')
  const parent=process.ppid
  const update=clientEvents()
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
        if(update())gate.clientChange()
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
module.exports={panel,locate,checkedSelection,selected,clientEvents,readApi}
