'use strict'
// Read-only by default. --apply changes only the Poless selector and refreshes
// its own local provider. Never opens the VPN client or changes the AI group.
const fs=require('node:fs'),path=require('node:path')
const regions=fs.existsSync(path.join(__dirname,'Regions','controller.cjs'))?'./Regions/':'../regions/'
const {localProviderApi,localNode,providerRoute}=require(regions+'controller.cjs')
const {checkedSelection}=require(regions+'bridge.cjs')
async function follow(apply=false,q=localProviderApi()){
  async function inspect(){
    const [selector,ai,conf,provider]=await Promise.all(['/proxies/Poless','/proxies/AI','/configs',providerRoute].map(route=>q(route)))
    const selection=checkedSelection(selector),node=localNode(provider)
    if(!selection||!node||conf?.mode!=='rule'||conf.port!==17895||![17896,17897].includes(conf['mixed-port'])||
      conf['allow-lan']!==false||conf.tun?.enable!==false||ai?.name!=='AI'||ai.type!=='Selector')throw Error('unexpected profile')
    return {selection,ai:ai.now,available:node.type==='Socks5'}
  }
  const current=await inspect()
  if(current.ai!=='Poless')return 'preserved'
  if(!apply)return current.selection!=='FOLLOW'?'regional':current.available?'ready':'offline'
  // Recheck after the initial asynchronous reads, before changing the selector.
  const latest=await inspect()
  if(latest.ai!=='Poless'||latest.selection!==current.selection)return 'preserved'
  if(latest.selection!=='FOLLOW')await q('/proxies/Poless','PUT')
  await q(providerRoute,'PUT')
  const result=await inspect()
  if(result.ai!=='Poless'||result.selection!=='FOLLOW')throw Error('selection changed')
  return result.available?'ready':'offline'
}
module.exports={follow}
if(require.main===module){
  if(process.argv.length>3||(process.argv[2]&&!['--check','--apply'].includes(process.argv[2]))){
    console.error('node Follow.cjs [--check | --apply]');process.exitCode=1
  }else follow(process.argv[2]==='--apply').then(state=>{
    console.log({
      ready:'跟随模式已就绪，入口使用 PolessVPN 客户端所选线路。此检查不验证网站连通性。',
      offline:'跟随模式的节点尚未就绪。请在 PolessVPN 中手动连接，稍后再检查。',
      regional:'当前选中了地区。要恢复跟随，请明确使用 --apply。',
      preserved:'AI 组未选择 Poless，或检查期间选择发生变化。已保留原选择。'
    }[state])
    process.exitCode=state==='ready'?0:2
  }).catch(()=>{console.error('无法确认主订阅、策略组或本机服务。请检查 Verge 规则模式和当前选择。');process.exitCode=1})
}
