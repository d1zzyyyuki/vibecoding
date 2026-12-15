'use strict'
// Pure Verge per-profile transform. The existing network settings and all rules are left in place.
const {list,local,marker}=require('./regions.cjs')
const payload=list.map(({name,code})=>({name,type:'socks5',server:'127.0.0.1',port:local,username:code,password:marker,udp:false}))
function main(config,profileName){
  var localProvider=config["proxy-providers"]&&config["proxy-providers"]["Poless-Local"];
  if(!localProvider||localProvider.url!=="http://127.0.0.1:17898/nodes.yaml")return config;
  var groups=config["proxy-groups"]||[];
  for(var i=0;i<groups.length;i++){
    if(groups[i].name!=="Poless"||groups[i].type!=="select")continue;
    config["proxy-providers"]["Poless-Regions"]={type:"inline",payload:payload,"health-check":{enable:false}};
    groups[i].use=["Poless-Local","Poless-Regions"];
    groups[i]["empty-fallback"]="REJECT";
    break;
  }
  return config;
}
const script='// PolessVPN Windows regions | local only | v1\n'+main.toString().replace('payload:payload','payload:'+JSON.stringify(payload,null,2))+'\n'
module.exports={main,script}
if(require.main===module)require('node:fs').writeFileSync(require('node:path').join(__dirname,'sExtPolessAI.js'),script)
