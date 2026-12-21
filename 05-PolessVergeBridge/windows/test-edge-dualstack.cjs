'use strict'
// The probe serves one loopback page and two loopback STUN listeners.
// It copies only selected network fields into a temporary, unsigned-in Edge profile.
// Never launch a browser during Node's automatic test discovery.
if (process.env.NODE_TEST_CONTEXT || require.main!==module) return
if (process.argv.length!==3 || process.argv[2]!=='--run') {
  console.error('Optional local Edge test: node windows/test-edge-dualstack.cjs --run')
  process.exitCode=2
  return
}
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const dgram=require('node:dgram'),http=require('node:http'),crypto=require('node:crypto')
const {strict:assert}=require('node:assert'),{once}=require('node:events')
const run=require('node:util').promisify(require('node:child_process').execFile)
const real=path.join(process.env.LOCALAPPDATA,'Microsoft','Edge','User Data')
const exe=path.join(process.env['ProgramFiles(x86)'],'Microsoft','Edge','Application','msedge.exe')
const json=p=>JSON.parse(fs.readFileSync(p,'utf8'))
const results=[]
async function probe(name,control){
  const seed=crypto.randomBytes(16).toString('hex')
  const policy=json(path.join(real,name,'Preferences'))
  const global=json(path.join(real,'Local State'))
  const key=control?'control':name
  const dnsMode=global.dns_over_https.mode,rtc=policy.webrtc.ip_handling_policy
  const proxy=policy.proxy
  assert.equal(proxy.server,'http://127.0.0.1:17895')
  assert.equal(proxy.mode,'fixed_servers')
  assert.equal(proxy.bypass_list,'localhost;127.0.0.1;[::1]')
  assert.equal(rtc,'disable_non_proxied_udp')
  assert.equal(dnsMode,'off')
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'poless-rtc-'))
  const counts={ipv4:0,ipv6:0}
  const list=[]
  let report,pageLoaded=false,waiting=false
  const server=http.createServer((req,res)=>{
    const u=new URL(req.url,'http://127.0.0.1')
    if(req.headers.host!=='127.0.0.1:'+server.address().port||u.pathname!=='/'+seed)return res.writeHead(404).end()
    if(req.method==='POST'){
      const fields=['udp','tcp','numeric','mdns','done','errors']
      if(!fields.every(k=>/^\d{1,5}$/.test(u.searchParams.get(k)||'')))return res.writeHead(400).end()
      report=Object.fromEntries(fields.map(k=>[k,Number(u.searchParams.get(k))]))
      return res.writeHead(200).end('ok')
    }
    if(u.searchParams.has('hold')){waiting=true;return setTimeout(()=>res.writeHead(204).end(),7500)}
    pageLoaded=true
    res.writeHead(200,{'content-type':'text/html','cache-control':'no-store','content-security-policy':"default-src 'self'; script-src 'unsafe-inline'"})
    res.end('<!doctype html><img hidden src="?hold"><script>('+String(async urls=>{
      const result={udp:0,tcp:0,numeric:0,mdns:0,done:0,errors:0}
      let peer
      try{
        peer=new RTCPeerConnection({iceServers:urls.map(urls=>({urls}))})
        peer.createDataChannel('test')
        let done
        const gathering=new Promise(r=>{done=r})
        peer.onicecandidate=({candidate:c})=>{
          if(!c){result.done=1;done();return}
          if(c.protocol==='udp'||c.protocol==='tcp')result[c.protocol]++
          if(c.address?.endsWith('.local'))result.mdns++
          else if(c.address)result.numeric++
        }
        await peer.setLocalDescription(await peer.createOffer())
        await Promise.race([gathering,new Promise(r=>setTimeout(r,3000))])
      }catch{result.errors++}finally{peer?.close()}
      await fetch(location.pathname+'?'+new URLSearchParams(result),{method:'POST'})
    })+')('+JSON.stringify(['stun:127.0.0.1:'+list[0].address().port,'stun:[::1]:'+list[1].address().port])+')</script>')
  })
  try{
    for(const [family,local,trace] of [['udp4','127.0.0.1','ipv4'],['udp6','::1','ipv6']]){
      const s=dgram.createSocket(family)
      list.push(s)
      s.on('message',(pkt,src)=>{
        if(src.address===local&&pkt.length>=20&&pkt.readUInt16BE(0)===1&&pkt.readUInt32BE(4)===0x2112a442)counts[trace]++
      })
      s.bind(0,local)
      await once(s,'listening')
    }
    server.listen(0,'127.0.0.1');await once(server,'listening')
    fs.mkdirSync(path.join(temp,name))
    const experiments=(global.browser.enabled_labs_experiments||[]).filter(x=>x.startsWith('enable-quic@'))
    fs.writeFileSync(path.join(temp,'Local State'),JSON.stringify({dns_over_https:{mode:dnsMode},browser:{enabled_labs_experiments:experiments}}))
    const {server:address,mode,bypass_list}=proxy
    fs.writeFileSync(path.join(temp,name,'Preferences'),JSON.stringify({proxy:{server:address,mode,bypass_list},net:{network_prediction_options:policy.net.network_prediction_options},webrtc:{ip_handling_policy:control?'default':rtc}}))
    const trace=path.join(temp,'net.json')
    const out=await run(exe,['--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--user-data-dir='+temp,
      '--profile-directory='+name,'--log-net-log='+trace,'--dump-dom','--timeout=9500','http://127.0.0.1:'+server.address().port+'/'+seed],
      {windowsHide:true,timeout:28000,maxBuffer:1024*1024})
    const data=json(trace)
    const params=data.events.map(e=>e.params).filter(Boolean)
    if(!report)console.error({pageLoaded,waiting,stun:counts,page:out.stdout.includes('RTCPeerConnection'),consoleError:out.stderr.match(/(?:error|failed|syntax|denied|outside|refused|blocked|security|exception)\w*/gi)?.slice(-10)})
    assert.ok(report)
    const flags=[...new Set([data.polledData].flat().map(p=>p?.quicInfo?.quic_enabled).filter(v=>typeof v==='boolean'))]
    const entry={profile:key,isolated:true,loopbackOnly:true,policy:control?'default':rtc,
      proxyApplied:params.some(p=>String(p.new_config?.single_proxy||'').includes('127.0.0.1:17895')),
      dnsModes:[...new Set(params.map(p=>p.secure_dns_mode).filter(m=>m!==undefined))],
      quic:flags.length===1?flags[0]:null,rtc:report,stunPackets:counts}
    results.push(entry);console.log(JSON.stringify(entry))
  }finally{
    server.closeAllConnections();server.close()
    for(const s of list)try{s.close()}catch{}
    if(path.dirname(path.resolve(temp))===path.resolve(os.tmpdir())&&/^poless-rtc-[a-z0-9]{6}$/i.test(path.basename(temp))&&!fs.lstatSync(temp).isSymbolicLink())
      fs.rmSync(temp,{recursive:true,force:true,maxRetries:12,retryDelay:220})
  }
}
;(async()=>{
  const names=fs.readdirSync(real).filter(name=>/^(?:Default|Profile [1-9][0-9]*)$/.test(name)&&
    fs.existsSync(path.join(real,name,'Preferences'))).sort()
  assert.ok(names.length)
  await probe(names[0],true)
  for(const name of names)await probe(name,false)
  const control=results[0]
  const pass=results.length>1&&!!(control.rtc.udp&&control.stunPackets.ipv4&&control.stunPackets.ipv6)&&results.slice(1).every(x=>
    x.rtc.done===1&&!x.rtc.errors&&!x.rtc.udp&&!x.rtc.numeric&&!x.stunPackets.ipv4&&!x.stunPackets.ipv6&&
    x.proxyApplied&&x.quic===false&&x.dnsModes.length===1&&x.dnsModes[0]===0)
  console.log(JSON.stringify({passed:pass,profiles:names.length}))
  assert.ok(pass)
})().catch(e=>{console.error(e.name,e.code||'error',e.stack.split('\n').filter(l=>l.includes('test-edge-dualstack.cjs')).map(l=>l.replace(/.*cjs:/,'line ')));process.exitCode=1})
