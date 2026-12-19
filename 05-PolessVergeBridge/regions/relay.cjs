'use strict'
// SOCKS user name is a routing label for this machine, not an account. Only a previously
// confirmed Verge selection is honored. A network probe cannot select a new exit.
const net=require('node:net')
const {byCode,marker,upstream}=require('./regions.cjs')
const {setTimeout:pause}=require('node:timers/promises')
function chunk(socket,n) {
  return new Promise((resolve,reject)=>{
    function clean(){
      socket.off('readable',ready);socket.off('close',end);socket.off('end',end);socket.off('error',end)
    }
    function end(){clean();reject(Error('closed'))}
    function ready(){
      if(socket.destroyed||socket.readableEnded)return end()
      const part=socket.read(n)
      if(part&&part.length===n){clean();resolve(part)}
      else if(part)return end()
      else socket.once('readable',ready)
    }
    socket.once('close',end).once('error',end).once('end',end)
    ready()
  })
}
function dial(socket,port){
  return new Promise((resolve,reject)=>{
    const fail=()=>{clean();reject(Error('connect failed'))}
    function clean(){socket.off('error',fail);socket.off('close',fail);socket.off('connect',success)}
    function success(){clean();resolve()}
    socket.once('error',fail).once('close',fail).once('connect',success)
    socket.connect(port,'127.0.0.1')
  })
}
function createRelay(gate,opts={}){
  const pairs=new Set()
  // This also closes handshakes which began under an earlier choice.
  function invalidate(){for(const p of pairs)p.kill()}
  const srv=net.createServer({allowHalfOpen:true,pauseOnConnect:true},client=>{
    if(opts.trace)opts.trace('new socket',client.remoteAddress==='127.0.0.1',pairs.size)
    if(client.remoteAddress!=='127.0.0.1'||pairs.size>=680)return client.destroy()
    const remote=new net.Socket({allowHalfOpen:true})
    const deadline=setTimeout(kill,11500)
    let grace
    const pair={kill}
    pairs.add(pair)
    function kill(){
      pairs.delete(pair);clearTimeout(deadline);clearTimeout(grace)
      client.destroy();remote.destroy()
    }
    for(const s of [client,remote]){
      s.on('error',kill);s.once('close',kill);s.setNoDelay(true)
      s.on('end',()=>{if(!grace)grace=setTimeout(kill,15000)})
    }
    ;(async()=>{
      const hello=await chunk(client,2)
      if(opts.trace)opts.trace('greet',hello[0],hello[1])
      if(hello[0]!==5||!hello[1]||hello[1]>16)return kill()
      const methods=await chunk(client,hello[1])
      if(opts.trace)opts.trace('greeting',hello[1],methods.includes(2))
      if(!methods.includes(2)){client.end(Buffer.from([5,255]));return}
      client.write(Buffer.from([5,2]))
      const login=await chunk(client,2)
      if(opts.trace)opts.trace('tag',login[0],login[1])
      if(login[0]!==1||login[1]!==2)return kill()
      const code=(await chunk(client,2)).toString('utf8')
      const length=(await chunk(client,1))[0]
      if(opts.trace)opts.trace('label',byCode.has(code),length,gate.allows(code))
      if(!byCode.has(code)||length!==marker.length)return kill()
      if((await chunk(client,length)).toString('utf8')!==marker)return kill()
      // A fresh selection can be briefly ahead of the read-only monitor.
      const start=Date.now()
      while(!gate.allows(code)&&!client.destroyed&&Date.now()-start<9500){
        if(Date.now()-start>640&&(!gate.pending(code)||gate.blocked(code)))break
        await pause(70)
      }
      if(client.destroyed)return
      if(!gate.allows(code)){client.end(Buffer.from([1,1]));return}
      if(opts.trace)opts.trace('approved')
      const generation=gate.epoch()
      await dial(remote,opts.upstreamPort||upstream)
      remote.write(Buffer.from([5,1,0]))
      const ack=await chunk(remote,2)
      if(opts.trace)opts.trace('forwarded',ack[0],ack[1])
      if(ack[0]!==5||ack[1]!==0||!gate.allows(code)||gate.epoch()!==generation)return kill()
      clearTimeout(deadline)
      client.write(Buffer.from([1,0]))
      client.pipe(remote);remote.pipe(client)
    })().catch(e=>{if(opts.trace)opts.trace('failure',e.message.slice(0,38));kill()})
  })
  return {server:srv,invalidate,close:()=>{for(const p of pairs)p.kill();srv.close()},count:()=>pairs.size}
}
module.exports={createRelay,chunk,dial}
