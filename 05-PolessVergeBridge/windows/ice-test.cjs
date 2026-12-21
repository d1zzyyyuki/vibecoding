// Local WebRTC diagnostic. Only counts candidate types and STUN packets.
// No microphone, camera, external STUN servers or IP addresses in the report.
'use strict'
const http = require('node:http')
const dgram = require('node:dgram')
const crypto = require('node:crypto')
// Run on demand only. Keep random URLs and summary counters in memory.
if(require.main!==module||process.env.NODE_TEST_CONTEXT)return
if(process.argv.length!==3||process.argv[2]!=='--once'){process.exitCode=2;return}
const id = crypto.randomBytes(12).toString('hex')
const stun = dgram.createSocket('udp4')
let packets = 0
stun.on('message', (b, rinfo) => {
  if(rinfo.address !== '127.0.0.1' || b.length < 20 || b.readUInt16BE(0) !== 1 || b.readUInt32BE(4) !== 0x2112a442) return
  packets++
  const reply = Buffer.alloc(32)
  reply.writeUInt16BE(0x101,0)
  reply.writeUInt16BE(12,2)
  b.copy(reply,4,4,20)
  reply.writeUInt16BE(0x20,20)
  reply.writeUInt16BE(8,22)
  reply[25]=1
  reply.writeUInt16BE(rinfo.port ^ 0x2112,26)
  // Synthetic TEST-NET-2 address, never the user's address.
  reply.writeUInt32BE((0xc633644d ^ 0x2112a442) >>> 0,28)
  stun.send(reply,rinfo.port,'127.0.0.1')
})
const server = http.createServer((req,res) => {
  if(!req.url?.startsWith('/'+id))return res.writeHead(404).end()
  const url=new URL(req.url,'http://127.0.0.1')
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('X-Frame-Options','DENY')
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'")
  if(req.headers.host !== '127.0.0.1:'+server.address().port || url.pathname !== '/'+id){res.writeHead(404).end();return}
  if(req.method==='POST'){
    const fields = ['available','completed','udp','tcp','host','srflx','relay','numeric','mdns','errors']
    if(!fields.every(k=>/^\d{1,5}$/.test(url.searchParams.get(k)||'')))return res.writeHead(400).end()
    const summary = Object.fromEntries(fields.map(k => [k,Number(url.searchParams.get(k))]))
    summary.stunDatagrams=packets
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(summary))
    console.log(JSON.stringify(summary))
    setTimeout(()=>process.exit(0),1000)
    return
  }
  if(url.searchParams.has('hold')){setTimeout(()=>res.writeHead(204).end(),5500);return}
  packets=0
  res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'})
  res.end(`<!doctype html><html lang="zh"><meta charset="utf-8">
  <title>WebRTC 本地检测</title>
  <style>body{max-width:48rem;margin:8vh auto;background:#f5f8fa;color:#153346;font:18px/1.8 system-ui}main{background:white;padding:36px;border:1px solid #d7e1e7;border-radius:16px}pre{font-size:14px}</style>
  <main><img hidden src="?hold=1"><h2>WebRTC 本地检测</h2>
  <p id="status">正在检查 ICE 候选和 UDP 数据包…</p>
  <p>仅使用本机模拟的 STUN 服务，不请求麦克风或摄像头，不保存 IP 地址。检测完成后可以关闭此页。</p>
  <pre id="result"></pre></main>
  <script>
  (async()=>{
    const t={available:0,completed:0,udp:0,tcp:0,host:0,srflx:0,relay:0,numeric:0,mdns:0,errors:0}
    let pc
    try{
      if(window.RTCPeerConnection){
        t.available=1
        pc=new RTCPeerConnection({iceServers:[{urls:"stun:127.0.0.1:${stun.address().port}"}]})
        pc.createDataChannel("no-media")
        let finish
        const done=new Promise(resolve=>{finish=resolve})
        pc.onicecandidate=({candidate:c})=>{
          if(!c){t.completed=1;finish();return}
          if(['udp','tcp'].includes(c.protocol))t[c.protocol]++
          if(['host','srflx','relay'].includes(c.type))t[c.type]++
          if(c.address && c.address.endsWith('.local'))t.mdns++
          else if(c.address)t.numeric++
        }
        await pc.setLocalDescription(await pc.createOffer())
        await Promise.race([done,new Promise(r=>setTimeout(r,4800))])
      }
    }catch{t.errors++}finally{if(pc)pc.close()}
    const r=await (await fetch(location.pathname+'?'+new URLSearchParams(t),{method:'POST'})).json()
    const ok=!r.errors&&!r.numeric&&!r.udp&&!r.stunDatagrams&&r.available===1&&r.completed===1
    document.getElementById('status').textContent=ok?'本次未发现未代理的 WebRTC UDP 或数字 IP 候选。':'请核对下方 WebRTC 检测结果。'
    document.getElementById('result').textContent=JSON.stringify(r,null,2)
    document.title=ok?'WebRTC 本地检测通过':'WebRTC 本地检测需要复核'
  })()
  </script></html>`)
})
stun.bind(0,'127.0.0.1',()=>server.listen(0,'127.0.0.1',()=>{
  const url = 'http://127.0.0.1:'+server.address().port+'/'+id
  console.log(url)
}))
setTimeout(()=>process.exit(0), 90*1000).unref()
