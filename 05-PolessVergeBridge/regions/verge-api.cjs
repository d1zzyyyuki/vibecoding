'use strict'
// The only controller transport here is the current installation's Windows pipe.
// A mutation additionally requires a fresh check of the managed profile and URL.
const fs=require('node:fs')
const path=require('node:path')
const http=require('node:http')
const readRoutes=new Set(['/version','/configs','/connections','/proxies','/proxies/Poless','/proxies/AI',
  '/providers/rules','/rules','/providers/proxies','/providers/proxies/Poless-Local'])
const root=()=>path.join(process.env.APPDATA,'io.github.clash-verge-rev.clash-verge-rev')
const read=name=>fs.readFileSync(path.join(root(),name),'utf8')
const single=(s,rx)=>(s.match(rx)||[]).length===1
function localSource(text) {
  const s=text.replace(/\r/g,'')
  const records=s.split(/^- uid: /m).slice(1).filter(x=>x.startsWith('RPolessAI\n'))
  const item=records[0]||''
  return single(s,/^current:/gm)&&/^current: RPolessAI$/m.test(s)&&records.length===1&&
    single(item,/^  type:/gm)&&/^  type: remote$/m.test(item)&&
    single(item,/^  file:/gm)&&/^  file: RPolessAI\.yaml$/m.test(item)&&
    single(item,/^  url:/gm)&&/^  url: (['"]?)http:\/\/127\.0\.0\.1:17898\/poless\.yaml\1$/m.test(item)
}
function localProvider(raw) {
  const text=raw.replace(/\r/g,'')
  if(!single(text,/^proxy-providers:/gm)||!single(text,/^  Poless-Local:/gm))return false
  const block=text.split(/^proxy-providers:\n/m)[1]?.split(/^[^\s#]/m)[0]||''
  const p=block.split(/^  Poless-Local:\n/m)[1]?.split(/^  \S/m)[0]||''
  return single(p,/^    type:/gm)&&/^    type: http$/m.test(p)&&
    single(p,/^    url:/gm)&&/^    url: (['"]?)http:\/\/127\.0\.0\.1:17898\/nodes\.yaml\1$/m.test(p)&&
    single(p,/^    proxy:/gm)&&/^    proxy: DIRECT$/m.test(p)&&
    /^    path: \.\/proxy_providers\/poless-local\.yaml$/m.test(p)&&/^    interval: 15$/m.test(p)
}
function endpoint(text){
  const raw=text.replace(/\r/g,'')
  const pipe=raw.match(/^external-controller-pipe: (['"]?)([^'"\n]+)\1$/m)?.[2]
  const secret=raw.match(/^secret: (['"]?)([a-f0-9]{64})\1$/m)?.[2]
  const prefix='\\\\.\\pipe\\verge-mihomo-sidecar-release-'
  if(!pipe?.startsWith(prefix)||!/^[a-zA-Z0-9_-]{1,128}$/.test(pipe.slice(prefix.length))||!secret||
     !single(raw,/^external-controller-pipe:/gm)||!single(raw,/^secret:/gm)||
     !single(raw,/^external-controller:/gm)||!/^external-controller: (?:''|"")$/m.test(raw))throw Error('unexpected-local-controller')
  return {pipe,secret}
}
function validate(raw,profile) {
  if(!localSource(profile)||!localProvider(raw)||!/^mixed-port: 1789[67]\r?$/m.test(raw)||
    !/^port: 17895\r?$/m.test(raw)||!/^mode: rule\r?$/m.test(raw)||!/^allow-lan: false\r?$/m.test(raw)||
    !/^tun:\r?\n  enable: false\r?$/m.test(raw))throw Error('different-provider')
  return endpoint(raw)
}
function permitted(route,method,managed){
  if(method==='GET')return readRoutes.has(route)
  if(!managed)return false
  if(method==='PUT')return route==='/providers/proxies/Poless-Local'||route==='/proxies/Poless'
  return method==='DELETE'&&/^\/connections\/[a-f\d-]{32,40}$/i.test(route)
}
function connect(managed=false) {
  function current(){
    const raw=read('clash-verge.yaml')
    return managed?validate(raw,read('profiles.yaml')):endpoint(raw)
  }
  const {pipe,secret}=current()
  return async function query(route,method='GET'){
    if(!permitted(route,method,managed))throw Error('unsupported-local-operation')
    if(method!=='GET'){
      const next=current()
      if(next.pipe!==pipe||next.secret!==secret)throw Error('controller-changed')
    }
    const choose=method==='PUT'&&route==='/proxies/Poless'
    return new Promise((resolve,reject)=>{
      const headers={Authorization:'Bearer '+secret}
      if(choose)headers['Content-Type']='application/json'
      const req=http.request({socketPath:pipe,path:route,method,agent:false,timeout:managed?2000:4500,headers},res=>{
        let data=''
        res.setEncoding('utf8').on('data',p=>{
          if(data.length+p.length>16*1024*1024)req.destroy(Error('response-too-large'))
          else data+=p
        }).on('error',()=>reject(Error('local-response-failed'))).on('end',()=>{
          if(![200,204].includes(res.statusCode))return reject(Error('local-request-failed'))
          try{resolve(data?JSON.parse(data):null)}catch{reject(Error('invalid-local-response'))}
        })
      })
      req.once('timeout',()=>req.destroy(Error('timeout'))).once('error',()=>reject(Error('controller-unavailable')))
      req.end(choose?JSON.stringify({name:'PolessVPN'}):undefined)
    })
  }
}
module.exports={localProvider,localSource,endpoint,validate,permitted,connect}
