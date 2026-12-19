'use strict'
// Child processes receive only a synthetic LOCALAPPDATA tree and --test.
// No browser, real user profile, network or registry access is needed.
const test=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {spawnSync}=require('node:child_process')
const cli=path.resolve(__dirname,'../windows/edge-settings.cjs')
const oldProxy={mode:'fixed_servers',server:'http://127.0.0.1:17897',bypass_list:'localhost;127.0.0.1;[::1]'}
const newProxy={...oldProxy,server:'http://127.0.0.1:17895'}
function fixture(t,two=true){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-edge-'))
  t.after(()=>{
    if(path.dirname(root)===os.tmpdir()&&/^bridge-edge-[a-z0-9]{6}$/i.test(path.basename(root))&&!fs.lstatSync(root).isSymbolicLink())
      fs.rmSync(root,{recursive:true,force:true,maxRetries:4})
  })
  const base=path.join(root,'ClashAIGuard-Poless','tests')
  const dir=path.join(base,'edge-rehearsal')
  const names=two?['Default','Profile 1']:['Default']
  const state=path.join(dir,'Local State'),backup=path.join(base,'rehearsal-fields.json')
  const prefs=names.map(n=>path.join(dir,n,'Preferences'))
  for(const file of prefs){
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,'{"untouched":9223372036854775807,"proxy":{"mode":"system"},"other":"a\\\"b"}')
  }
  fs.writeFileSync(state,'{"browser":{"enabled_labs_experiments":["keep-me@1","enable-quic@1"]},"other":true}')
  function run(action,inject=''){
    const args=[]
    if(inject){
      const preload=path.join(root,'fixture.cjs')
      fs.writeFileSync(preload,inject)
      args.push('--require',preload)
    }
    const proc=spawnSync(process.execPath,[...args,cli,action,'--test'],{windowsHide:true,cwd:root,
      env:{...process.env,LOCALAPPDATA:root,NODE_OPTIONS:'',NODE_PATH:''},encoding:'utf8',timeout:10000})
    if(proc.error)throw proc.error
    return proc
  }
  const text=f=>fs.readFileSync(f,'utf8')
  const read=f=>JSON.parse(text(f))
  const write=(f,data)=>fs.writeFileSync(f,JSON.stringify(data))
  return {run,read,text,write,state,prefs,backup}
}
test('a one-profile Edge rehearsal is reversible and preserves unrelated values byte-for-byte',t=>{
  const f=fixture(t,false),p=f.prefs[0],before=[f.text(f.state),f.text(p)]
  assert.equal(f.run('check').status,2)
  assert.equal(f.run('apply').status,0)
  assert.deepEqual(f.read(p).proxy,newProxy)
  assert.equal(f.read(p).webrtc.ip_handling_policy,'disable_non_proxied_udp')
  assert.equal(f.read(f.state).dns_over_https.mode,'off')
  assert.deepEqual(f.read(f.state).browser.enabled_labs_experiments,['keep-me@1','enable-quic@2'])
  assert.match(f.text(p),/9223372036854775807/)
  assert.doesNotMatch(f.text(f.backup),/untouched|9223372036854775807|keep-me/)
  const backup=f.text(f.backup)
  assert.equal(f.run('check').status,0)
  assert.equal(f.run('apply').status,0)
  assert.equal(f.text(f.backup),backup)
  assert.equal(f.run('restore').status,0)
  assert.deepEqual([f.text(f.state),f.text(p)],before)
})
test('a profile created after the first apply is backed up, protected and restored',t=>{
  const f=fixture(t,false),p1dir=path.join(path.dirname(path.dirname(f.prefs[0])),'Profile 1')
  const before=[f.text(f.state),f.text(f.prefs[0])]
  assert.equal(f.run('apply').status,0)
  fs.mkdirSync(p1dir,{recursive:true})
  const p1=path.join(p1dir,'Preferences'),beforeP1='{"untouched":9223372036854775807,"proxy":{"mode":"system"},"other":"p1"}'
  fs.writeFileSync(p1,beforeP1)
  assert.equal(f.run('check').status,2)
  assert.equal(f.run('apply').status,0)
  assert.deepEqual(f.read(p1).proxy,newProxy)
  assert.equal(f.read(p1).webrtc.ip_handling_policy,'disable_non_proxied_udp')
  assert.equal(f.run('check').status,0)
  assert.equal(f.run('restore').status,0)
  assert.deepEqual([f.text(f.state),f.text(f.prefs[0]),f.text(p1)],[...before,beforeP1])
})
test('migration accepts the old managed proxy only with its matching backup',t=>{
  const f=fixture(t)
  assert.equal(f.run('apply').status,0)
  const saved=f.read(f.backup)
  for(const entry of saved.slice(1))entry.planned.find(c=>c.keys[0]==='proxy').wanted=oldProxy
  f.write(f.backup,saved)
  for(const p of f.prefs)f.write(p,{...f.read(p),proxy:oldProxy})
  assert.equal(f.run('apply').status,0)
  for(const p of f.prefs)assert.deepEqual(f.read(p).proxy,newProxy)
  assert.equal(f.run('restore').status,0)
  for(const p of f.prefs)assert.deepEqual(f.read(p).proxy,{mode:'system'})
})
test('foreign proxy settings and intervening user edits survive apply and restore',t=>{
  const f=fixture(t),p=f.prefs[1],before=f.text(f.state)
  const other={mode:'fixed_servers',server:'http://example.invalid:3128'}
  f.write(p,{proxy:other})
  assert.equal(f.run('apply').status,1)
  assert.equal(fs.existsSync(f.backup),false)
  assert.equal(f.text(f.state),before)
  f.write(p,{})
  assert.equal(f.run('apply').status,0)
  f.write(p,{...f.read(p),proxy:other})
  assert.equal(f.run('apply').status,1)
  assert.equal(f.run('restore').status,0)
  assert.deepEqual(f.read(p),{proxy:other})
})
test('a failed second file write rolls back earlier Edge changes',t=>{
  const f=fixture(t)
  const snapshot=()=>[f.state,...f.prefs].map(f.text)
  const before=snapshot()
  const result=f.run('apply',[
    "const fs=require('node:fs'),original=fs.renameSync",
    "fs.renameSync=(a,b)=>{if(b.endsWith('Preferences'))throw Error('simulated write failure');return original(a,b)}"
  ].join('\n'))
  assert.equal(result.status,1);assert.match(result.stderr,/simulated write failure/)
  assert.deepEqual(snapshot(),before)
  assert.equal(f.run('apply').status,0)
  assert.equal(f.run('check').status,0)
})
test('malformed Edge JSON stops all writes',t=>{
  const f=fixture(t)
  const before=f.text(f.state)
  fs.writeFileSync(f.prefs[1],'{')
  assert.equal(f.run('apply').status,1)
  assert.equal(f.text(f.state),before)
  assert.equal(fs.existsSync(f.backup),false)
})
