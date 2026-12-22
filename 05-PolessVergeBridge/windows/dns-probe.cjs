'use strict'
// A small TCP DNS probe avoids confusing a working UDP resolver with a fully
// bound listener. Queries are sent to IPv4 loopback only.
const net = require('node:net')
const crypto = require('node:crypto')
const {Resolver} = require('node:dns').promises
const port = 17953
const host = '127.0.0.1'
function question(name) {
  if (!/^[a-z0-9.-]{1,253}$/.test(name)) throw Error('Invalid domain')
  const header = Buffer.alloc(12)
  header.writeUInt16BE(crypto.randomInt(65536))
  header.writeUInt16BE(0x0100, 2)
  header.writeUInt16BE(1, 4)
  const labels = name.split('.').map(l => {
    if (!l.length || l.length > 63) throw Error('Invalid label')
    return Buffer.concat([Buffer.from([l.length]),Buffer.from(l,'ascii')])
  })
  return Buffer.concat([header,...labels,Buffer.from([0,0,1,0,1])])
}
function fakeReply(req, res) {
  if (res.length < req.length || req.readUInt16BE(0) !== res.readUInt16BE(0) ||
    (res.readUInt16BE(2) & 0xfa0f) !== 0x8000 || res.readUInt16BE(4) !== 1 ||
    !req.subarray(12).equals(res.subarray(12,req.length))) return false
  let at = req.length, found = false
  const count = res.readUInt16BE(6)
  for (let i = 0; i < count; ++i) {
    if (at + 2 > res.length) return false
    if (res.readUInt16BE(at) === 0xc00c) at += 2
    else {
      const label = req.subarray(12,-4)
      if (!label.equals(res.subarray(at,at+label.length))) return false
      at += label.length
    }
    if (at + 10 > res.length || res.readUInt16BE(at)!==1 || res.readUInt16BE(at+2)!==1) return false
    const size = res.readUInt16BE(at+8)
    at += 10
    if (size!==4 || at+size>res.length || res[at]!==198 || res[at+1]!==19) return false
    found = true
    at += size
  }
  return found
}
function tcp(name, target=port, timeout=2600) {
  return new Promise(resolve => {
    const q=question(name), prefix=Buffer.alloc(2)
    prefix.writeUInt16BE(q.length)
    let data=Buffer.alloc(0)
    const s=net.createConnection({host,port:target, family:4})
    const timer=setTimeout(()=>end(false),timeout)
    function end(ok) { clearTimeout(timer);s.destroy();resolve(ok) }
    s.once('connect',()=>s.write(Buffer.concat([prefix,q])))
      .once('error',()=>end(false)).once('close',()=>end(false)).on('data',chunk=>{
        data=Buffer.concat([data,chunk])
        if (data.length<2) return
        const size=data.readUInt16BE(0)
        if (size>4096 || data.length>size+2) return end(false)
        if (data.length===size+2) end(fakeReply(q,data.subarray(2)))
      })
  })
}
async function probe() {
  const resolver=new Resolver({timeout:2600,tries:1})
  resolver.setServers([host+':'+port])
  const names=['www.google.com','chatgpt.com','claude.ai','gemini.google.com']
  const results=await Promise.all(names.map(async name=>{
    const [ips,stream]=await Promise.all([resolver.resolve4(name).catch(()=>[]),tcp(name)])
    return {tcp:stream,udp:ips.length>0&&ips.every(a=>net.isIPv4(a)&&a.startsWith('198.19.'))}
  }))
  return {port,udp:results.every(x=>x.udp),tcp:results.every(x=>x.tcp)}
}
module.exports={probe,port,question,fakeReply,tcp}
