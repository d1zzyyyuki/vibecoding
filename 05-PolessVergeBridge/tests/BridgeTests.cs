// Test-only partial class. The stock HTTP handler is exercised on ephemeral
// loopback sockets. No adapter, VPN, desktop, controller or registry calls.
using System;
using System.IO;
using System.Text;
using System.Net;
using System.Net.Sockets;
using System.Threading.Tasks;

internal static partial class PolessSubscription {
    internal static string TestNodes(bool open) {return Encoding.ASCII.GetString(NodeResponse(open));}
    internal static void TestRequest(TcpClient c) {
        profile=Encoding.ASCII.GetBytes("rules:\n  - MATCH,REJECT\n");
        if (!Capacity.WaitOne(2000)) throw new Exception("HTTP capacity");
        ProcessClient(c);
    }
}

internal static class BridgeTests {
    static int total;
    static void Check(bool pass,string label) {
        if (!pass) throw new Exception("Failed: "+label);
        total++;
    }
    static void Pair(Action<TcpClient,TcpClient> action){
        var s=new TcpListener(IPAddress.Loopback,0);
        try{
            s.ExclusiveAddressUse=true;
            s.Start(1);
            using(var a=new TcpClient(AddressFamily.InterNetwork)){
                a.Connect((IPEndPoint)s.LocalEndpoint);
                using(var b=s.AcceptTcpClient()){
                    a.NoDelay=b.NoDelay=true;
                    a.SendTimeout=a.ReceiveTimeout=b.SendTimeout=b.ReceiveTimeout=2500;
                    action(a,b);
                }
            }
        }finally{s.Stop();}
    }
    static void Http(string request,string code,bool body) {
        Pair(delegate(TcpClient client,TcpClient server){
            var t=Task.Run(()=>PolessSubscription.TestRequest(server));
            var stream=client.GetStream();
            byte[] bytes=Encoding.ASCII.GetBytes(request);
            stream.Write(bytes,0,bytes.Length);
            string result=new StreamReader(stream).ReadToEnd();
            Check(t.Wait(2500),"HTTP timeout");
            Check(result.StartsWith("HTTP/1.1 "+code+" ",StringComparison.Ordinal),"HTTP "+code);
            Check(result.Contains("MATCH,REJECT")==body,"response body");
            Check(result.Contains("Cache-Control: no-store")&&!result.Contains("Access-Control-Allow-Origin"),"private response");
        });
    }
    static void Socks(byte[] message,bool request,bool pass) {
        Pair(delegate(TcpClient client,TcpClient server){
            var t=PolessSubscription.ReadMessage(server.GetStream(),request);
            foreach(byte x in message)client.GetStream().WriteByte(x);
            if(pass)client.GetStream().WriteByte(59);
            client.Client.Shutdown(SocketShutdown.Send);
            Check(t.Wait(2500),"SOCKS framing timeout");
            byte[] got=t.Result;
            if(!pass){Check(got==null,"reject invalid SOCKS message");return;}
            Check(got!=null&&Convert.ToBase64String(got)==Convert.ToBase64String(message),"SOCKS bytes");
            Check(server.GetStream().ReadByte()==59,"application data preserved");
        });
    }
    static void Probe(bool forward) {
        var s=new TcpListener(IPAddress.Loopback,0);
        s.Start(1);
        try{
            int port=((IPEndPoint)s.LocalEndpoint).Port;
            var task=Task.Run(delegate(){
                using(var c=s.AcceptTcpClient()){
                    c.ReceiveTimeout=2200;
                    NetworkStream stream=c.GetStream();
                    var reader=new StreamReader(stream,Encoding.ASCII);
                    string line=reader.ReadLine();
                    string target=line.Split(' ')[1];
                    if(!target.StartsWith("127.0.0.1:",StringComparison.Ordinal))throw new IOException();
                    while(reader.ReadLine()!=""){}
                    byte[] ok=Encoding.ASCII.GetBytes("HTTP/1.1 200 Connection established\r\n\r\n");
                    stream.Write(ok,0,ok.Length);
                    if(!forward)return;
                    using(var dst=new TcpClient("127.0.0.1",int.Parse(target.Split(':')[1]))){
                        dst.ReceiveTimeout=2200;
                        var output=dst.GetStream();
                        string payload;
                        do{
                            payload=reader.ReadLine();
                            byte[] data=Encoding.ASCII.GetBytes(payload+"\r\n");
                            output.Write(data,0,data.Length);
                        }while(payload!="");
                        output.CopyTo(stream);
                    }
                }
            });
            Check(BridgeProbe.Through(port)==forward,"CONNECT must forward after 200");
            Check(task.Wait(3500),"loopback origin completed");
        }finally{s.Stop();}
    }
    sealed class HandoverFixture {
        internal bool client,core,guard,ready=false,network=true,wanted=true,stopFails=false,switchPort=false,ignoreProxyWrite=false;
        internal string proxy="";
        internal int port=17896,mixedOwner=0,edgeOwner=0;
        internal long clock=0,readyAt=-1,clientAt=-1,coreUntil=-1;
        internal int sets=0,stops=0,starts=0,freed=0,reads=0;
        internal string info="";
        internal HandoverPlan Make(bool standby=true){
            return new HandoverPlan{
                Standby=standby,
                RunningClient=()=>client||(clientAt>=0&&clock>=clientAt),
                RunningCore=()=>core||(coreUntil>=0&&clock<coreUntil),
                RunningGuard=()=>guard,
                ReadyBackup=()=>ready||(guard&&readyAt>=0&&clock>=readyAt),
                OwnNetwork=()=>network,
                ProxyWanted=()=>wanted,
                CurrentProxy=()=>{reads++;return proxy;},
                SetProxy=()=>{sets++;if(!ignoreProxyWrite)proxy="127.0.0.1:"+port;},
                StopGuard=()=>{stops++;if(stopFails)throw new IOException("guard stop");guard=false;},
                StartGuard=()=>{starts++;guard=true;readyAt=clock+1000;},
                SetFreePort=()=>{freed++;if(switchPort)port=port==17896?17897:17896;},
                OwnerMixed=()=>mixedOwner,
                OwnerEdge=()=>edgeOwner,
                Port=()=>port,
                Now=()=>clock,
                Sleep=ms=>clock+=ms,
                Info=s=>info=s
            };
        }
    }
    static void HandoverChecks(){
        var a=new HandoverFixture();
        Check(a.Make().Run()==HandoverOutcome.Takeover,"handover takeover");
        Check(a.sets==1&&a.proxy=="127.0.0.1:17896","handover sets managed proxy");
        Check(a.starts==1&&a.freed==1,"handover starts guard once");
        Check(HandoverPolicy.ExitCode(HandoverOutcome.Takeover)==0,"takeover exit zero");

        var sw=new HandoverFixture();sw.switchPort=true;
        Check(sw.Make().Run()==HandoverOutcome.Takeover,"handover 17897 takeover");
        Check(sw.port==17897&&sw.proxy=="127.0.0.1:17897","handover follows switched port");
        Check(sw.starts==1&&sw.sets==1,"handover switch starts and sets once");

        var t=new HandoverFixture();t.core=true;t.ready=true;
        Check(t.Make().Run()==HandoverOutcome.Timeout,"handover timeout");
        Check(t.clock==40000,"handover timeout boundary");
        Check(HandoverPolicy.ExitCode(HandoverOutcome.Timeout)==12,"timeout exit nonzero");
        Check(t.sets==0&&t.starts==0,"timeout makes no changes");

        var near=new HandoverFixture();near.coreUntil=37000;
        Check(near.Make().Run()==HandoverOutcome.Takeover,"handover just before limit");
        Check(near.clock>37000&&near.clock<40000,"handover near-limit time");

        var sf=new HandoverFixture();sf.guard=true;sf.stopFails=true;
        Check(sf.Make().Run()==HandoverOutcome.StopFailed,"stale guard stop failure");
        Check(sf.stops==1&&sf.starts==0&&sf.sets==0,"stop failure leaves state alone");
        Check(HandoverPolicy.ExitCode(HandoverOutcome.StopFailed)==13,"stop failure exit nonzero");

        var ss=new HandoverFixture();ss.guard=true;
        Check(ss.Make().Run()==HandoverOutcome.Takeover,"stale guard stop then takeover");
        Check(ss.stops==1&&ss.starts==1,"stale guard replaced once");

        var r=new HandoverFixture();r.client=true;
        Check(r.Make().Run()==HandoverOutcome.Reopened,"reopen detected at start");
        Check(r.sets==0&&r.starts==0&&HandoverPolicy.ExitCode(HandoverOutcome.Reopened)==10,"reopen leaves state");

        var r2=new HandoverFixture();r2.core=true;r2.clientAt=2000;
        Check(r2.Make().Run()==HandoverOutcome.Reopened,"reopen detected during handover");
        Check(r2.clock==2000&&r2.starts==0,"reopen during handover boundary");

        var pac=new HandoverFixture();pac.network=false;pac.ready=true;
        Check(pac.Make().Run()==HandoverOutcome.Preserved,"PAC preserved");
        Check(pac.sets==0&&pac.starts==0&&HandoverPolicy.ExitCode(HandoverOutcome.Preserved)==11,"PAC/no writes");

        var nw=new HandoverFixture();nw.wanted=false;
        Check(nw.Make().Run()==HandoverOutcome.Takeover,"proxy not wanted takeover");
        Check(nw.sets==0&&nw.starts==1,"proxy not wanted skips write");

        var late=new HandoverFixture();late.coreUntil=39800;late.ready=true;
        Check(late.Make().Run()==HandoverOutcome.Timeout,"late settle rechecks the deadline");
        Check(late.clock==40150&&late.sets==0&&late.reads==0,"late settle does not write proxy");

        var wf=new HandoverFixture();wf.ready=true;wf.ignoreProxyWrite=true;
        Check(wf.Make().Run()==HandoverOutcome.WriteFailed,"unobserved proxy write is rejected");
        Check(wf.sets==1&&wf.reads>=2&&wf.clock==1350,"bounded readback polls after write");
        Check(HandoverPolicy.ExitCode(HandoverOutcome.WriteFailed)==14,"write failure exit nonzero");

        long dclock=0;int dreads=0,dwrites=0;
        var delayed=new HandoverPlan{
            Standby=true,Now=()=>dclock,Sleep=ms=>dclock+=ms,Info=message=>{},
            RunningClient=()=>false,RunningCore=()=>false,RunningGuard=()=>false,ReadyBackup=()=>true,
            OwnNetwork=()=>true,ProxyWanted=()=>true,
            CurrentProxy=()=>{dreads++;return dreads<5?"":"127.0.0.1:17896";},
            SetProxy=()=>dwrites++,StopGuard=()=>{},StartGuard=()=>{},SetFreePort=()=>{},
            OwnerMixed=()=>0,OwnerEdge=()=>0,Port=()=>17896
        };
        Check(delayed.Run()==HandoverOutcome.Takeover,"delayed proxy readback succeeds");
        Check(dwrites==1&&dreads>=5&&dclock<40000,"delayed readback is bounded");

        long oclock=0;int ocalls=0,owrites=0;
        var other=new HandoverPlan{
            Standby=true,Now=()=>oclock,Sleep=ms=>oclock+=ms,Info=message=>{},
            RunningClient=()=>false,RunningCore=()=>false,RunningGuard=()=>false,ReadyBackup=()=>true,
            OwnNetwork=()=>++ocalls<=2,ProxyWanted=()=>true,
            CurrentProxy=()=>"",SetProxy=()=>owrites++,
            StopGuard=()=>{},StartGuard=()=>{},SetFreePort=()=>{},
            OwnerMixed=()=>0,OwnerEdge=()=>0,Port=()=>17896
        };
        Check(other.Run()==HandoverOutcome.Preserved,"another proxy during readback is preserved");
        Check(owrites==1&&ocalls>=3,"other proxy detected after write");

        Check(BridgePolicy.ReadMixedPort("mixed-port: 17896\r\n")==17896,"mixed port 17896");
        Check(BridgePolicy.ReadMixedPort("mixed-port: 17897\n")==17897,"mixed port 17897");
        bool bad=false;
        try{BridgePolicy.ReadMixedPort("mixed-port: 17895\n");}catch(InvalidDataException){bad=true;}
        Check(bad,"mixed port rejects 17895");
        bad=false;
        try{BridgePolicy.ReadMixedPort("mixed-port: 17896\nmixed-port: 17897\n");}catch(InvalidDataException){bad=true;}
        Check(bad,"mixed port rejects duplicates");
        const string mainCfg="mixed-port: 17896\r\nmode: rule\r\nport: 17895\r\nallow-lan: false\r\nipv6: false\r\n";
        Check(BridgePolicy.ValidMainConfig(mainCfg,17896),"main config valid");
        Check(!BridgePolicy.ValidMainConfig(mainCfg.Replace("allow-lan: false","allow-lan: true"),17896),"main config rejects LAN");
        Check(!BridgePolicy.ValidMainConfig(mainCfg.Replace("ipv6: false","ipv6: true"),17896),"main config rejects IPv6");
        Check(!BridgePolicy.ValidMainConfig(mainCfg,17897),"main config port mismatch");
        Check(!BridgePolicy.ValidMainConfig(mainCfg.Replace("mode: rule","mode: global"),17896),"main config mode");
    }
    public static int Main(string[] args){
        try{
            foreach(int p in new[]{0,-1,65536,1053,17895,17896,17897,17898,17899,17900,17953})
                Check(!BridgePolicy.UpstreamPort(p),"reject reserved port");
            foreach(int p in new[]{23456,40000,65535}) Check(BridgePolicy.UpstreamPort(p),"usable dynamic port");
            Check(BridgePolicy.MayClaim(1,"127.0.0.1:17896","",3),"managed port");
            Check(BridgePolicy.MayClaim(1,"http://127.0.0.1:17897","",3),"alternate port");
            Check(BridgePolicy.MayClaim(0,"","",1),"disabled");
            Check(!BridgePolicy.MayClaim(1,"127.0.0.1:9000","",3),"unrelated proxy");
            Check(!BridgePolicy.MayClaim(1,"127.0.0.1:17896","http://example.invalid/",3),"PAC");
            Check(!BridgePolicy.MayClaim(0,"","",9),"autodiscovery");
            Check(!BridgePolicy.MayClaim(1,"127.0.0.1:17896","",11),"auto detect with proxy");
            Check(!BridgePolicy.MayClaim(1,"127.0.0.1:17896\n","",3),"newline");
            const string settings="enable_silent_start: false\r\nauto_check_update: true\r\nenable_auto_launch: true\r\nother: true\r\n";
            string quiet=BridgePolicy.QuietStartup(settings);
            Check(quiet=="enable_silent_start: true\r\nauto_check_update: false\r\nenable_auto_launch: false\r\nother: true\r\n","quiet flags only");
            Check(BridgePolicy.QuietStartup(quiet)==quiet,"quiet settings are stable");
            foreach(string data in new[]{settings+settings,"",settings.Replace("false","null")}){
                try{BridgePolicy.QuietStartup(data);Check(false,"unsupported settings");}
                catch(InvalidDataException){Check(true,"bad settings");}
            }
            const string record="current: RPolessAI\nitems:\n- uid: RPolessAI\n  type: remote\n  file: RPolessAI.yaml\n  url: http://127.0.0.1:17898/poless.yaml\n";
            Check(BridgePolicy.LocalEntry(record,"RPolessAI","RPolessAI.yaml",true),"managed entry");
            Check(!BridgePolicy.LocalEntry(record+record,"RPolessAI","RPolessAI.yaml",true),"duplicate");
            Check(!BridgePolicy.LocalEntry(record.Replace("17898","18000")+record.Replace("RPolessAI","Other"),"RPolessAI","RPolessAI.yaml",true),"foreign active entry");
            Check(!BridgePolicy.LocalEntry(record.Replace("remote","local"),"RPolessAI","RPolessAI.yaml",true),"foreign type");
            string open=PolessSubscription.TestNodes(true),closed=PolessSubscription.TestNodes(false);
            Check(open.Contains("type: socks5")&&open.Contains("server: 127.0.0.1")&&open.Contains("port: 17899")&&open.Contains("udp: false"),"single relay");
            Check(closed.Contains("type: reject")&&!closed.Contains("server:")&&!closed.Contains("DIRECT"),"offline rejection");
            const string host="Host: 127.0.0.1:17898\r\n";
            const string get="GET /poless.yaml HTTP/1.1\r\n";
            Http(get+host+"\r\n","200",true);
            Http(get.Replace("GET","HEAD")+host+"\r\n","200",false);
            Http(get.Replace("GET","POST")+host+"\r\n","405",false);
            Http(get+"Host: example.invalid\r\n\r\n","403",false);
            Http(get+host+host+"\r\n","400",false);
            Http(get+host+"Origin: null\r\n\r\n","403",false);
            Http(get+host+"Content-Length: 1\r\n\r\n","403",false);
            Http(get+host+"Sec-Fetch-Site: cross-site\r\n\r\n","403",false);
            Http(get+host+"Transfer-Encoding: chunked\r\n\r\n","403",false);
            Http(get+host+" Bad: value\r\n\r\n","400",false);
            Http(get.Replace("poless.yaml","unknown")+host+"\r\n","404",false);
            Socks(new byte[]{5,1,0,1,127,0,0,1,1,187},true,true);
            Socks(new byte[]{5,1,0,3,3,97,46,98,0,80},true,true);
            Socks(new byte[]{5,1,0,4,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,1,187},true,true);
            Socks(new byte[]{5,0,0,1,0,0,0,0,0,0},false,true);
            Socks(new byte[]{5,5,0,1,0,0,0,0,0,0},false,true);
            Socks(new byte[]{5,1,0,3,4,97},true,false);
            Socks(new byte[]{5,1,0,3,0},true,false);
            Socks(new byte[]{5,3,0,1,127,0,0,1,0,80},true,false);
            Socks(new byte[]{5,1,0,1,127,0,0,1,0,0},true,false);
            Socks(new byte[]{5,0,0,1,0,0,0},false,false);
            Probe(true);Probe(false);
            HandoverChecks();
            foreach(string file in args){
                string safe=File.ReadAllText(file);
                Check(BridgePolicy.ValidStandby(safe),"offline profile");
                Check(!BridgePolicy.ValidStandby(safe.Replace("GEOSITE,google,REJECT","GEOSITE,google,DIRECT")),"safe Google");
                Check(!BridgePolicy.ValidStandby(safe.Replace("  - GEOSITE,google,REJECT","  - MATCH,DIRECT\n  - GEOSITE,google,REJECT")),"shadowing");
                Check(!BridgePolicy.ValidStandby(safe.Replace("rcode://refused","system")),"safe DNS");
            }
            Console.WriteLine("Offline Windows assertions passed: "+total);
            return 0;
        }catch(Exception ex){Console.Error.WriteLine(ex);return 1;}
    }
}
