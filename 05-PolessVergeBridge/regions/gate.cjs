'use strict'
const {byCode}=require('./regions.cjs')
const {setTimeout:pause}=require('node:timers/promises')
class Selection {
  constructor(io){
    this.io=io;this.id=0;this.target='';this.phase='idle';this.panel='';this.geo=''
    this.last=0;this.due=0;this.pendingClick=false
    this.busy=false;this.lifetime=io.lifetime||3500;this.nextRetry=0;this.retry=0
    // `last` is the last selector observation; `confirmed` is the last time the
    // actual egress matched. Polling the same selector must not renew an old
    // egress confirmation forever.
    this.confirmed=0;this.confirmEvery=io.confirmEvery||60000
    // Re-verify read-only before the confirmation expires; a timely success
    // keeps established region TCP connections, a failure still blocks them.
    this.renewLead=Math.min(io.renewLead??20000,Math.floor(this.confirmEvery/2))
    this.renewing=false
  }
  epoch(){return this.id}
  time(){return (this.io.now||Date.now)()}
  allows(code){const now=this.time();return byCode.has(code)&&this.phase==='ready'&&this.target===code&&
    this.geo===code&&this.panel===code&&now>=this.last&&now-this.last<this.lifetime&&
    now>=this.confirmed&&now-this.confirmed<this.confirmEvery}
  pending(code){return code===this.target&&['settling','switching','verifying','checking'].includes(this.phase)}
  blocked(code){return code===this.target&&this.phase==='blocked'}
  emit(phase,reason=''){
    this.phase=phase
    this.io.publish({selected:this.target||null,phase,reason,client:this.panel||null,exit:this.geo||null,method:this.method||null})
  }
  reset(){
    this.id++;this.panel='';this.geo='';this.method='';this.pendingClick=false;this.nextRetry=0;this.retry=0;this.confirmed=0
    this.renewing=false
    this.io.invalidate()
  }
  observe(code){
    const now=this.time()
    const continuous=!!(this.target&&now>=this.last&&now-this.last<this.lifetime)
    // A timer gap (including laptop resume) must not renew old approval.
    if(this.target&&!continuous)this.lost()
    this.last=now
    if(!byCode.has(code)&&code!=='FOLLOW')return this.lost()
    if(this.target===code){
      if(this.phase==='blocked'&&this.nextRetry&&now>=this.nextRetry&&!this.busy){
        this.nextRetry=0;this.start(this.pendingClick)
      }
      if(this.phase==='ready'){
        const age=now-this.confirmed
        if(age>=this.confirmEvery){
          this.reset();this.due=now;this.emit('settling','verification-expired')
        }else if(age>=this.confirmEvery-this.renewLead&&!this.busy)this.start(false)
      }else if(this.renewing&&now-this.confirmed>=this.confirmEvery){
        // The early check did not finish in time; withdraw approval and cut
        // established connections. The in-flight result is rejected by epoch.
        this.reset();this.retry=1;this.nextRetry=now+5000;this.emit('blocked','verification-expired')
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
    if(!byCode.has(this.target)||this.phase==='settling')return
    // A client event can arrive before the panel was asked to click. Keep the
    // pending click until the panel call consumes it; after that a retry only
    // inspects and never clicks twice.
    const pending=this.pendingClick
    this.reset();this.pendingClick=pending;this.due=this.time()+550;this.emit('settling','client-state-changed')
  }
  async start(canClick){
    if(this.busy||!byCode.has(this.target))return
    this.busy=true
    const renewal=this.phase==='ready'
    this.renewing=renewal
    const ticket=this.id,code=this.target
    // A renewal can resolve after expiry but before observe() runs again.
    const deadline=renewal?this.confirmed+this.confirmEvery:Infinity
    const valid=(now=this.time())=>ticket===this.id&&this.target===code&&
      now>=this.last&&now-this.last<this.lifetime&&now<deadline
    const fail=reason=>{
      if(ticket!==this.id)return
      if(renewal&&this.time()>=deadline)reason='verification-expired'
      if(this.renewing)this.io.invalidate()
      this.renewing=false
      if(this.retry<3){this.nextRetry=this.time()+[5000,14000,43000][this.retry];this.retry++}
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
      if(canClick)this.pendingClick=false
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
        // The initial switch may still be settling. During renewal a known
        // different exit must revoke existing traffic before retrying.
        if(renewal&&/^[A-Z]{2}$/.test(observed))return fail('egress-mismatch')
      }
      if(this.geo!==code)return fail(this.geo?'egress-mismatch':'egress-unavailable')
      if(!(await this.io.stillSelected(code)))return fail('selection-changed')
      const checkedAt=this.time()
      if(!valid(checkedAt))return fail('selection-changed')
      this.retry=0;this.nextRetry=0
      this.renewing=false
      this.confirmed=checkedAt
      this.emit('ready')
    }catch{fail('adapter-unavailable')}
    finally{this.busy=false}
  }
}
module.exports={Selection}
