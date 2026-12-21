'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {audit,allowlist,checkText}=require('../tools/audit.cjs')
const {outputs,templates}=require('../tools/prepare-profiles.cjs')
const source=path.resolve(__dirname,'..')
test('release metadata covers every file and pins the two templates and five derived profiles',()=>{
  const files=allowlist(source)
  assert.equal(audit(source).files,files.length)
  assert.ok(files.includes('LICENSE')&&files.includes('.gitattributes'))
  assert.equal(Object.keys(templates).length,2)
  assert.equal(Object.keys(outputs).length,5)
  for(const digest of Object.values({...templates,...outputs}))assert.match(digest,/^[a-f0-9]{64}$/)
  assert.ok(files.every(f=>!/\.(?:exe|dat|dll|zip|log|db|mmdb|lnk|bak)$/i.test(f)))
})
test('release scanner blocks secrets without displaying the value',()=>{
  const synthetic='z'.repeat(26)
  const cases=['gh'+'p_'+synthetic,'Bearer '+synthetic,'sec'+'ret: '+synthetic,
    JSON.stringify({password:synthetic}),'https://example.invalid/?token='+synthetic,
    'vmess'+ '://'+synthetic,'C:'+'\\Users\\'+synthetic+'\\AppData','\0'+synthetic]
  for(const content of cases){
    assert.throws(()=>checkText(content,'fixture.txt'),e=>!e.message.includes(synthetic))
  }
  assert.doesNotThrow(()=>checkText('{"password":"region"}','fixed label'))
})
test('strict audit rejects a local build tree, unknown files and missing source',t=>{
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'poless-release-'))
  t.after(()=>{
    assert.equal(path.dirname(path.resolve(d)),path.resolve(os.tmpdir()))
    assert.match(path.basename(d),/^poless-release-[\w-]{6}$/)
    assert.ok(!fs.lstatSync(d).isSymbolicLink())
    fs.rmSync(d,{recursive:true,force:true,maxRetries:5,retryDelay:100})
  })
  for(const rel of allowlist(source)){
    const dest=path.join(d,rel)
    fs.mkdirSync(path.dirname(dest),{recursive:true})
    fs.copyFileSync(path.join(source,rel),dest)
  }
  assert.equal(audit(source).sha256,audit(d,true).sha256)
  const unexpected=path.join(d,'settings.local')
  fs.writeFileSync(unexpected,'fixture')
  assert.throws(()=>audit(d,true),/Unlisted file/)
  fs.unlinkSync(unexpected)
  fs.mkdirSync(path.join(d,'build'))
  assert.throws(()=>audit(d,true),/Unlisted directory/)
  assert.doesNotThrow(()=>audit(d))
  fs.unlinkSync(path.join(d,'LICENSE'))
  assert.throws(()=>audit(d),/Missing file/)
})
test('optional online tools do not start automatically on import',()=>{
  const {spawnSync}=require('node:child_process')
  for(const rel of ['windows/edge-google.cjs','windows/test-edge-dualstack.cjs','windows/ice-test.cjs','tools/core-lab.cjs']){
    const child=spawnSync(process.execPath,['-e','require(process.argv[1])',path.join(source,rel)],{
      encoding:'utf8',windowsHide:true,timeout:4000,env:{...process.env,NODE_TEST_CONTEXT:''}})
    assert.equal(child.status,0)
    assert.equal(child.stdout,'')
    assert.equal(child.stderr,'')
  }
})
