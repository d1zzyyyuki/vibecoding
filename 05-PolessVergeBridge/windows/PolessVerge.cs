using System;
using System.Net;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Threading;
using System.Security.Cryptography;
using System.Security.Principal;
using Microsoft.Win32;
using System.Reflection;
using System.Text.RegularExpressions;
using System.Runtime.InteropServices;

[assembly:AssemblyTitle("Clash AI Guard • PolessVPN and Clash Verge")]
[assembly:AssemblyVersion("1.1.0.0")]

// One login shortcut, one owner of the system proxy. On normal Verge exit
// hand the original endpoint back to the previously installed PolessGuard.
internal static class PolessVerge {
    static readonly string Here = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    static readonly string Root = Path.GetDirectoryName(Here);
    static readonly string Home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),"io.github.clash-verge-rev.clash-verge-rev");
    static readonly string Client = Path.Combine(Here,@"Verge-2.5.10\clash-verge.exe");
    static readonly string Sub = Path.Combine(Here,"PolessSubscription.exe");
    static readonly string Guard = Path.Combine(Root,"PolessGuard.exe");
    static readonly string Scope = @"Local\PolessVerge_" + WindowsIdentity.GetCurrent().User.Value;
    static readonly string Core = Path.Combine(Path.GetDirectoryName(Client),"verge-mihomo.exe");
    static readonly string Region = Path.Combine(Here,@"Regions\RegionHost.exe");
    static readonly string BackupCore = Path.Combine(Root,@"bin\mihomo.exe");
    static readonly string Config = Path.Combine(Home,"config.yaml");
    static readonly string Settings = Path.Combine(Home,"verge.yaml");
    const int Edge = BridgePorts.Edge;
    static int mixed;
    static string Target {get{return "127.0.0.1:"+mixed;}}
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false,true);
    const string ExtHash="3F421AB4B7CC61142481B1CA5C5CCFFD976E6D315EC2C5353DAD0E8FC6545CF4";
    const string RegPath = @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Internet Settings";

    static void Info(string s){
        try { File.WriteAllText(Path.Combine(Here,"route-status.txt"),DateTime.Now.ToString("s")+" "+s+"\r\n",new UTF8Encoding(false)); } catch {}
    }
    static bool Correct(string file,string hash) {
        using(var f=File.OpenRead(file))using(var sha=SHA256.Create()){
            return BitConverter.ToString(sha.ComputeHash(f)).Replace("-","")==hash;
        }
    }
    static Process Run(string exe,string args) {
        var opt=new ProcessStartInfo(exe,args);
        opt.WorkingDirectory=Path.GetDirectoryName(exe);opt.UseShellExecute=false;opt.CreateNoWindow=true;
        if(args!="--show")opt.WindowStyle=ProcessWindowStyle.Hidden;
        if(args=="--show")opt.Arguments="";
        return Process.Start(opt);
    }
    static Process Find(string path){
        var matches=Process.GetProcessesByName(Path.GetFileNameWithoutExtension(path));
        Process found=null;
        foreach(var p in matches) {
            try {if(found==null&&String.Equals(p.MainModule.FileName,path,StringComparison.OrdinalIgnoreCase))found=p;}catch{}
            if(p!=found)p.Dispose();
        }
        return found;
    }
    static bool OwnNetwork(){
        string pac=(string)Registry.GetValue(RegPath,"AutoConfigURL","");
        string current=(string)Registry.GetValue(RegPath,"ProxyServer","");
        int enabled=Convert.ToInt32(Registry.GetValue(RegPath,"ProxyEnable",0));
        int autoDetect=Convert.ToInt32(Registry.GetValue(RegPath,"AutoDetect",0));
        return BridgePorts.OwnNetwork(pac,current,enabled,autoDetect);
    }
    [DllImport("iphlpapi.dll")]
    static extern uint GetExtendedTcpTable(byte[] table,ref int size,bool sorted,int af,int type,int reserved);
    // Only accept an exclusive IPv4 loopback listener. A TCP connect alone does
    // not distinguish PolessVPN's stale-proxy relay from the selected Clash core.
    static int Owner(int port) {
        int size=32768;
        for(int attempt=0;attempt<4;attempt++){
            byte[] b=new byte[size];
            uint code=GetExtendedTcpTable(b,ref size,false,2,3,0);
            if(code==122)continue;
            if(code!=0)throw new IOException("Cannot verify local listeners");
            int count=BitConverter.ToInt32(b,0),id=0;
            if(count<0||count>(b.Length-4)/24)throw new IOException("Invalid listener table");
            for(int i=0;i<count;i++){
                int pos=4+i*24;
                if(((b[pos+8]<<8)|b[pos+9])!=port)continue;
                if(BitConverter.ToUInt32(b,pos+4)!=0x0100007Fu||id!=0)return -1;
                id=BitConverter.ToInt32(b,pos+20);
            }
            return id;
        }
        throw new IOException("Listener table changed repeatedly");
    }
    static bool IsOwner(int pid,string exe){
        if(pid<=0)return false;
        try{using(var p=Process.GetProcessById(pid))return String.Equals(p.MainModule.FileName,exe,StringComparison.OrdinalIgnoreCase);}catch{return false;}
    }
    static bool IsPoless(int pid){
        if(pid<=0)return false;
        try{using(var p=Process.GetProcessById(pid))return p.SessionId==0&&String.Equals(p.ProcessName,"poless_core",StringComparison.OrdinalIgnoreCase);}catch{return false;}
    }
    static bool Both(string exe){
        int pid=Owner(Edge);
        return pid>0&&pid==Owner(mixed)&&IsOwner(pid,exe);
    }
    static int ReadPort(){
        return BridgePorts.ReadMixed(File.ReadAllText(Config));
    }
    static void Atomic(string path,string before,string after) {
        if(before==after)return;
        string tmp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
        try{
            File.WriteAllText(tmp,after,Utf8);
            if(File.ReadAllText(path,Utf8)!=before)throw new IOException("Settings changed during startup");
            File.Replace(tmp,path,null);
        }finally{if(File.Exists(tmp))File.Delete(tmp);}
    }
    static void SetFreePort() {
        int owner=Owner(mixed),edge=Owner(Edge);
        int other=mixed==BridgePorts.DefaultMixed?BridgePorts.AlternateMixed:BridgePorts.DefaultMixed;
        int next=BridgePorts.Choose(mixed,edge==0||IsOwner(edge,BackupCore),
            owner==0||IsOwner(owner,BackupCore),IsPoless(owner),Owner(other)==0);
        if(next==mixed)return;
        string a=File.ReadAllText(Config,Utf8),b=File.ReadAllText(Settings,Utf8);
        string na=BridgePorts.Rebind(a,"mixed-port",mixed,next),nb=BridgePorts.Rebind(b,"verge_mixed_port",mixed,next);
        Atomic(Config,a,na);
        try{Atomic(Settings,b,nb);}catch{Atomic(Config,na,a);throw;}
        mixed=next;
    }
    static bool Running(string path){
        using(Process p=Find(path))return p!=null;
    }
    static bool SubOK(){
        int pid=Owner(17898);
        return pid>0&&Owner(17899)==pid&&IsOwner(pid,Sub);
    }
    static void EnsureSubscription(){
        if(!Correct(Sub,BuildPins.Subscription))throw new IOException("Subscription changed");
        if(!Running(Sub)) {
            if(Owner(17898)!=0||Owner(17899)!=0)throw new IOException("Subscription ports in use");
            Run(Sub,"").Dispose();
        }
        for(int i=0;i<50;i++) {
            if(SubOK()){
                var request=(HttpWebRequest)WebRequest.Create("http://127.0.0.1:17898/poless.yaml");
                request.Proxy=null;request.AllowAutoRedirect=false;request.Timeout=3000;request.ReadWriteTimeout=3000;
                byte[] expected=File.ReadAllBytes(Path.Combine(Here,"Poless-Clash.yaml"));
                using(var response=(HttpWebResponse)request.GetResponse()){
                    if(response.StatusCode!=HttpStatusCode.OK||response.ContentLength!=expected.Length)
                        throw new IOException("Unexpected profile size");
                    using(var stream=response.GetResponseStream())using(var reader=new BinaryReader(stream)){
                        byte[] got=reader.ReadBytes(expected.Length);
                        if(Convert.ToBase64String(got)!=Convert.ToBase64String(expected))throw new IOException("Unexpected profile");
                    }
                }
                return;
            }
            Thread.Sleep(100);
        }
        throw new IOException("Subscription unavailable");
    }
    static void Fallback(){
        if(Running(Client)||Running(Core)){
            Info("Verge is still running. No fallback started.");return;
        }
        mixed=ReadPort();
        if(!OwnNetwork())return;
        if(!Correct(Guard,BuildPins.Guard))throw new IOException("Guard changed");
        if(!Running(Guard)){
            SetFreePort();
            if(Owner(mixed)!=0||Owner(Edge)!=0) { Info("Fallback ports busy. No changes.");return; }
            Run(Guard,"").Dispose();
        }
        for(int i=0;i<80&&!Both(BackupCore);i++)Thread.Sleep(150);
        if(Both(BackupCore)&&OwnNetwork()){
            if(UserProxyPoless.GetProxy()!=Target)UserProxyPoless.Set(3,Target);
            Info("PolessGuard fallback / "+Target);
        }else Info("Fallback needs attention. Use Test-Bridge.ps1.");
    }
    static void CheckProfile(bool preflight){
        string profiles=File.ReadAllText(Path.Combine(Home,"profiles.yaml"));
        string active=BridgePorts.Scalar(profiles,"current");
        if(active!="RPolessAI"&&active!="LSafeLocal")throw new IOException("Different profile selected");
        string profileFile=Path.Combine(Home,"profiles",active+".yaml");
        string yaml=File.ReadAllText(profileFile).Trim().Replace("\r","");
        if(active=="RPolessAI" && yaml!=File.ReadAllText(Path.Combine(Here,"Poless-Clash.yaml")).Trim().Replace("\r",""))
            throw new IOException("Profile differs from local subscription");
        if(active=="LSafeLocal"&&!yaml.Contains("RULE-SET,ai-core,REJECT"))throw new IOException("Safe profile missing");
        string settings=File.ReadAllText(Path.Combine(Home,"config.yaml"));
        string optText=File.ReadAllText(Settings);
        if(BridgePorts.ReadMixed(settings)!=mixed||BridgePorts.Scalar(settings,"mode")!="rule"||
            BridgePorts.Scalar(settings,"allow-lan")!="false"||BridgePorts.Scalar(settings,"ipv6")!="false"||
            BridgePorts.Scalar(settings,"port")!=Edge.ToString()||BridgePorts.Scalar(optText,"verge_port")!=Edge.ToString()||
            BridgePorts.Scalar(optText,"verge_mixed_port")!=mixed.ToString()||
            BridgePorts.Scalar(optText,"verge_http_enabled")!="true")throw new IOException("Check loopback ports or mode");
        if(!preflight)return;
        var opt=new ProcessStartInfo(Path.Combine(Path.GetDirectoryName(Client),"verge-mihomo.exe"),"-t -d \""+Home+"\" -f \""+profileFile+"\"");
        opt.UseShellExecute=false;opt.CreateNoWindow=true;opt.WindowStyle=ProcessWindowStyle.Hidden;opt.WorkingDirectory=Home;
        using(var test=Process.Start(opt)){
            if(!test.WaitForExit(20000)){test.Kill();throw new IOException("Preflight timeout");}
            if(test.ExitCode!=0)throw new IOException("Invalid profile");
        }
    }
    // The app may remove the optional startup_script setting on exit.
    // Supervise both companions here without forcing a regional switch.
    static bool RegionConfigured() {
        string ext=Path.Combine(Home,@"profiles\sExtPolessAI.js");
        return File.Exists(Path.Combine(Here,@"Regions\enabled"))&&File.Exists(ext)&&Correct(ext,ExtHash);
    }
    static void SyncProxy(){
        if(Both(Core)&&OwnNetwork()&&UserProxyPoless.GetProxy()!=Target&&
            Regex.IsMatch(File.ReadAllText(Settings),@"(?m)^enable_system_proxy: true\r?$"))
            UserProxyPoless.Set(3,Target);
    }
    static void Supervise(Process app){
        DateTime subRetry=DateTime.MinValue,regionRetry=DateTime.MinValue;
        string previous=null;bool proxySynced=false;
        while(!app.HasExited){
            string note="";
            try {
                if(!SubOK()&&DateTime.UtcNow>=subRetry){
                    try{EnsureSubscription();}catch{subRetry=DateTime.UtcNow.AddSeconds(15);}
                }
                bool enabled=RegionConfigured();
                if(enabled&&!Running(Region)&&DateTime.UtcNow>=regionRetry){
                    regionRetry=DateTime.UtcNow.AddSeconds(8);
                    if(!Correct(Region,BuildPins.Region))throw new IOException("Region host changed");
                    if(Owner(17900)==0)Run(Region,"").Dispose();
                }
                if(!proxySynced&&Both(Core)){SyncProxy();proxySynced=true;}
                note=(Both(Core)?"Clash Verge Rev / ":"Check listeners / ")+Target+
                  " / Edge :17895 / subscription "+(SubOK()?"ready":"waiting")+
                  " / regions "+(!enabled?"off":Running(Region)?"managed":"waiting");
            }catch(Exception ex){note="Companion check / "+ex.GetType().Name;}
            if(previous!=note){Info(note);previous=note;}
            if(app.WaitForExit(3500))break;
        }
    }
    static int Main(string[] args){
        bool show=args.Length==1&&args[0]=="--open";
        if(args.Length>1||(args.Length==1&&!show&&args[0]!="--fallback"))return 2;
        bool first;
        using(var mutex=new Mutex(true,Scope,out first)){
            if(!first){
                if(show&&Running(Client)) Run(Client,"--show").Dispose();
                return 0;
            }
            bool restoreGuard=false;
            Process app=null;
            try {
                mixed=ReadPort();
                if(args.Length==1&&args[0]=="--fallback"){Fallback();return 0;}
                if(!OwnNetwork()){Info("Another proxy or PAC is enabled. No changes.");return 3;}
                if(!Correct(Client,"33A968393BB03B707192B1BBB68C5AA6DA7D5EBFEFB574BE8D82B2A5C98F4AB5"))throw new IOException("Client version changed");
                if(!Correct(Path.Combine(Path.GetDirectoryName(Client),"verge-mihomo.exe"),"0B4C7353057A78DE8A09DB445351AADEC7D72A4F48ADC7D99691F3C5FF74D3DA"))throw new IOException("Core version changed");
                app=Find(Client);
                CheckProfile(app==null);
                EnsureSubscription();
                if(app==null){
                    if(!OwnNetwork())throw new IOException("Proxy changed during startup");
                    SetFreePort();
                    using(var old=Find(Guard))if(old!=null) {
                        if(!Correct(Guard,BuildPins.Guard))throw new IOException("Guard changed");
                        restoreGuard=true;
                        using(var stop=Run(Guard,"--stop"))stop.WaitForExit(3000);
                        if(!old.WaitForExit(6500))throw new IOException("Guard not stopped");
                    }
                    if(Owner(mixed)!=0||Owner(Edge)!=0)throw new IOException("Port in use");
                    Info("Starting Clash Verge Rev");
                    app=Run(Client,"");
                }
                for(int i=0;i<150&&!app.HasExited&&!Both(Core);i++)Thread.Sleep(180);
                if(!app.HasExited && Both(Core)){
                    SyncProxy();
                    Info("Clash Verge Rev / "+Target);
                    if(show) Run(Client,"--show").Dispose();
                }else if(!app.HasExited)Info("Verge not listening on expected port. Check the tray.");
                Supervise(app);
                Thread.Sleep(400);
                Fallback();
                return 0;
            }catch(Exception ex){
                try{if(BridgePorts.ShouldFallback(restoreGuard,OwnNetwork(),Running(Client),Running(Core)))Fallback();}catch{}
                Info("Check startup / "+ex.GetType().Name+": "+ex.Message);
                return 1;
            }finally{if(app!=null)app.Dispose();}
        }
    }
}
