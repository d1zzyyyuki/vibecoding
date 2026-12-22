using System;
using System.IO;
using System.Text;
using System.Net;
using System.Net.Sockets;
using System.Net.NetworkInformation;
using System.Threading;
using System.Threading.Tasks;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Reflection;

[assembly:AssemblyTitle("PolessVPN local subscription for Clash Verge")]
[assembly:AssemblyDescription("Only serves the local rules profile and current loopback proxy on 127.0.0.1")]
[assembly:AssemblyVersion("2.2.0.0")]

internal static partial class PolessSubscription {
    const int Port = BridgePolicy.Subscription;
    const int RelayPort = BridgePolicy.Relay;
    static readonly SemaphoreSlim Connections = new SemaphoreSlim(768,768);
    const string Address = "127.0.0.1:17898";
    static readonly string Scope = @"Local\PolessClashSubscription_" + WindowsIdentity.GetCurrent().User.Value;
    static readonly Semaphore Capacity = new Semaphore(8, 8);
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
    static byte[] profile;
    static readonly object DiscoveryLock = new object();
    static int verifiedPort,verifiedOwner,verifiedAt;
    [DllImport("iphlpapi.dll", SetLastError=true)]
    static extern uint GetExtendedTcpTable(byte[] table,ref int size,bool sorted,int af,int type,int reserved);
    [DllImport("iphlpapi.dll", SetLastError=true)]
    static extern uint GetExtendedUdpTable(byte[] table,ref int size,bool sorted,int af,int type,int reserved);

    // Only loopback listeners of the given PID. No active connection table or controller API.
    static List<int> Listeners(int pid,bool udp){
        int size=32768;
        for(int attempt=0;attempt<4;attempt++) {
            byte[] b=new byte[size];
            uint code=udp?GetExtendedUdpTable(b,ref size,false,2,1,0):GetExtendedTcpTable(b,ref size,false,2,3,0);
            if(code==122)continue;
            if(code!=0)throw new IOException("Listener table unavailable "+code);
            int rows=BitConverter.ToInt32(b,0), step=udp?12:24;
            if(rows<0||rows>(b.Length-4)/step)throw new IOException("Malformed listener table");
            List<int> ret=new List<int>();
            for(int i=0;i<rows;i++){
                int p=4+i*step;
                if(BitConverter.ToInt32(b,p+step-4)!=pid)continue;
                int addr=p+(udp?0:4);
                if(BitConverter.ToUInt32(b,addr)!=0x0100007Fu)continue;
                int port=(b[addr+4]<<8)|b[addr+5];
                if(port>0&&!ret.Contains(port))ret.Add(port);
            }
            return ret;
        }
        throw new IOException("Network changed during discovery");
    }

    static bool NegotiatesSocks(int port){
        try {
            using(TcpClient c=new TcpClient(AddressFamily.InterNetwork)){
                c.SendTimeout=1200; c.ReceiveTimeout=1200;
                var connect=c.ConnectAsync(IPAddress.Loopback,port);
                if(!connect.Wait(1500)||!c.Connected)return false;
                using(NetworkStream s=c.GetStream()){
                    s.Write(new byte[]{5,1,0},0,3);
                    return s.ReadByte()==5 && s.ReadByte()==0;
                }
            }
        }catch{return false;}
    }

    static int FindPort(out int owner){
        owner=0;
        bool tunnel=false;
        foreach(NetworkInterface nic in NetworkInterface.GetAllNetworkInterfaces()){
            if(nic.Name.Equals("PolessVPN",StringComparison.OrdinalIgnoreCase)&&nic.OperationalStatus==OperationalStatus.Up){
                tunnel=true;break;
            }
        }
        if(!tunnel)return 0;
        int found=0;
        Process[] ps=Process.GetProcessesByName("poless_core");
        try{
            foreach(Process p in ps){
                // The installed PolessVPN service runs the core in Windows session 0.
                if(p.SessionId!=0)continue;
                List<int> udp=Listeners(p.Id,true);
                foreach(int port in Listeners(p.Id,false)){
                    if(!BridgePolicy.UpstreamPort(port)||!udp.Contains(port))continue;
                    if(!NegotiatesSocks(port))continue;
                    if(found!=0)throw new IOException("More than one Poless SOCKS listener");
                    found=port;owner=p.Id;
                }
            }
        }finally{foreach(Process p in ps)p.Dispose();}
        return found;
    }



