using System;
using System.Net;
using System.Net.Sockets;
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
[assembly:AssemblyVersion("1.3.0.0")]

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
    const int Edge = BridgePolicy.Edge;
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
        foreach(var p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(path))) {
            try {if(String.Equals(p.MainModule.FileName,path,StringComparison.OrdinalIgnoreCase))return p;}catch{}
            p.Dispose();
        }
        return null;
    }
    static bool OwnNetwork(){
        string pac=(string)Registry.GetValue(RegPath,"AutoConfigURL","");
        string current=(string)Registry.GetValue(RegPath,"ProxyServer","");
        int enabled=Convert.ToInt32(Registry.GetValue(RegPath,"ProxyEnable",0));
        byte[] data=Registry.GetValue(RegPath+@"\Connections","DefaultConnectionSettings",null) as byte[];
        if(data==null||data.Length<12||Convert.ToInt32(Registry.GetValue(RegPath,"AutoDetect",0))!=0)return false;
        return BridgePolicy.MayClaim(enabled,current,pac,BitConverter.ToInt32(data,8));
    }
    static bool ProxyWanted(){
        return Regex.IsMatch(File.ReadAllText(Settings),@"(?m)^enable_system_proxy: true\r?$");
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
    static int readyOwner;
    static bool Ready(string exe){
        if(!Both(exe)){readyOwner=0;return false;}
        int pid=Owner(Edge);
        if(pid<=0)return false;
        if(pid==readyOwner&&IsOwner(pid,exe))return true;
        readyOwner=0;
        if(!BridgeProbe.Through(Edge)||!BridgeProbe.Through(mixed))return false;
        if(!Both(exe)||Owner(Edge)!=pid)return false;
        readyOwner=pid;return true;
    }
    static int ReadPort(){
        var m=Regex.Match(File.ReadAllText(Config),@"(?m)^mixed-port: (1789[67])\r?$");
        if(!m.Success)throw new IOException("Unexpected mixed port");
        return int.Parse(m.Groups[1].Value);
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
    static string Rebind(string body,string key,int oldPort,int newPort){
        var rx=new Regex(@"(?m)^"+key+": "+oldPort+@"(?=\r?$)");
        if(rx.Matches(body).Count!=1)throw new IOException("Unexpected "+key);
        return rx.Replace(body,key+": "+newPort);
    }
    static void SetFreePort() {
        int owner=Owner(mixed),edge=Owner(Edge);
        if(edge!=0&&!IsOwner(edge,BackupCore))throw new IOException("Edge port already in use");
        if(owner==0||IsOwner(owner,BackupCore))return;
        if(!IsPoless(owner))throw new IOException("Unexpected mixed port owner");
        int next=mixed==17896?17897:17896;
        if(Owner(next)!=0)throw new IOException("Both system proxy ports in use");
        string a=File.ReadAllText(Config,Utf8),b=File.ReadAllText(Settings,Utf8);
        string na=Rebind(a,"mixed-port",mixed,next),nb=Rebind(b,"verge_mixed_port",mixed,next);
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
    sealed class SubscriptionClient : WebClient {
        protected override WebRequest GetWebRequest(Uri address) {
            HttpWebRequest r=(HttpWebRequest)base.GetWebRequest(address);
            r.Proxy=null;r.AllowAutoRedirect=false;r.KeepAlive=false;
            r.Timeout=2000;r.ReadWriteTimeout=2000;
            return r;
        }
    }
    static void EnsureSubscription(){
        if(!Correct(Sub,BridgePins.Subscription))throw new IOException("Subscription changed");
        if(!Running(Sub)) {
            if(Owner(17898)!=0||Owner(17899)!=0)throw new IOException("Subscription ports in use");
            Run(Sub,"").Dispose();
        }
        var waiting=Stopwatch.StartNew();
        while(waiting.ElapsedMilliseconds<7000) {
            if(SubOK()){
                using(WebClient client=new SubscriptionClient()){
                    client.Proxy=null;
                    byte[] got;
                    try{got=client.DownloadData("http://127.0.0.1:17898/poless.yaml");}
                    catch(WebException){Thread.Sleep(160);continue;}
                    byte[] expected=File.ReadAllBytes(Path.Combine(Here,"Poless-Clash.yaml"));
                    if(Convert.ToBase64String(got)!=Convert.ToBase64String(expected))throw new IOException("Unexpected profile");
                }
                return;
            }
            Thread.Sleep(100);
        }
        throw new IOException("Subscription unavailable");
    }
    static void StopGuard(){
        using(var old=Find(Guard)){
            if(old==null)return;
            if(!Correct(Guard,BridgePins.Guard))throw new IOException("Guard changed");
            using(var stop=Run(Guard,"--stop"))stop.WaitForExit(3000);
            if(!old.WaitForExit(6500))throw new IOException("Guard not stopped");
        }
    }
    static void StopGuardQuietly(){
        try{if(Running(Guard))StopGuard();}
        catch(Exception ex){Info("Guard handover / "+ex.Message);}
    }
    static void Fallback(bool standby){
        // The GUI can exit several seconds before its sidecar releases the ports.
        // A single 400 ms check used to abandon the Edge endpoint until next login.
        if(Running(Client)){StopGuardQuietly();Info("Verge is still running.");return;}
        if(!Correct(Guard,BridgePins.Guard))throw new IOException("Guard changed");
        if(!standby&&!Running(Core)&&OwnNetwork())StopGuard();
        Exception last=null;
        DateTime retry=DateTime.MinValue;
        var handover=Stopwatch.StartNew();
        while(handover.ElapsedMilliseconds<40000){
            if(Running(Client)){StopGuardQuietly();Info("Verge relaunched during handover.");return;}
            if(!Running(Core)){
                try {
                    if(Ready(BackupCore)){
                        // Verge can clear WinINET very late. Give its cleanup a
                        // chance to finish before the final, ownership-checked write.
                        Thread.Sleep(350);
                        if(Running(Client)||Running(Core)||!Ready(BackupCore))continue;
                        if(OwnNetwork()&&(!standby||ProxyWanted())&&UserProxyPoless.GetProxy()!=Target)
                            UserProxyPoless.Set(3,Target);
                        Info((standby?"Safe standby / ":"PolessGuard fallback / ")+Target+
                            (OwnNetwork()?"":" / existing proxy or PAC preserved"));
                        return;
                    }
                    if(DateTime.UtcNow>=retry&&!Running(Guard)){
                        retry=DateTime.UtcNow.AddSeconds(1);
                        SetFreePort();
                        if(Owner(mixed)==0&&Owner(Edge)==0&&!Running(Client)&&!Running(Core))
                            Run(Guard,standby?"--standby":"").Dispose();
                    }
                }catch(IOException e){last=e;}
            }
            Thread.Sleep(200);
        }
        Info("Handover incomplete. Use Check.cmd. "+(last==null?"":last.Message));
    }
    static void CheckProfile(){
        string profiles=File.ReadAllText(Path.Combine(Home,"profiles.yaml"));
        var active=Regex.Match(profiles,@"(?m)^current:\s*(RPolessAI|LSafeLocal)\s*$");
        if(!active.Success)throw new IOException("Different profile selected");
        string uid=active.Groups[1].Value;
        if(!BridgePolicy.LocalEntry(profiles,uid,uid+".yaml",uid=="RPolessAI"))
            throw new IOException("Unexpected subscription source");
        string profileFile=Path.Combine(Home,"profiles",active.Groups[1].Value+".yaml");
        string yaml=File.ReadAllText(profileFile).Trim().Replace("\r","");
        if(active.Groups[1].Value=="RPolessAI" && yaml!=File.ReadAllText(Path.Combine(Here,"Poless-Clash.yaml")).Trim().Replace("\r",""))
            throw new IOException("Profile differs from local subscription");
        if(uid=="LSafeLocal"&&(!BridgePolicy.ValidStandby(yaml)||!Correct(profileFile,BridgeProfiles.SafeProfile)))
            throw new IOException("Safe profile changed");
        string settings=File.ReadAllText(Path.Combine(Home,"config.yaml"));
        string optText=File.ReadAllText(Settings);
        if(ReadPort()!=mixed||!Regex.IsMatch(settings,@"(?m)^mode:\s*rule\s*$")||
            !Regex.IsMatch(settings,@"(?m)^port: 17895\r?$")||
            !Regex.IsMatch(optText,@"(?m)^verge_port: 17895\r?$")||
            !Regex.IsMatch(optText,@"(?m)^verge_mixed_port: "+mixed+@"\r?$")||
            !Regex.IsMatch(optText,@"(?m)^verge_http_enabled: true\r?$"))throw new IOException("Check loopback ports or mode");
        var opt=new ProcessStartInfo(Path.Combine(Path.GetDirectoryName(Client),"verge-mihomo.exe"),"-t -d \""+Home+"\" -f \""+profileFile+"\"");
        opt.UseShellExecute=false;opt.CreateNoWindow=true;opt.WindowStyle=ProcessWindowStyle.Hidden;opt.WorkingDirectory=Home;
        using(var test=Process.Start(opt)){
            if(!test.WaitForExit(20000)){test.Kill();throw new IOException("Preflight timeout");}
            if(test.ExitCode!=0)throw new IOException("Invalid profile");
        }
    }
    static void CheckPrograms(){
        if(!Correct(Client,"33A968393BB03B707192B1BBB68C5AA6DA7D5EBFEFB574BE8D82B2A5C98F4AB5"))throw new IOException("Client version changed");
        if(!Correct(Core,"0B4C7353057A78DE8A09DB445351AADEC7D72A4F48ADC7D99691F3C5FF74D3DA"))throw new IOException("Core version changed");
        if(!Correct(Guard,BridgePins.Guard)||!Correct(Sub,BridgePins.Subscription))throw new IOException("Companion changed");
        if(RegionConfigured()&&!Correct(Region,BridgePins.RegionHost))throw new IOException("Region host changed");
        string standby=Path.Combine(Root,@"data\safe-direct.yaml");
        if(!Correct(standby,BridgeProfiles.Standby)||!BridgePolicy.ValidStandby(File.ReadAllText(standby)))
            throw new IOException("Invalid standby configuration");
    }
    // The app may remove the optional startup_script setting on exit.
    // Supervise both companions here without forcing a regional switch.
    static bool RegionConfigured() {
        string ext=Path.Combine(Home,@"profiles\sExtPolessAI.js");
        return File.Exists(Path.Combine(Here,@"Regions\enabled"))&&File.Exists(ext)&&Correct(ext,ExtHash);
    }
    static void Supervise(Process app,bool requestWindow){
        // A leftover PolessGuard owns 17895/mixed in standby. Verge cannot
        // become ready while it holds them, so stop it before supervising.
        StopGuardQuietly();
        bool enabled=RegionConfigured();
        DateTime retry=DateTime.MinValue,subRetry=DateTime.MinValue;string previous=null;
        int claimed=0;
        var startup=Stopwatch.StartNew();
        var retryProxy=DateTime.MinValue;
        while(!app.HasExited){
            string note="";
            bool ready=false;
            try {
                // A reboot, a delayed first rule load and a replacement sidecar
                // all pass through the same readiness path. Do not give up
                // permanently after a single startup timeout.
                ready=Ready(Core);
                if(!ready)claimed=0;
                if(requestWindow&&(ready||startup.ElapsedMilliseconds>10000)){
                    if(!app.HasExited)Run(Client,"--show").Dispose();
                    requestWindow=false;
                }
                bool ours=false;
                if(ready){
                    bool want=ProxyWanted();
                    if(!want)claimed=0;
                    if(want&&OwnNetwork()){
                        string active=UserProxyPoless.GetProxy();
                        // Repair a late start or a restarted core once. Do not
                        // continuously override a user changing Windows settings.
                        if(active!=Target&&claimed!=readyOwner&&DateTime.UtcNow>=retryProxy&&!app.HasExited){
                            retryProxy=DateTime.UtcNow.AddSeconds(3);
                            if(OwnNetwork()&&Both(Core)&&ProxyWanted())UserProxyPoless.Set(3,Target);
                            active=UserProxyPoless.GetProxy();
                        }
                        ours=active==Target;
                        if(ours)claimed=readyOwner;
                    }
                }
                if(!SubOK()&&DateTime.UtcNow>=subRetry){
                    subRetry=DateTime.UtcNow.AddSeconds(3);
                    EnsureSubscription();
                }
                if(ready&&enabled&&!Running(Region)&&DateTime.UtcNow>=retry){
                    if(!Correct(Region,BridgePins.RegionHost))throw new IOException("Region host changed");
                    if(Owner(17900)==0)Run(Region,"").Dispose();
                    retry=DateTime.UtcNow.AddSeconds(8);
                }
                note=(ready?"Clash Verge Rev / ":"Check listeners / ")+Target+
                  (ready&&!ours?" / Windows proxy not managed":"")+
                  " / Edge :17895 / subscription "+(SubOK()?"ready":"waiting")+
                  " / regions "+(!enabled?"off":Running(Region)?"managed":"waiting");
            }catch(Exception ex){retry=DateTime.UtcNow.AddSeconds(15);note="Companion check / "+ex.Message;}
            if(previous!=note){Info(note);previous=note;}
            if(app.WaitForExit(!ready&&startup.ElapsedMilliseconds<27000?230:1400))break;
        }
    }
    static int Main(string[] args){
        if(args.Length==1&&args[0]=="--validate"){
            // No startup, region change, user-proxy change or fallback.
            try{mixed=ReadPort();CheckPrograms();CheckProfile();BridgePolicy.QuietStartup(File.ReadAllText(Settings));return 0;}
            catch{return 1;}
        }
        bool show=args.Length==1&&args[0]=="--open";
        if(args.Length>1||(args.Length==1&&!show&&args[0]!="--fallback"))return 2;
        bool first;
        using(var mutex=new Mutex(true,Scope,out first)){
            if(!first){
                if(!show)return 0;
                // A desktop click can arrive during shutdown or just before the
                // sign-in instance creates the GUI. Don't lose that request.
                for(int tick=0;tick<150;tick++){
                    if(Running(Client)){Run(Client,"--show").Dispose();return 0;}
                    try{if(mutex.WaitOne(200)){first=true;break;}}
                    catch(AbandonedMutexException){first=true;break;}
                }
                if(!first)return 4;
            }
            try {
                mixed=ReadPort();
                if(args.Length==1&&args[0]=="--fallback"){Fallback(false);return Ready(BackupCore)?0:1;}
                if(!OwnNetwork()){Info("Another proxy or PAC is enabled. No changes.");return 3;}
                CheckPrograms();
                EnsureSubscription();
                var app=Find(Client);
                if(app==null){
                    CheckProfile();
                    string oldSettings=File.ReadAllText(Settings,Utf8);
                    Atomic(Settings,oldSettings,BridgePolicy.QuietStartup(oldSettings));
                    SetFreePort();
                    StopGuard();
                    if(Owner(mixed)!=0||Owner(Edge)!=0)throw new IOException("Port in use");
                    Info("Starting Clash Verge Rev");
                    app=Run(Client,"");
                }
                do {
                    using(app)Supervise(app,show);
                    show=false;
                    Fallback(true);
                    app=Find(Client);
                } while(app!=null);
                return 0;
            }catch(Exception ex){
                if(mixed!=0&&!Running(Client))try{Fallback(true);}catch{}
                Info("Check startup / "+ex.GetType().Name+": "+ex.Message);
                return 1;
            }
        }
    }
}
