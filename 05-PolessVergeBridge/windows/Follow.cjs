'use strict'
// Manual recovery. No profile change, region click, VPN connection or AI override.
// Read-only by default. --apply is the only mode that switches back to follow
// and refreshes the local provider.
const fs=require('node:fs'),path=require('node:path')
const {localProviderApi,checkedSelection}=require(fs.existsSync(path.join(__dirname,'Regions','bridge.cjs'))
  ?'./Regions/bridge.cjs':'../regions/bridge.cjs')
const route='/providers/proxies/Poless-Local'
const usage='node Follow.cjs [--check | --apply]  (no argument = --check)'
function oneProvider(p){
  return p?.name==='Poless-Local'&&p.vehicleType==='HTTP'&&p.proxies?.length===1&&
    p.proxies[0].name==='PolessVPN'&&['Reject','Socks5'].includes(p.proxies[0].type)
}
function singleFollow(s){
  return s?.name==='Poless'&&s.type==='Selector'&&s.now==='PolessVPN'&&
    Array.isArray(s.all)&&s.all.length===1&&s.all[0]===s.now
}
function inspected(s,g,c,p){
  if((!singleFollow(s)&&!checkedSelection(s))||!oneProvider(p)||c.mode!=='rule'||c.port!==17895||
     ![17896,17897].includes(c['mixed-port'])||c['allow-lan']!==false||c.tun?.enable!==false||
     g?.type!=='Selector'||g.all?.join(',')!=='Poless,REJECT')throw Error('profile')
  return {selection:singleFollow(s)?'FOLLOW':checkedSelection(s),ai:g.now,node:p.proxies[0].type}
}
async function check(q=localProviderApi()){
  const [s,g,c,p]=await Promise.all(['/proxies/Poless','/proxies/AI','/configs',route].map(r=>q(r)))
  const x=inspected(s,g,c,p)
  if(x.ai!=='Poless')return 'blocked'
  if(x.selection!=='FOLLOW')return 'regional'
  return x.node==='Socks5'?'ready':'offline'
}
async function follow(q=localProviderApi()){
  const [s,g,c,p]=await Promise.all(['/proxies/Poless','/proxies/AI','/configs',route].map(r=>q(r)))
  inspected(s,g,c,p)
  if(g.now!=='Poless')return 'blocked'
  if(s.now!=='PolessVPN'){
    if((await q('/proxies/Poless')).now!==s.now||(await q('/proxies/AI')).now!=='Poless')return 'changed'
    await q('/proxies/Poless','PUT')
  }
  if((await q('/proxies/Poless')).now!=='PolessVPN')return 'changed'
  await q(route,'PUT')
  const refreshed=await q(route)
  if(!oneProvider(refreshed))throw Error('provider')
  if((await q('/proxies/Poless')).now!=='PolessVPN'||(await q('/proxies/AI')).now!=='Poless')return 'changed'
  return refreshed.proxies[0].type==='Socks5'?'ready':'offline'
}
function options(argv){
  if(argv.length===0)return {apply:false}
  if(argv.length===1&&argv[0]==='--check')return {apply:false}
  if(argv.length===1&&argv[0]==='--apply')return {apply:true}
  if(argv.length===1&&(argv[0]==='--help'||argv[0]==='-h'))return {help:true}
  return null
}
const messages={
  ready:'跟随模式已就绪，入口使用 PolessVPN 客户端所选线路。此检查不验证网站连通性。',
  offline:'跟随模式的节点尚未就绪。请在 PolessVPN 中手动连接，稍后再检查。',
  regional:'当前手选地区。本次检查只读，未修改选择。恢复跟随并刷新本机提供器请明确使用 --apply。',
  blocked:'AI 组未选择 Poless。已保留原设置，未修改任何选择。',
  changed:'检查期间选择发生变化。已保留原选择，未写入任何设置。',
  preserved:'AI 组未选择 Poless，或检查期间选择发生变化。已保留原选择。'
}
async function main(argv,q=localProviderApi(),log=console.log,err=console.error){
  const opt=options(argv)
  if(!opt){err(usage);return 1}
  if(opt.help){log(usage);return 0}
  if(!opt.apply&&argv.length===0)
    log('未指定 --apply：本次只读检查，不修改任何设置。旧版无参数 Follow.cmd 请改为 node Follow.cjs --apply。')
  let state
  try{state=opt.apply?await follow(q):await check(q)}
  catch{err('主订阅或本机转发未就绪。请打开桌面 Clash Verge - PolessVPN，在规则模式选 PolessVPN · AI Guard，再运行网络检查。');return 1}
  log(messages[state]||state)
  return state==='ready'?0:2
}
module.exports={follow,check,oneProvider,options,main}
if(require.main===module)main(process.argv.slice(2)).then(code=>{process.exitCode=code})
