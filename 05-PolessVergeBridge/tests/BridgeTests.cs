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
