'use strict'
// No real desktop interaction, production configuration, external requests or VPN changes.
const test=require('node:test')
const assert=require('node:assert/strict')
const path=require('node:path'),fs=require('node:fs'),vm=require('node:vm')
const {setImmediate:yieldTick}=require('node:timers/promises')
const {createHash}=require('node:crypto')
const {Selection}=require('../regions/gate.cjs')
const {list,byName,local,upstream}=require('../regions/regions.cjs')
const {main,script}=require('../regions/profile-extension.cjs')
const read=f=>fs.readFileSync(path.join(__dirname,'..','regions',f),'utf8')
function fixture(){
  let selected='',current='JP',egress='',last,invalidations=0
  const actions=[]
  const io={
    debounce:0,retryDelay:0,lifetime:5000,
    publish:state=>{last=state},
    invalidate:()=>{invalidations++},
    stillSelected:async code=>code===selected,
    panel:async(code,click)=>{
      if(click){actions.push(code);current=code}
      return {current}
    },
    locate:async()=>egress||current
  }
  const gate=new Selection(io)
  function observe(code){selected=code;gate.observe(code)}
  async function choose(code){
    observe(code);observe(code)
    for(let i=0;i<100&&gate.busy;i++)await new Promise(r=>setTimeout(r,1))
    assert.equal(gate.busy,false)
    return last
  }
  return {gate,actions,io,observe,choose,get last(){return last},get invalidations(){return invalidations},setExit(v){egress=v}}
}
test('catalog agrees with both lists in the native adapter',()=>{
  const src=read('PolessPanel.cs')
  const codes=src.match(/codes=\("([^"]+)"\)/)[1].split(' ')
  const names=src.match(/names=\("([^"]+)"\)/)[1].split(' ')
  assert.equal(codes.length,20);assert.equal(new Set(codes).size,20)
  assert.equal(names.length,20);assert.equal(list.length,20)
  for(const [i,code] of codes.entries())assert.equal(byName.get(names[i]+' · '+code),code)
  assert.equal(local,17900);assert.equal(upstream,17899)
})
test('extension matches generator, stays idempotent and preserves the existing rules and DNS',()=>{
  const saved=read('sExtPolessAI.js')
  assert.equal(saved,script)
  const run=vm.runInNewContext(saved+'\nmain',Object.create(null),{timeout:500})
  const spec={'proxy-providers':{'Poless-Local':{url:'http://127.0.0.1:17898/nodes.yaml'}},
    'proxy-groups':[{name:'Poless',type:'select',use:['Poless-Local']},{name:'AI',type:'select',proxies:['Poless','REJECT']}],
    dns:{enable:true},rules:['MATCH,REJECT'],'rule-providers':{fixture:{type:'inline'}}}
  const expected=main(structuredClone(spec),'fixture')
  const actual=run(structuredClone(spec),'fixture')
  assert.deepEqual(JSON.parse(JSON.stringify(actual)),expected)
  assert.deepEqual(main(structuredClone(expected),'fixture'),expected)
  for(const k of ['rules','dns','rule-providers'])assert.deepEqual(expected[k],spec[k])
  assert.deepEqual(expected['proxy-groups'][1],spec['proxy-groups'][1])
  assert.deepEqual(expected['proxy-groups'][0].use,['Poless-Local','Poless-Regions'])
  assert.equal(expected['proxy-groups'][0]['empty-fallback'],'REJECT')
  const p=expected['proxy-providers']['Poless-Regions']
  assert.equal(p['health-check'].enable,false)
  assert.equal(p.payload.length,20)
  for(const n of p.payload){
    assert.equal(n.username,byName.get(n.name));assert.equal(n.server,'127.0.0.1')
    assert.equal(n.port,17900);assert.equal(n.udp,false)
  }
  const unrelated=structuredClone(spec)
  unrelated['proxy-providers']['Poless-Local'].url='https://example.invalid/'
  assert.deepEqual(main(structuredClone(unrelated),'unrelated'),unrelated)
})
test('repair code pins the exact shipped extension and startup script bytes',()=>{
  const program=read('region-mode.cjs')
  for(const f of ['sExtPolessAI.js','StartRegions.ps1']){
    const hash=createHash('sha256').update(read(f)).digest('hex').toUpperCase()
    assert.ok(program.includes(hash))
  }
})
test('only manual selector changes invoke switching, with one shared exit',async()=>{
  const t=fixture()
  await t.choose('FOLLOW')
  for(const n of list)assert.equal(t.gate.allows(n.code),false)
  assert.equal(t.actions.length,0)
  for(const n of list){
    assert.equal((await t.choose(n.code)).phase,'ready')
    for(const x of list)assert.equal(t.gate.allows(x.code),x.code===n.code)
    await t.choose(n.code)
  }
  assert.deepEqual(t.actions,list.map(n=>n.code))
  assert.equal((await t.choose('FOLLOW')).phase,'following')
  for(const n of list)assert.equal(t.gate.allows(n.code),false)
})
test('a cold start does not silently switch regions',async()=>{
  const t=fixture()
  assert.equal((await t.choose('SG')).reason,'client-mismatch')
  assert.deepEqual(t.actions,[]);assert.equal(t.gate.allows('SG'),false)
})
test('wrong exit and lost controller both block the selected region',async()=>{
  const t=fixture()
  await t.choose('FOLLOW');t.setExit('JP')
  assert.equal((await t.choose('SG')).reason,'egress-mismatch')
  assert.equal(t.gate.allows('SG'),false)
  t.setExit('')
  await t.choose('JP')
  assert.ok(t.gate.allows('JP'))
  const n=t.invalidations;t.gate.lost()
  assert.ok(t.invalidations>n);assert.equal(t.gate.allows('JP'),false)
})
test('a late egress result cannot reopen an obsolete selection',async()=>{
  const t=fixture()
  await t.choose('FOLLOW')
  let done
  t.io.locate=()=>new Promise(resolve=>{done=resolve})
  t.observe('SG');t.observe('SG');await yieldTick()
  assert.equal(t.last.phase,'verifying')
  t.observe('JP');done('SG');await yieldTick()
  assert.equal(t.gate.allows('SG'),false);assert.equal(t.gate.allows('JP'),false)
  t.io.locate=async()=>'JP'
  await t.choose('JP')
  assert.equal(t.gate.allows('JP'),true);assert.equal(t.gate.allows('SG'),false)
})
test('a polling gap or clock rollback requires fresh verification, even for the same selection',async t=>{
  let now=10000
  t.mock.method(Date,'now',()=>now)
  const f=fixture()
  await f.choose('JP')
  assert.ok(f.gate.allows('JP'))
  const old=f.gate.epoch()
  now+=5000
  assert.equal(f.gate.allows('JP'),false)
  f.observe('JP')
  assert.equal(f.gate.allows('JP'),false)
  assert.ok(f.gate.epoch()>old)
  await f.choose('JP')
  assert.ok(f.gate.allows('JP'))
  now-=100
  assert.equal(f.gate.allows('JP'),false)
  f.observe('SG');f.observe('SG');await yieldTick()
  assert.deepEqual(f.actions,[])
})
test('closing previous connections cannot authorize a superseded click',async()=>{
  const f=fixture()
  await f.choose('FOLLOW')
  let valid=true
  f.io.stillSelected=async()=>valid
  f.io.closePrevious=async()=>{valid=false}
  await f.choose('SG')
  assert.deepEqual(f.actions,[])
  assert.equal(f.gate.allows('SG'),false)
})
test('a client change during an exit check invalidates the in-flight result',async()=>{
  const f=fixture()
  let resolve
  f.io.locate=()=>new Promise(r=>{resolve=r})
  f.observe('JP');f.observe('JP');await yieldTick()
  assert.equal(f.last.phase,'verifying')
  f.gate.clientChange()
  resolve('JP');await yieldTick()
  assert.equal(f.gate.allows('JP'),false)
  assert.equal(f.last.phase,'settling')
  assert.deepEqual(f.actions,[])
})
test('a client change before the click keeps the pending manual selection',async t=>{
  let now=10000
  t.mock.method(Date,'now',()=>now)
  const f=fixture()
  await f.choose('FOLLOW')
  let release,calls=0
  f.io.closePrevious=()=>{calls++;return calls===1?new Promise(r=>{release=r}):Promise.resolve()}
  f.observe('SG');f.observe('SG');await yieldTick()
  assert.equal(f.last.phase,'switching')
  f.gate.clientChange()
  assert.equal(f.last.phase,'settling')
  release()
  for(let i=0;i<50&&f.gate.busy;i++)await new Promise(r=>setTimeout(r,1))
  assert.equal(f.gate.busy,false)
  assert.equal(f.gate.pendingClick,true)
  now+=600
  await f.choose('SG')
  assert.equal(f.last.phase,'ready')
  assert.equal(f.gate.allows('SG'),true)
  assert.deepEqual(f.actions,['SG'])
})

// Keep the existing repository CI entry point.
require('./bridge-cases.cjs')
require('./edge-cases.cjs')
