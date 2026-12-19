'use strict'
// Accept only the narrow, generated Verge layout used by this bridge.
// This is deliberately not a general-purpose YAML parser.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http')
const providerRoute='/providers/proxies/Poless-Local'
const read=name=>fs.readFileSync(path.join(process.env.APPDATA,'io.github.clash-verge-rev.clash-verge-rev',name),'utf8')
function field(text,key){
  const matches=text.split(/\r?\n/).filter(line=>line.startsWith(key+':'))
  if(matches.length!==1)throw Error('missing or duplicate setting')
  const value=matches[0].slice(key.length+1).trim()
  const quoted=value.match(/^(['"])([^'"]*)\1$/)
  return quoted?quoted[2]:value
}
function activeProfile(profile){
  try{
    if(field(profile,'current')!=='RPolessAI')return false
    const items=profile.split(/^- uid: /m).slice(1).filter(s=>/^RPolessAI\r?\n/.test(s))
    return items.length===1&&field(items[0],'  file')==='RPolessAI.yaml'&&
      field(items[0],'  url')==='http://127.0.0.1:17898/poless.yaml'
  }catch{return false}
}
function hasProvider(raw){
  try{
    const lines=raw.split(/\r?\n/)
    const i=lines.indexOf('proxy-providers:'),j=lines.indexOf('  Poless-Local:')
    if(i<0||j<=i||field(raw,'proxy-providers')!==''||field(raw,'  Poless-Local')!=='')return false
    if(lines.slice(i+1,j).some(s=>s.trim()&&!s.startsWith('  ')))return false
    const fields=[]
    for(const line of lines.slice(j+1)){
      if(!line.trim())continue
      if(!line.startsWith('    '))break
      fields.push(line)
    }
    const block=fields.join('\n')
    return field(block,'    type')==='http'&&field(block,'    proxy')==='DIRECT'&&
      field(block,'    url')==='http://127.0.0.1:17898/nodes.yaml'
  }catch{return false}
}
function sidecar(raw){
  const pipe=field(raw,'external-controller-pipe'),secret=field(raw,'secret')
  if(!/^\\\\\.\\pipe\\verge-mihomo-sidecar-release-[\w-]+$/.test(pipe)||!/^[a-f0-9]{64}$/.test(secret))throw Error('sidecar unavailable')
  if(!/^1789[67]$/.test(field(raw,'mixed-port'))||field(raw,'port')!=='17895'||field(raw,'mode')!=='rule'||
    field(raw,'allow-lan')!=='false'||field(raw,'external-controller')!=='')throw Error('unexpected controller configuration')
  return {pipe,secret}
}
function localNode(data){
  if(data?.name!=='Poless-Local'||data.vehicleType!=='HTTP'||!Array.isArray(data.proxies)||data.proxies.length!==1)return null
  const node=data.proxies[0]
  return node?.name==='PolessVPN'&&(node.type==='Reject'||(node.type==='Socks5'&&node.udp===false))?node:null
}
function request({pipe,secret},route,method,body){
  return new Promise((resolve,reject)=>{
    const headers={Authorization:'Bearer '+secret}
    if(body)headers['Content-Type']='application/json'
    const req=http.request({socketPath:pipe,path:route,method,agent:false,timeout:2500,headers},res=>{
      let data=''
      res.setEncoding('utf8').on('data',part=>{
        if(data.length+part.length>16*1024*1024)req.destroy(Error('unexpected size'))
        else data+=part
      }).on('error',reject).on('end',()=>{
        if(![200,204].includes(res.statusCode))return reject(Error('local request failed'))
        try{resolve(data?JSON.parse(data):null)}catch{reject(Error('invalid response'))}
      })
    })
    req.once('error',reject).once('timeout',()=>req.destroy(Error('timeout'))).end(body)
  })
}
function readApi(load=read,send=request){
  const endpoint=sidecar(load('clash-verge.yaml'))
  return route=>send(endpoint,route,'GET')
}
function localProviderApi(load=read,send=request){
  const raw=load('clash-verge.yaml'),endpoint=sidecar(raw)
  const current=()=>activeProfile(load('profiles.yaml'))
  if(!current()||!hasProvider(raw))throw Error('different provider')
  return async function query(route,method='GET'){
    let body
    if(method!=='GET'){
      if(method==='PUT'&&route==='/proxies/Poless')body=JSON.stringify({name:'PolessVPN'})
      else if(!(method==='PUT'&&route===providerRoute)&&
        !(method==='DELETE'&&/^\/connections\/[a-fA-F0-9-]{32,40}$/.test(route)))throw Error('unsupported operation')
      if(!current()||raw!==load('clash-verge.yaml'))throw Error('profile changed')
    }
    return send(endpoint,route,method,body)
  }
}
module.exports={readApi,localProviderApi,providerRoute,localNode,activeProfile,hasProvider,sidecar}
