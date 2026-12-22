'use strict'
// Local transform of two separately obtained, byte-pinned upstream templates.
// No remote downloads, application data or credentials are required.
const fs = require('node:fs')
const path = require('node:path')
const {createHash} = require('node:crypto')
const version = '9461a2c63b0887cfc7e1aec2e09f17fe443acdfb'
const templates = {
  'Combined-Profile.template.yaml': 'd6e1991df5cfd4a17bcba99aba2d95ad71a92ebf45f382afc5a1bc949f3a9415',
  'Safe-Direct.template.yaml': '921867d56817425474dce506be6784a8d267dd52b0c4be68b04e4b4191332991'
}
const outputs = {
  'Poless-Clash.yaml': '7dae0b9da855cef9a18826dc95f909b19d801a4da055d61f84d8845d43ded969',
  'Poless-Guard.yaml': '9f876b0568fec38ca583dd5626be3249c7282db32f88654c6f6eb5d5b080b4cb',
  'combined.tmpl.yaml': '926066996f5d2f4d4f40a483a60c6964cb9a2fac1486c2b25218b4f4dc5e5731',
  'LSafeLocal.yaml': 'a1801ae470ace9819aaca6cdee20b6dd17f02e22eeb635c58e496dde2c55d7cd',
  'safe-direct.yaml': '01cbd231162d5700dbfb62562958d76590cbf99910d3c3fc7f118891f36b94f8'
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const domestic = ['baidu.com','bdstatic.com','bdimg.com','baiducontent.com']
const core = ['openai.com','openai.org','chatgpt.com','chatgpt.livekit.cloud','oaistatic.com',
  'oaiusercontent.com','oaistatsig.com','auth0.openai.com','sora.com','chat.com']

function render(source, kind) {
  const safe = kind === 'standby' || kind === 'safe'
  const local = kind === 'standby' || kind === 'legacy'
  const full = kind === 'provider'
  const head = [
    '# Generated locally with EPower233/clash-ai-guard '+version,
    '# Rule mode. PolessVPN owns the only tunnel.',
    'mode: rule','allow-lan: false','tun: {enable: false}','ipv6: false','unified-delay: true',
    'geodata-mode: true','geodata-loader: memconservative','tcp-concurrent: true','geo-auto-update: false'
  ]
  if (local) head.push('bind-address: 127.0.0.1','port: 17895','mixed-port: 17896',
    'log-level: silent','profile: {store-selected: false, store-fake-ip: false}')
  if (full) head.push('proxy-providers:', '  Poless-Local:', '    type: http',
    '    url: http://127.0.0.1:17898/nodes.yaml','    path: ./proxy_providers/poless-local.yaml',
    '    proxy: DIRECT','    interval: 15','    size-limit: 4096','    health-check: {enable: false}',
    '    payload:', '      - {name: PolessVPN, type: reject}')
  else if (!safe) head.push('proxies:','  - name: PolessVPN','    type: socks5',
    '    server: 127.0.0.1','    port: '+(local?'__POLESS_PORT__':'17899'),'    udp: false')
  head.push('proxy-groups:')
  if (full) head.push('  - name: Poless','    type: select','    use: [Poless-Local]','    empty-fallback: REJECT')
  function group(name, items) {
    head.push('  - name: '+name,'    type: select','    proxies: ['+items+']')
  }
  if (!safe) {
    for (const name of ['AI','其他']) group(name,(full?'Poless':'PolessVPN')+', REJECT')
    group('DNS','其他')
  }
  group('广告拦截','PASS, REJECT')
  group('GLOBAL',safe?'DIRECT, REJECT':'其他, AI')

  const rows = source.split(/\r?\n/).filter(x=>x.trim()&&!/^\s*#/.test(x))
  const body = rows.slice(rows.indexOf('rule-providers:'))
  const out = [...head]
  let skipFake = false
  for (let line of body) {
    if (safe && line.startsWith('  fake-ip-range:')) skipFake = true
    if (line.startsWith('  default-nameserver:')) skipFake = false
    if (skipFake || (safe && /^    (?:interval|url):/.test(line))) continue
    if (safe && line==='    type: http') line='    type: file'
    if (safe && line==='  enhanced-mode: fake-ip') line='  enhanced-mode: redir-host'
    if (!local) line=line.replace('    path: ./ruleset/', '    path: ./ruleset/poless-')
    if (line==='  - RULE-SET,loyal-cncidr,DIRECT') line+=',no-resolve'
    if (line==='  - RULE-SET,loyal-private,DIRECT')
      out.push(...domestic.map(host=>'  - DOMAIN-SUFFIX,'+host+',DIRECT'))
    if (line.startsWith("    'rule-set:loyal-private':"))
      out.push(...domestic.map(host=>"    '+."+host+"': [system]"))
    line=line.replace(/^(    '(?:rule-set:loyal-private|geosite:private)':) .+$/,'$1 [system]')
      .replace('127.0.0.1:1053','127.0.0.1:17953').replace('198.18.0.1/16','198.19.0.1/16')
    out.push(line)
    if (line==='    payload:' && out.at(-4)==='  ai-core:')
      out.push(...core.map(host=>'      - DOMAIN-SUFFIX,'+host))
  }
  return out.join('\n')+'\n'
}

function prepare(input, output) {
  if (!input || !output || fs.existsSync(output)) throw Error('Provide an input directory and a new output directory')
  const [online,offline] = Object.entries(templates).map(([name,pin])=>{
    const file=path.join(input,name)
    const stat=fs.lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size>65536) throw Error('Unexpected template file')
    const bytes=fs.readFileSync(file)
    if (hash(bytes)!==pin) throw Error('Template mismatch: '+name+' (check commit and LF endings)')
    return bytes.toString('utf8')
  })
  const data = {
    'Poless-Clash.yaml': render(online,'provider'),
    'Poless-Guard.yaml': render(online,'relay'),
    'combined.tmpl.yaml': render(online,'legacy'),
    'LSafeLocal.yaml': render(offline,'safe'),
    'safe-direct.yaml': render(offline,'standby')
  }
  for (const [file, result] of Object.entries(data)) {
    if (hash(result)!==outputs[file]) throw Error('Output integrity check failed: '+file)
  }
  fs.mkdirSync(output,{mode:0o700})
  for (const [file, result] of Object.entries(data))
    fs.writeFileSync(path.join(output,file),result,{flag:'wx',mode:0o600})
}
module.exports={prepare,templates,outputs,version,render}
if (require.main===module) {
  try {
    prepare(process.argv[2],process.argv[3])
    console.log('Five local profiles reproduced and verified. No installed files changed.')
  } catch (e) {
    console.error(e.code || e.message)
    process.exitCode=1
  }
}
