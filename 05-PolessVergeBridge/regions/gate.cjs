'use strict'
const {byCode}=require('./regions.cjs')
const {setTimeout:pause}=require('node:timers/promises')
class Selection {
  constructor(io){
    this.io=io;this.id=0;this.target='';this.phase='idle';this.panel='';this.geo=''
    this.last=0;this.due=0;this.touched=false;this.pendingClick=false
    this.busy=false;this.lifetime=io.lifetime||3500;this.nextRetry=0;this.retry=0
  }
  epoch(){return this.id}
  fresh(now=Date.now()){return now>=this.last&&now-this.last<this.lifetime}
  allows(code){return byCode.has(code)&&this.phase==='ready'&&this.target===code&&this.geo===code&&this.panel===code&&
    this.fresh()}
  pending(code){return code===this.target&&['settling','switching','verifying','checking'].includes(this.phase)}
  blocked(code){return code===this.target&&this.phase==='blocked'}
  emit(phase,reason=''){
    this.phase=phase
    this.io.publish({selected:this.target||null,phase,reason,client:this.panel||null,exit:this.geo||null,method:this.method||null})
  }
  reset(){
    this.id++;this.panel='';this.geo='';this.method='';this.pendingClick=false;this.nextRetry=0;this.retry=0
    this.io.invalidate()
  }
  observe(code){
    const now=Date.now()
    const continuous=!!this.target&&this.fresh(now)
    this.last=now
    if(!byCode.has(code)&&code!=='FOLLOW')return this.lost()
    if(this.target===code&&continuous){
      if(!this.busy&&this.phase==='blocked'&&this.nextRetry&&now>=this.nextRetry){
        this.nextRetry=0;this.start(false)
      }
      if(this.phase==='settling'&&now>=this.due&&!this.busy)this.start(this.pendingClick)
      return
    }
    const previous=this.target
    this.reset();this.target=code
    if(code==='FOLLOW'){this.emit('following');return}
    this.pendingClick=continuous&&previous!==code
    this.due=now+(this.io.debounce??480)
    this.emit('settling')
  }
  lost(){
    if(!this.target&&this.phase==='idle')return
    this.reset();this.target='';this.last=0;this.emit('idle','verge-unavailable')
  }
  clientChange(){
    // A panel/exit check begun before a connection event is no longer evidence.
    // Re-inspect after settling. Keep a click that has not been issued yet;
    // never issue a second click for the same selection.
    if(!byCode.has(this.target)||this.phase==='settling')return
    const click=this.pendingClick
    this.reset();this.pendingClick=click;this.due=Date.now()+550;this.emit('settling','client-state-changed')
  }
  async start(canClick){
    if(this.busy||!byCode.has(this.target))return
    this.busy=true
    const ticket=this.id,code=this.target
    const valid=()=>ticket===this.id&&this.target===code&&this.fresh()
    const fail=reason=>{
      if(ticket!==this.id)return
      if(this.retry<3){this.nextRetry=Date.now()+[5000,14000,43000][this.retry];this.retry++}
      this.emit('blocked',reason)
    }
    try{
      this.emit(canClick?'switching':'checking')
      if(!(await this.io.stillSelected(code))||!valid())return fail('selection-changed')
      if(canClick&&this.io.closePrevious){
        await this.io.closePrevious()
        if(!valid()||!(await this.io.stillSelected(code)))return fail('selection-changed')
      }
      if(!valid())return fail('not-current')
      this.pendingClick=false
      const p=await this.io.panel(code,canClick)
      if(!valid())return fail('not-current')
      this.method=p.method||''
      this.panel=byCode.has(p.current)?p.current:''
      if(p.error||this.panel!==code)return fail(p.error||'client-mismatch')
      this.emit('verifying')
      for(let n=0;n<4;n++){
        if(n!==0)await pause(this.io.retryDelay??900)
        if(!valid())return fail('not-current')
        const observed=await this.io.locate(n)
        if(!valid())return fail('not-current')
        this.geo=byCode.has(observed)?observed:''
        if(observed===code)break
      }
      if(this.geo!==code)return fail(this.geo?'egress-mismatch':'egress-unavailable')
      if(!(await this.io.stillSelected(code))||!valid())return fail('selection-changed')
      this.retry=0;this.nextRetry=0
      this.emit('ready')
    }catch{fail('adapter-unavailable')}
    finally{this.busy=false}
  }
}
module.exports={Selection}
