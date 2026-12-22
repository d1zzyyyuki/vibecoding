'use strict'
// User-invoked offline repair. Only the two known extension versions and our exact
// startup hook are accepted. The rest of verge.yaml must remain byte-for-byte intact.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process')
const sha=data=>crypto.createHash('sha256').update(data).digest('hex').toUpperCase()
const oldHash='D60FB84ABEFB54E550BD1DEAD6ED16986B119D8B3890EFD6F1EAD9C6D151D45B'
const newHash='3F421AB4B7CC61142481B1CA5C5CCFFD976E6D315EC2C5353DAD0E8FC6545CF4'
const starter='59A3A36D13E5F2A705E9B223D94B6E89D0A8CA5944BC5302BD015F3E73A1761F'
const file='sExtPolessAI.js'
class Notice extends Error {}
function check(ok,message){if(!ok)throw new Notice(message)}
function read(p){
  const st=fs.lstatSync(p)
  check(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<1048576,'文件类型或大小异常，未覆盖。')
  return fs.readFileSync(p)
}
function atomic(p,before,after){
  if(before.equals(after))return
  const tmp=p+'.'+crypto.randomBytes(8).toString('hex')+'.tmp'
  fs.writeFileSync(tmp,after,{flag:'wx',mode:0o600})
  try{
    check(read(p).equals(before),'文件已被其他程序改动，已停止。')
    fs.renameSync(tmp,p)
  }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
}
function plan(base,home,backup,enabled){
  const hook=path.join(base,'StartRegions.ps1'),extension=path.join(home,'profiles',file),config=path.join(home,'verge.yaml')
  const orig=read(extension),cfg=read(config),text=cfg.toString('utf8')
  const source=read(path.join(enabled?base:backup,file))
  check(sha(source)===(enabled?newHash:oldHash),'备份或扩展版本不符，已停止。')
  check([oldHash,newHash].includes(sha(orig)),'当前有其他订阅扩展，未覆盖。')
  const profile=read(path.join(home,'profiles.yaml')).toString('utf8')
  const item=profile.split(/^- uid: /m).find(x=>/^RPolessAI\r?\n/.test(x))
  check(item&&/^  file: RPolessAI\.yaml\r?$/m.test(item)&&/^    script: sExtPolessAI\r?$/m.test(item)&&/^  file: sExtPolessAI\.js\r?$/m.test(profile),'原订阅的扩展绑定已改变，未覆盖。')
  if(enabled)check(sha(read(hook))===starter&&read(path.join(base,'enabled')).toString().trim()==='1','启动程序不完整或版本发生变化。')
  const lines=text.match(/^startup_script:[^\r\n]*/gm)
  check(lines?.length===1&&Buffer.from(text).equals(cfg),'启动设置异常，未覆盖。')
  const nullLine='startup_script: null',ourLine="startup_script: '"+hook.replace(/'/g,"''")+"'"
  check([nullLine,ourLine,'startup_script: '+hook,'startup_script: '+JSON.stringify(hook)].includes(lines[0]),'已设置其他启动脚本，未覆盖。')
  // PolessVerge supervises RegionHost. Remove only a recognized legacy hook.
  const updated=Buffer.from(text.replace(/^startup_script:[^\r\n]*/m,()=>nullLine))
  return [[extension,orig,source],[config,cfg,updated]]
}
function apply(changes){
  const done=[]
  try{
    for(const [name,before,after] of changes){
      if(before.equals(after))continue
      atomic(name,before,after);done.push([name,after,before])
    }
    for(const [name,,after] of changes)check(read(name).equals(after),'复核文件失败。')
  }catch(err){
    for(const change of done.reverse())try{atomic(...change)}catch{throw new Notice('回退没有完成。请保留现有备份，检查 Verge 设置。')}
    throw err
  }
}
function ensureStopped(){
  const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const result=cp.spawnSync(ps,['-NoProfile','-NonInteractive','-Command',
    "if(@(Get-Process -Name 'clash-verge','verge-mihomo','RegionHost' -ErrorAction SilentlyContinue).Count){exit 9};exit 0"],
    {windowsHide:true,stdio:'ignore',timeout:7500})
  check(result.status===0,result.status===9?'请先从托盘正常退出 Clash Verge，等待几秒后再试。没有修改设置。':'无法确认 Verge 已退出，已停止。')
}
function run(mode){
  check(['enable','restore'].includes(mode),'请选择启用或还原。')
  const root=path.join(process.env.LOCALAPPDATA,'ClashAIGuard-Poless')
  const home=path.join(process.env.APPDATA,'io.github.clash-verge-rev.clash-verge-rev')
  check(__dirname===path.join(root,'Clash-Verge','Regions'),'请使用本机 Regions 文件夹内的工具。')
  const enabled=mode==='enable'
  const changes=plan(__dirname,home,path.join(root,'backup','before-regions-20261215'),enabled)
  ensureStopped()
  apply(changes)
  console.log(enabled?'已启用 20 个地区和随 Verge 启动。':'已还原到单个 PolessVPN 跟随入口，地区扩展的启动设置已取消。')
  console.log('请保持 PolessVPN 已连接，再通过桌面快捷方式打开 Clash Verge。')
}
module.exports={plan,apply,ensureStopped}
if(require.main===module)try{run(process.argv[2])}catch(e){
  console.error(e instanceof Notice?e.message:'无法验证或写入本机设置，请核对文件和备份。');process.exitCode=1
}
