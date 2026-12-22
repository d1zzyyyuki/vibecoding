using System;
using System.IO;
using System.Text;
using System.Net;
using System.Net.Sockets;
using System.Net.NetworkInformation;
using System.Threading;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Reflection;
using System.Text.RegularExpressions;

[assembly:AssemblyTitle("Clash AI Guard for PolessVPN")]
[assembly:AssemblyProduct("Clash AI Guard for PolessVPN")]
[assembly:AssemblyDescription("Local Mihomo profile selection and one-time Edge configuration")]
[assembly:AssemblyVersion("1.3.0.0")]

internal static class PolessGuard {
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    static readonly string Data = Path.Combine(Root,"data");
    static readonly string Core = Path.Combine(Root,"bin","mihomo.exe");
    static readonly string Scope = @"Local\ClashAIGuard_Poless_" + WindowsIdentity.GetCurrent().User.Value;
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
    const string CoreSha256 = "AE3AC5FFB692123E0AB06A0A2620A73381D945A5222ED9C3A843038E0C203DB0";
    static Process child;
    static int configuredPort=-1, lastOwner=-1;
    static int mixed=17896;
    static string lastStatus="";
    static DateTime nextEdgeAttempt=DateTime.MinValue;
    static EventWaitHandle quit;
    static string F(string name){ return Path.Combine(Root,name); }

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
                    if((p.Id!=lastOwner || port!=configuredPort) && !NegotiatesSocks(port))continue;
                    if(found!=0)throw new IOException("More than one Poless SOCKS listener");
                    found=port;owner=p.Id;
                }
            }
        }finally{foreach(Process p in ps)p.Dispose();}
        return found;
    }

    static void WriteFile(string path,string body){
        string tmp=path+".new";
        File.WriteAllText(tmp,body,Utf8);
        if(File.Exists(path))File.Replace(tmp,path,null);else File.Move(tmp,path);
    }
    static void Status(string message){
        if(message==lastStatus)return;
        try{WriteFile(F("status.txt"),DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss")+"\r\n"+message+"\r\n");lastStatus=message;}catch{}
    }
    static void StopChild(){
        if(child==null)return;
        try{if(!child.HasExited){child.Kill();child.WaitForExit(5000);}}catch(InvalidOperationException){}
        child.Dispose();child=null;configuredPort=-1;lastOwner=-1;
    }

    static bool IsEdgeRunning(){
        Process[] browsers=Process.GetProcessesByName("msedge");
        try{return browsers.Length>0;}finally{foreach(Process b in browsers)b.Dispose();}
    }

    static void ConfigureEdgeOnce(){
        string pending=F("edge.pending");
        if(!File.Exists(pending)||DateTime.UtcNow<nextEdgeAttempt)return;
        if(IsEdgeRunning())return;
        nextEdgeAttempt=DateTime.UtcNow.AddSeconds(15);
        string node=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"nodejs","node.exe");
        string action=File.ReadAllText(pending).Trim();
        if(action!="apply")throw new IOException("Unexpected Edge configuration action");
        ProcessStartInfo psi=new ProcessStartInfo(node,"\""+F("edge-settings.cjs")+"\" apply");
        psi.WorkingDirectory=Root;psi.UseShellExecute=false;psi.CreateNoWindow=true;
        psi.RedirectStandardError=true;psi.RedirectStandardOutput=true;
        using(Process op=Process.Start(psi)){
            if(!op.WaitForExit(20000)){op.Kill();throw new IOException("Edge configuration timed out");}
            if(op.ExitCode!=0){
                WriteFile(F("edge-status.txt"),"Waiting for Edge to close or a conflicting setting to be resolved. "+DateTime.Now.ToString("s"));
                return;
            }
        }
        File.Delete(pending);
        WriteFile(F("edge-status.txt"),"Applied and verified for Default and Profile 1 at "+DateTime.Now.ToString("s"));
    }

    static void ValidateCore(){
        using(var file=File.OpenRead(Core))using(var sha=SHA256.Create()){
            if(BitConverter.ToString(sha.ComputeHash(file)).Replace("-","")!=CoreSha256)throw new IOException("Unexpected Mihomo SHA256");
        }
    }
    static void StartProfile(int port,int pid){
        string cfg=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),@"io.github.clash-verge-rev.clash-verge-rev\config.yaml");
        var setting=Regex.Match(File.ReadAllText(cfg),@"(?m)^mixed-port: (1789[67])\r?$");
        if(!setting.Success)throw new IOException("Unknown local proxy port");
        mixed=int.Parse(setting.Groups[1].Value);
        string profile=Path.Combine(Data,"safe-runtime.yaml");
        string source=File.ReadAllText(Path.Combine(Data,port==0?"safe-direct.yaml":"combined.tmpl.yaml"),Utf8);
        if(!source.Contains("mixed-port: 17896")||!source.Contains("port: 17895"))throw new IOException("Invalid ingress template");
        if(port==0) {
            using(var hash=SHA256.Create()){
                string digest=BitConverter.ToString(hash.ComputeHash(Utf8.GetBytes(source))).Replace("-","");
                if(digest!=BridgeProfiles.Standby||!BridgePolicy.ValidStandby(source))
                    throw new IOException("Invalid offline standby profile");
            }
        }
        source=source.Replace("mixed-port: 17896","mixed-port: "+mixed);
        if(port!=0){
            if(!source.Contains("port: __POLESS_PORT__"))throw new IOException("Invalid proxy template");
            profile=Path.Combine(Data,"combined.yaml");
            source=source.Replace("__POLESS_PORT__",port.ToString());
        }
        ValidateCore();
        StopChild();
        WriteFile(profile,source);
        var psi=new ProcessStartInfo(Core,"-d \""+Data+"\" -f \""+profile+"\"");
        psi.WorkingDirectory=Data;psi.UseShellExecute=false;psi.CreateNoWindow=true;
        child=Process.Start(psi);configuredPort=port;lastOwner=pid;
        Status("Starting Mihomo");
        var startup=Stopwatch.StartNew();
        bool ready=false;
        while(!child.HasExited&&startup.ElapsedMilliseconds<22000){
            if(quit.WaitOne(160))return;
            var ports=Listeners(child.Id,false);
            if(ports.Contains(mixed)&&ports.Contains(BridgePolicy.Edge)&&
               BridgeProbe.Through(BridgePolicy.Edge)&&BridgeProbe.Through(mixed)){
                ready=true;break;
            }
        }
        if(!ready||child.HasExited){
            StopChild();
            throw new IOException("Mihomo did not pass both loopback probes");
        }
        Status("Profile: "+(port==0?"Safe Direct (AI blocked)":"Combined / PolessVPN SOCKS5 127.0.0.1:"+port)
            +"\r\nWindows: 127.0.0.1:"+mixed+"\r\nEdge: 127.0.0.1:17895\r\nMihomo PID: "+child.Id);
    }

    static int Main(string[] args){
        if(args.Length==1 && args[0]=="--stop"){
            try{using(var ev=EventWaitHandle.OpenExisting(Scope+"_quit"))ev.Set();}catch(WaitHandleCannotBeOpenedException){}
            return 0;
        }
        if(args.Length==1 && args[0]=="--probe"){
            try{
                ValidateCore();int owner;int port=FindPort(out owner);
                WriteFile(F("probe.txt"),"SOCKS5: "+port+" / PID: "+owner);
                return port!=0?0:2;
            }catch(Exception ex){WriteFile(F("probe.txt"),ex.GetType().Name+": "+ex.Message);return 1;}
        }
        bool standby=args.Length==1 && args[0]=="--standby";
        if(args.Length!=0&&!standby)return 2;
        bool fresh;
        using(Mutex single=new Mutex(true,Scope,out fresh)){
            if(!fresh)return 0;
            using(quit=new EventWaitHandle(false,EventResetMode.ManualReset,Scope+"_quit")){
                try {
                    int missing=0;
                    while(!quit.WaitOne(0)){
                        try{
                            int pid=0;
                            // A deliberate Verge quit must not silently undo a
                            // REJECT selection, or require Poless just to use DIRECT.
                            bool forceSafe=standby || File.Exists(F("safe-direct.flag"));
                            int port=forceSafe?0:FindPort(out pid);
                            if(port==0)missing++;else missing=0;
                            // Two observations prevent transient listener enumeration failures
                            // from forcing a change of profile. The active AI group has no DIRECT.
                            if(child==null||child.HasExited||forceSafe||port!=0||missing>=2)
                                if(child==null||child.HasExited||configuredPort!=port||pid!=lastOwner)
                                    StartProfile(port,pid);
                            if(!standby&&!quit.WaitOne(0)) {
                                try{ConfigureEdgeOnce();}
                                catch(Exception ex){WriteFile(F("edge-status.txt"),"Waiting: "+ex.GetType().Name);}
                            }
                            quit.WaitOne(1800);
                        }catch(Exception ex){
                            StopChild();
                            Status("Traffic blocked. "+ex.GetType().Name+": "+ex.Message);
                            quit.WaitOne(5000);
                        }
                    }
                }finally{StopChild();Status("Stopped");}
            }
        }
        return 0;
    }
}
