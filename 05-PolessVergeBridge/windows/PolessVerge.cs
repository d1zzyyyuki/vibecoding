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

[assembly:AssemblyTitle("Clash AI Guard • PolessVPN and Clash Verge")]
[assembly:AssemblyVersion("1.0.0.0")]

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
    static readonly string Target = "127.0.0.1:17897";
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
        return String.IsNullOrWhiteSpace(pac) && (enabled==0 || current==Target || current=="http://"+Target);
    }
    static bool Port(int port){
        try {using(var c=new TcpClient(AddressFamily.InterNetwork)){return c.ConnectAsync(IPAddress.Loopback,port).Wait(200)&&c.Connected;}} catch{return false;}
    }
    static void EnsureSubscription(){
        if(Find(Sub)==null) Run(Sub,"").Dispose();
        for(int i=0;i<50;i++) {
            if(Port(17898)&&Port(17899)&&Find(Sub)!=null){
                using(WebClient client=new WebClient()){
                    client.Proxy=null;
                    byte[] got=client.DownloadData("http://127.0.0.1:17898/poless.yaml");
                    byte[] expected=File.ReadAllBytes(Path.Combine(Here,"Poless-Clash.yaml"));
                    if(Convert.ToBase64String(got)!=Convert.ToBase64String(expected))throw new IOException("Unexpected profile");
                }
                return;
            }
            Thread.Sleep(100);
        }
        throw new IOException("Subscription unavailable");
    }
    static void Fallback(){
        if(Find(Client)!=null||Find(Path.Combine(Path.GetDirectoryName(Client),"verge-mihomo.exe"))!=null){
            Info("Verge is still running. No fallback started.");return;
        }
        if(Find(Guard)==null){
            if(Port(17897)) { Info("Port 17897 owned by a different program. No changes.");return; }
            Run(Guard,"").Dispose();
        }
        for(int i=0;i<80&&!Port(17897);i++)Thread.Sleep(150);
        if(Port(17897)&&Find(Path.Combine(Root,@"bin\mihomo.exe"))!=null&&OwnNetwork()){
            if(UserProxyPoless.GetProxy()!=Target)UserProxyPoless.Set(3,Target);
            Info("PolessGuard fallback / "+Target);
        }else Info("Fallback needs attention. Use Check.cmd.");
    }
    static void CheckProfile(){
        string profiles=File.ReadAllText(Path.Combine(Home,"profiles.yaml"));
        var active=Regex.Match(profiles,@"(?m)^current:\s*(RPolessAI|LSafeLocal)\s*$");
        if(!active.Success)throw new IOException("Different profile selected");
        string profileFile=Path.Combine(Home,"profiles",active.Groups[1].Value+".yaml");
        string yaml=File.ReadAllText(profileFile).Trim().Replace("\r","");
        if(active.Groups[1].Value=="RPolessAI" && yaml!=File.ReadAllText(Path.Combine(Here,"Poless-Clash.yaml")).Trim().Replace("\r",""))
            throw new IOException("Profile differs from local subscription");
        if(active.Groups[1].Value=="LSafeLocal"&&!yaml.Contains("RULE-SET,ai-core,REJECT"))throw new IOException("Safe profile missing");
        string settings=File.ReadAllText(Path.Combine(Home,"config.yaml"));
        if(!Regex.IsMatch(settings,@"(?m)^mixed-port:\s*17897\s*$")||!Regex.IsMatch(settings,@"(?m)^mode:\s*rule\s*$"))throw new IOException("Check mixed port or mode");
        var opt=new ProcessStartInfo(Path.Combine(Path.GetDirectoryName(Client),"verge-mihomo.exe"),"-t -d \""+Home+"\" -f \""+profileFile+"\"");
        opt.UseShellExecute=false;opt.CreateNoWindow=true;opt.WindowStyle=ProcessWindowStyle.Hidden;opt.WorkingDirectory=Home;
        using(var test=Process.Start(opt)){
            if(!test.WaitForExit(20000)){test.Kill();throw new IOException("Preflight timeout");}
            if(test.ExitCode!=0)throw new IOException("Invalid profile");
        }
    }
    static int Main(string[] args){
        bool show=args.Length==1&&args[0]=="--open";
        if(args.Length>1||(args.Length==1&&!show&&args[0]!="--fallback"))return 2;
        bool first;
        using(var mutex=new Mutex(true,Scope,out first)){
            if(!first){
                if(show&&Find(Client)!=null) Run(Client,"--show").Dispose();
                return 0;
            }
            try {
                if(args.Length==1&&args[0]=="--fallback"){Fallback();return 0;}
                if(!OwnNetwork()){Info("Another proxy or PAC is enabled. No changes.");return 3;}
                EnsureSubscription();
                var app=Find(Client);
                if(app==null){
                    if(!Correct(Client,"33A968393BB03B707192B1BBB68C5AA6DA7D5EBFEFB574BE8D82B2A5C98F4AB5"))throw new IOException("Client version changed");
                    if(!Correct(Path.Combine(Path.GetDirectoryName(Client),"verge-mihomo.exe"),"0B4C7353057A78DE8A09DB445351AADEC7D72A4F48ADC7D99691F3C5FF74D3DA"))throw new IOException("Core version changed");
                    CheckProfile();
                    var old=Find(Guard);
                    if(old!=null) {
                        using(var stop=Run(Guard,"--stop"))stop.WaitForExit(3000);
                        if(!old.WaitForExit(6500))throw new IOException("Guard not stopped");
                    }
                    if(Port(17897))throw new IOException("Port in use");
                    Info("Starting Clash Verge Rev");
                    app=Run(Client,"");
                }
                for(int i=0;i<150&&!app.HasExited&&!Port(17897);i++)Thread.Sleep(180);
                if(!app.HasExited && Port(17897)){
                    Info("Clash Verge Rev / "+Target);
                    if(show) Run(Client,"--show").Dispose();
                }else if(!app.HasExited)Info("Verge not listening on expected port. Check the tray.");
                app.WaitForExit();
                Thread.Sleep(400);
                Fallback();
                return 0;
            }catch(Exception ex){
                try{Fallback();}catch{}
                Info("Check startup / "+ex.GetType().Name+": "+ex.Message);
                return 1;
            }
        }
    }
}
