'use strict'
// Manual recovery. No profile change, region click, VPN connection or AI override.
const fs=require('node:fs'),path=require('node:path')
const {localProviderApi,checkedSelection}=require(fs.existsSync(path.join(__dirname,'Regions','bridge.cjs'))
  ?'./Regions/bridge.cjs':'../regions/bridge.cjs')
const route='/providers/proxies/Poless-Local'
function oneProvider(p){
  return p?.name==='Poless-Local'&&p.vehicleType==='HTTP'&&p.proxies?.length===1&&
    p.proxies[0].name==='PolessVPN'&&['Reject','Socks5'].includes(p.proxies[0].type)
}
async function follow(q=localProviderApi()){
  const [s,g,c,p]=await Promise.all(['/proxies/Poless','/proxies/AI','/configs',route].map(r=>q(r)))
  const single=s?.name==='Poless'&&s.type==='Selector'&&s.now==='PolessVPN'&&
    Array.isArray(s.all)&&s.all.length===1&&s.all[0]===s.now
  if((!single&&!checkedSelection(s))||!oneProvider(p)||c.mode!=='rule'||c.port!==17895||
     ![17896,17897].includes(c['mixed-port'])||c['allow-lan']!==false||c.tun?.enable!==false||
     g?.type!=='Selector'||g.all?.join(',')!=='Poless,REJECT')throw Error('profile')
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
module.exports={follow,oneProvider}
if(require.main===module)follow().then(state=>{
  console.log({
    ready:'本机节点已刷新，正在跟随 PolessVPN。可重新打开 Google。',
    offline:'已选择跟随。请在 PolessVPN 手动连接，再刷新网页。',
    changed:'选择已变化，请在 Verge 中核对当前配置和策略组。',
    blocked:'已保留 AI 组的拦截设置。需要使用 Google 时，可在 Verge 的 AI 组手动选择 Poless。'
  }[state])
  process.exitCode=state==='ready'?0:2
}).catch(()=>{
  console.error('主订阅或本机转发未就绪。请打开桌面 Clash Verge - PolessVPN，在规则模式选 PolessVPN · AI Guard，再运行网络检查。')
  process.exitCode=1
})
