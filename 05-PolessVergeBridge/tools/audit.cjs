'use strict'
// Local release guard. Reject unknown paths and likely credentials without
// echoing the matching bytes. This complements a manual review of the diff.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const root=path.resolve(__dirname,'..')
function allowlist(folder){
  const lines=fs.readFileSync(path.join(folder,'.gitignore'),'utf8').split(/\r?\n/)
    .filter(l=>l.trim()&&!l.startsWith('#'))
  if(lines.shift()!=='*'||lines.some(l=>!/^!\/(?:[\w.-]+\/)?[\w.-]+\/?$/.test(l)||
      l.includes('..')||l.includes('/./')))throw Error('Expected explicit default-deny allowlist')
  const files=lines.filter(l=>!l.endsWith('/')).map(l=>l.slice(2)).sort()
  if(new Set(files.map(s=>s.toLowerCase())).size!==files.length)throw Error('Duplicate path')
  for(const name of files)if(!/^(?:(?:\.gitignore|\.gitattributes|LICENSE|README\.md|CHANGELOG\.md)|docs\/[A-Z-]+\.md|examples\/blocked\.example\.yaml|regions\/catalog\.json|(?:regions|tests|windows|tools)\/[\w.-]+\.(?:js|cjs|cs|cmd|ps1))$/.test(name))
    throw Error('Unexpected file type in allowlist')
  return files
}
const checks=[
  [/-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/,'private key'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[\w]{25,}|sk-[\w-]{24,}|AKIA[A-Z0-9]{16})\b/,'access token'],
  [/(?:^|\s)Bearer\s+[A-Za-z0-9._~+/=-]{16,}/i,'authorization value'],
  [/\b(?:ss|ssr|vless|vmess|trojan|tuic|hysteria2|anytls):\/\/[^\s'"]+/i,'proxy share link'],
  [/\bhttps?:\/\/[^/\s'"<>]*:[^/\s'"<>]+@/i,'URL login'],
  [/[?&](?:token|access_token|authkey|api_key|key|signature)=[a-z0-9%._~-]{8,}/i,'signed URL'],
  [/\b[A-Z]:[\\/]+Users[\\/]+(?!Public[\\/])[^\\/\r\n]+[\\/]/i,'absolute user path'],
  [/\bS-1-5-21-(?:\d+-){3}\d+\b/i,'Windows account'],
  [/^ *(?:secret|token|password|api[_-]?key|authorization|cookie)["']?\s*:\s*['"]?[a-z0-9+_./=-]{12,}/im,'configuration secret'],
  [/["'](?:secret|password|api[_-]?key|access_token|authorization|cookie)["']\s*:\s*["'][^"'\n]{10,}["']/i,'JSON secret'],
  [/\b(?:eyJ[A-Za-z0-9_-]{12,})\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{10,}/,'session token'],
  [/["'](?:flutter\.)?(?:nodes_cache_v\d+|flutter_secure_storage|selected_node_id)["']\s*:/,'private application data']
]
function checkText(text,rel){
  if(text.includes('\0'))throw Error('Binary content in '+rel)
  for(const [rule,label] of checks)if(rule.test(text))throw Error('Possible '+label+' in '+rel)
}
function audit(folder=root,strict=false){
  if(fs.lstatSync(folder).isSymbolicLink())throw Error('Linked source root')
  const files=allowlist(folder),found=new Map()
  const dirs=new Set(files.filter(s=>s.includes('/')).map(s=>s.split('/')[0]))
  function visit(dir){
    for(const item of fs.readdirSync(dir,{withFileTypes:true})){
      const file=path.join(dir,item.name)
      const rel=path.relative(folder,file).split(path.sep).join('/')
      if(item.isSymbolicLink())throw Error('Linked source path')
      if(item.isDirectory()){
        if(!strict&&['build','.git'].includes(rel))continue
        if(!dirs.has(rel))throw Error('Unlisted directory')
        visit(file)
      }else{
        if(!item.isFile()||!files.includes(rel))throw Error('Unlisted file')
        const stat=fs.lstatSync(file)
        if(stat.size>262144||!stat.size||stat.nlink!==1)throw Error('Unsafe file metadata in '+rel)
        const data=fs.readFileSync(file)
        const text=new TextDecoder('utf-8',{fatal:true}).decode(data)
        checkText(text,rel)
        if(rel==='examples/blocked.example.yaml'&&(!/^  - MATCH,REJECT\r?$/m.test(text)||
           /^  - (?:MATCH,(?!REJECT)|(?:DOMAIN|IP-|GEO|RULE-SET))/m.test(text)))throw Error('Unexpected example routing')
        if(rel.endsWith('.ps1')&&/[^\x00-\x7f]/.test(text)&&!data.subarray(0,3).equals(Buffer.from([239,187,191])))
          throw Error('Windows PowerShell needs a UTF-8 BOM in '+rel)
        found.set(rel,crypto.createHash('sha256').update(data).digest('hex'))
      }
    }
  }
  visit(folder)
  for(const file of files)if(!found.has(file))throw Error('Missing file '+file)
  const manifest=files.map(file=>found.get(file)+'  '+file+'\n').join('')
  return {files:files.length,sha256:crypto.createHash('sha256').update(manifest).digest('hex'),manifest}
}
module.exports={allowlist,audit,checkText}
if(require.main===module){
  try{
    const args=process.argv.slice(2)
    if(args.some(x=>!['--strict','--manifest'].includes(x)))throw Error('Expected --strict or --manifest')
    const report=audit(root,args.includes('--strict'))
    if(args.includes('--manifest'))process.stdout.write(report.manifest)
    else console.log('Source audit passed: '+report.files+' files, manifest SHA-256 '+report.sha256)
  }catch(e){
    console.error(e.code||e.message)
    process.exitCode=1
  }
}