    // Keep the cached YAML independent of the core's ephemeral port. Even when the
    // provider cannot refresh, no cached node can dial an obsolete Poless port.
    static int Discover(out int pid) {
        lock(DiscoveryLock) {
            int tick = Environment.TickCount;
            if(verifiedAt==0 || unchecked((uint)(tick-verifiedAt)) >= (verifiedPort==0 ? 250u : 750u)) {
                try {verifiedPort=FindPort(out verifiedOwner);}
                catch {verifiedPort=0;verifiedOwner=0;}
                verifiedAt=tick;
            }
            pid=verifiedOwner; return verifiedPort;
        }
    }
    static byte[] Nodes() {
        int pid;
        return NodeResponse(Discover(out pid)!=0);
    }
    static byte[] NodeResponse(bool connected) {
        string egress = !connected
            ? "    type: reject\r\n"
            : "    type: socks5\r\n    server: 127.0.0.1\r\n    port: " + RelayPort + "\r\n    udp: false\r\n";
        return Utf8.GetBytes("proxies:\r\n  - name: PolessVPN\r\n"+egress);
    }
    static async Task<bool> ReadExact(NetworkStream s,byte[] bytes){
        int have=0;
        while(have<bytes.Length){
            int n=await s.ReadAsync(bytes,have,bytes.Length-have).ConfigureAwait(false);
            if(n==0)return false;
            have+=n;
        }
        return true;
    }
    static async Task Pump(TcpClient from,TcpClient to) {
        try {
            await from.GetStream().CopyToAsync(to.GetStream(),32768).ConfigureAwait(false);
            to.Client.Shutdown(SocketShutdown.Send);
        } catch {try {from.Close();to.Close();} catch {}}
    }
    static bool StillPoless(int pid,int port) {
        if(!BridgePolicy.UpstreamPort(port))return false;
        using(var p=Process.GetProcessById(pid)){
            if(p.SessionId!=0||!p.ProcessName.Equals("poless_core",StringComparison.OrdinalIgnoreCase))return false;
        }
        bool up=false;
        foreach(var nic in NetworkInterface.GetAllNetworkInterfaces())
            if(nic.Name.Equals("PolessVPN",StringComparison.OrdinalIgnoreCase)&&nic.OperationalStatus==OperationalStatus.Up){up=true;break;}
        return up && Listeners(pid,false).Contains(port) && Listeners(pid,true).Contains(port);
    }
    // Consume only the SOCKS message. Application data may already be queued
    // after it. In particular, the CONNECT response belongs under the same
    // deadline as the greeting or a stalled upstream can exhaust the relay.
    internal static async Task<byte[]> ReadMessage(NetworkStream stream,bool request) {
        byte[] head=new byte[4];
        if(!await ReadExact(stream,head)||head[0]!=5||head[2]!=0)return null;
        if(request?head[1]!=1:head[1]>8)return null;
        int type=head[3];
        if(type!=1&&type!=3&&type!=4)return null;
        int count=type==1?4:16;
        if(type==3){
            var size=new byte[1];
            if(!await ReadExact(stream,size)||size[0]==0)return null;
            count=size[0];
        }
        var endpoint=new byte[count+2];
        if(!await ReadExact(stream,endpoint))return null;
        if(request&&endpoint[count]==0&&endpoint[count+1]==0)return null;
        int offset=type==3?5:4;
        var message=new byte[offset+endpoint.Length];
        Buffer.BlockCopy(head,0,message,0,4);
        if(type==3)message[4]=(byte)count;
        Buffer.BlockCopy(endpoint,0,message,offset,endpoint.Length);
        return message;
    }
    static async Task Relay(TcpClient local) {
        try {
            using(local)
            using(var upstream=new TcpClient(AddressFamily.InterNetwork)){
                if(!IPAddress.Loopback.Equals(((IPEndPoint)local.Client.RemoteEndPoint).Address))return;
                local.NoDelay=true;upstream.NoDelay=true;
                using(var timer=new Timer(_=>{try{local.Close(); upstream.Close();}catch{}},null,12000,Timeout.Infinite)){
                    var input=local.GetStream();
                    byte[] hello=new byte[2];
                    if(!await ReadExact(input,hello)||hello[0]!=5||hello[1]==0)return;
                    byte[] methods=new byte[hello[1]];
                    if(!await ReadExact(input,methods)||Array.IndexOf(methods,(byte)0)<0)return;
                    int pid;
                    int port=Discover(out pid);
                    if(port==0)return;
                    await upstream.ConnectAsync(IPAddress.Loopback,port);
                    // Check the socket owner after connecting and before disclosing the target.
                    if(!StillPoless(pid,port))return;
                    var output=upstream.GetStream();
                    await output.WriteAsync(new byte[]{5,1,0},0,3);
                    if(!await ReadExact(output,hello)||hello[0]!=5||hello[1]!=0)return;
                    await input.WriteAsync(hello,0,2);
                    byte[] req=await ReadMessage(input,true);
                    if(req==null||!StillPoless(pid,port))return;
                    await output.WriteAsync(req,0,req.Length);
                    byte[] reply=await ReadMessage(output,false);
                    if(reply==null)return;
                    await input.WriteAsync(reply,0,reply.Length);
                    if(reply[1]!=0)return;
                }
                var a=Pump(local,upstream);
                var b=Pump(upstream,local);
                await Task.WhenAny(a,b);
                await Task.WhenAny(Task.WhenAll(a,b),Task.Delay(15000));
            }
        } catch {} finally {Connections.Release();}
    }
    static void AcceptRelays(object state) {
        var listener=(TcpListener)state;
        int failures=0;
        for(;;) {
            try{
                TcpClient c=listener.AcceptTcpClient();
                failures=0;
                if(!Connections.Wait(0)){c.Close();continue;}
                Task.Run(()=>Relay(c));
            }catch(ObjectDisposedException){return;}
            catch(InvalidOperationException){return;}
            catch(SocketException){
                // An aborted connect must not leave a listening but unattended
                // socket behind. On persistent error both sockets are released
                // so the supervising launcher can restart the companion.
                if(++failures>=10){listener.Stop();return;}
                Thread.Sleep(120);
            }
        }
    }
    static void Reply(NetworkStream stream,string status,string name,byte[] payload,bool head) {
        string header = "HTTP/1.1 " + status + "\r\n" +
            "Connection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n" +
            "Cross-Origin-Resource-Policy: same-origin\r\n" +
            "Content-Type: application/yaml; charset=utf-8\r\n" +
            (name==null ? "" : "Content-Disposition: attachment; filename=\"" + name + "\"\r\nProfile-Update-Interval: 1\r\n") +
            "Content-Length: " + payload.Length + "\r\n\r\n";
        byte[] bytes = Encoding.ASCII.GetBytes(header);
        stream.Write(bytes,0,bytes.Length);
        if (!head && payload.Length!=0) stream.Write(payload,0,payload.Length);
    }

