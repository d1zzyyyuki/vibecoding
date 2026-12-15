'use strict'
const {strict:assert}=require('node:assert')
const fs=require('node:fs'),path=require('node:path')
const records=require('./catalog.json')
const list=records.map(([code,zh])=>({code,zh,name:zh+' · '+code}))
const byName=new Map(list.map(p=>[p.name,p.code]))
const byCode=new Map(list.map(p=>[p.code,p.name]))
assert.equal(list.length,20);assert.equal(byName.size,20);assert.equal(byCode.size,20)
const local=17900,upstream=17899
const marker='region'
function generate(disabled=false,port=local) {
  return list.map(({name,code})=>{
    assert.ok(/^[\p{Script=Han}]{2,10} · [A-Z]{2}$/u.test(name))
    return "  - {name: '"+name+"', type: "+(disabled?'reject':"socks5, server: 127.0.0.1, port: "+port+", username: '"+code+"', password: '"+marker+"', udp: false")+"}\r\n"
  }).join('')
}
if(require.main===module){
  for(const off of [false,true]){
    const contents=generate(off)
    assert.ok(Buffer.byteLength(contents)+180<4096)
    fs.writeFileSync(path.join(__dirname,off?'closed.txt':'open.txt'),contents)
  }
}
module.exports={byName,byCode,list,generate,local,upstream,marker}
