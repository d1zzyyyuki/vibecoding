// PolessVPN Windows regions | local only | v1
function main(config,profileName){
  var localProvider=config["proxy-providers"]&&config["proxy-providers"]["Poless-Local"];
  if(!localProvider||localProvider.url!=="http://127.0.0.1:17898/nodes.yaml")return config;
  var groups=config["proxy-groups"]||[];
  for(var i=0;i<groups.length;i++){
    if(groups[i].name!=="Poless"||groups[i].type!=="select")continue;
    config["proxy-providers"]["Poless-Regions"]={type:"inline",payload:[
  {
    "name": "日本 · JP",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "JP",
    "password": "region",
    "udp": false
  },
  {
    "name": "新加坡 · SG",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "SG",
    "password": "region",
    "udp": false
  },
  {
    "name": "香港 · HK",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "HK",
    "password": "region",
    "udp": false
  },
  {
    "name": "台湾 · TW",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "TW",
    "password": "region",
    "udp": false
  },
  {
    "name": "韩国 · KR",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "KR",
    "password": "region",
    "udp": false
  },
  {
    "name": "越南 · VN",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "VN",
    "password": "region",
    "udp": false
  },
  {
    "name": "菲律宾 · PH",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "PH",
    "password": "region",
    "udp": false
  },
  {
    "name": "马来西亚 · MY",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "MY",
    "password": "region",
    "udp": false
  },
  {
    "name": "泰国 · TH",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "TH",
    "password": "region",
    "udp": false
  },
  {
    "name": "印度 · IN",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "IN",
    "password": "region",
    "udp": false
  },
  {
    "name": "美国 · US",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "US",
    "password": "region",
    "udp": false
  },
  {
    "name": "巴西 · BR",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "BR",
    "password": "region",
    "udp": false
  },
  {
    "name": "阿根廷 · AR",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "AR",
    "password": "region",
    "udp": false
  },
  {
    "name": "加拿大 · CA",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "CA",
    "password": "region",
    "udp": false
  },
  {
    "name": "乌克兰 · UA",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "UA",
    "password": "region",
    "udp": false
  },
  {
    "name": "瑞士 · CH",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "CH",
    "password": "region",
    "udp": false
  },
  {
    "name": "土耳其 · TR",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "TR",
    "password": "region",
    "udp": false
  },
  {
    "name": "德国 · DE",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "DE",
    "password": "region",
    "udp": false
  },
  {
    "name": "英国 · GB",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "GB",
    "password": "region",
    "udp": false
  },
  {
    "name": "俄罗斯 · RU",
    "type": "socks5",
    "server": "127.0.0.1",
    "port": 17900,
    "username": "RU",
    "password": "region",
    "udp": false
  }
],"health-check":{enable:false}};
    groups[i].use=["Poless-Local","Poless-Regions"];
    groups[i]["empty-fallback"]="REJECT";
    break;
  }
  return config;
}