    static void ProcessClient(object obj) {
        try {
            using (TcpClient client=(TcpClient)obj) {
                if (!IPAddress.IsLoopback(((IPEndPoint)client.Client.RemoteEndPoint).Address)) return;
                client.ReceiveTimeout = 2000;
                client.SendTimeout = 2500;
                using (NetworkStream stream=client.GetStream()) {
                    byte[] bytes=new byte[8192];
                    int len=0;
                    string data="";
                    Stopwatch time=Stopwatch.StartNew();
                    while(len<bytes.Length && time.ElapsedMilliseconds < 3000) {
                        int n=stream.Read(bytes,len,bytes.Length-len);
                        if(n==0)return;
                        len+=n;
                        data=Encoding.ASCII.GetString(bytes,0,len);
                        if(data.Contains("\r\n\r\n"))break;
                    }
                    byte[] empty=new byte[0];
                    if(!data.EndsWith("\r\n\r\n")||data.IndexOf("\r\n\r\n",StringComparison.Ordinal)!=data.Length-4) {
                        Reply(stream,"400 Bad Request",null,empty,true); return;
                    }
                    string[] lines=data.Split(new string[]{"\r\n"},StringSplitOptions.None);
                    string[] req=lines[0].Split(' ');
                    if(req.Length!=3 || (req[2]!="HTTP/1.1" && req[2]!="HTTP/1.0")){
                        Reply(stream,"400 Bad Request",null,empty,true);return;
                    }
                    bool head=req[0]=="HEAD";
                    if(!head && req[0]!="GET"){Reply(stream,"405 Method Not Allowed",null,empty,true);return;}
                    int hosts=0;
                    for(int i=1;i<lines.Length-2;i++){
                        int j=lines[i].IndexOf(':');
                        if(j<1){Reply(stream,"400 Bad Request",null,empty,true);return;}
                        string field=lines[i].Substring(0,j).ToLowerInvariant();
                        if(field!=field.Trim()||field.IndexOfAny(new[]{' ','\t','\0'})>=0){
                            Reply(stream,"400 Bad Request",null,empty,true);return;
                        }
                        string value=lines[i].Substring(j+1).Trim();
                        if(field=="host") {
                            if(value!=Address){Reply(stream,"403 Forbidden",null,empty,true);return;}
                            hosts++;
                        }
                        if(field=="origin" || (field=="sec-fetch-site" && value!="none" && value!="same-origin") ||
                           field=="transfer-encoding" || (field=="content-length" && value!="0")){
                            Reply(stream,"403 Forbidden",null,empty,true);return;
                        }
                    }
                    if(hosts!=1){Reply(stream,"400 Bad Request",null,empty,true);return;}
                    switch(req[1]) {
                        case "/poless.yaml": Reply(stream,"200 OK","Poless-Clash.yaml",profile,head);break;
                        case "/nodes.yaml": Reply(stream,"200 OK","Poless-Nodes.yaml",Nodes(),head);break;
                        default: Reply(stream,"404 Not Found",null,empty,true);break;
                    }
                }
            }
        } catch(IOException) {} catch(SocketException) {} catch(ObjectDisposedException) {}
        finally {Capacity.Release();}
    }
    static int Main(string[] args) {
        if(args.Length==1 && args[0]=="--stop"){
            try{using(var ev=EventWaitHandle.OpenExisting(Scope+"_stop"))ev.Set();}
            catch(WaitHandleCannotBeOpenedException){}
            return 0;
        }
        if(args.Length!=0)return 2;
        bool first;
        using(var single=new Mutex(true,Scope,out first)) {
            if(!first)return 0;
            using(var done=new EventWaitHandle(false,EventResetMode.ManualReset,Scope+"_stop")){
                using(var s=Assembly.GetExecutingAssembly().GetManifestResourceStream("ClashProfile"))
                using(var b=new MemoryStream()){s.CopyTo(b);profile=b.ToArray();}
                TcpListener listener=new TcpListener(IPAddress.Loopback,Port);
                TcpListener relay=new TcpListener(IPAddress.Loopback,RelayPort);
                try {
                    relay.ExclusiveAddressUse=true;
                    relay.Start(128);
                    var acceptThread=new Thread(AcceptRelays);acceptThread.IsBackground=true;acceptThread.Start(relay);
                    listener.ExclusiveAddressUse=true;
                    listener.Start(16);
                    while(!done.WaitOne(0)) {
                        IAsyncResult op=listener.BeginAcceptTcpClient(null,null);
                        using(WaitHandle ready=op.AsyncWaitHandle) {
                            int signal;
                            do{
                                signal=WaitHandle.WaitAny(new WaitHandle[]{done,ready},1000);
                                if(!acceptThread.IsAlive)return 3;
                            }while(signal==WaitHandle.WaitTimeout);
                            if(signal==0)break;
                            TcpClient c=listener.EndAcceptTcpClient(op);
                            if(!Capacity.WaitOne(0)){c.Close(); continue;}
                            if(!ThreadPool.QueueUserWorkItem(ProcessClient,c)){Capacity.Release();c.Close();}
                        }
                    }
                }catch(SocketException){return 3;}catch(ObjectDisposedException){return 3;}
                finally{listener.Stop();relay.Stop();}
            }
        }
        return 0;
    }
}
