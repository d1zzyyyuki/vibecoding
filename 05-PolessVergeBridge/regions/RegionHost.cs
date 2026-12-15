using System;
using System.IO;
using System.Diagnostics;
using System.Threading;
using System.Security.Principal;
using System.Globalization;
using System.Reflection;
[assembly:AssemblyTitle("PolessVPN Region selector for Clash Verge")]
[assembly:AssemblyVersion("1.0.0.0")]
internal static class RegionHost {
    static readonly string Here=AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    static readonly string Scope=@"Local\PolessRegionHost_"+WindowsIdentity.GetCurrent().User.Value;
    static readonly string Verge=Path.Combine(Path.GetDirectoryName(Here),@"Verge-2.5.10\clash-verge.exe");
    static readonly string Node=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"nodejs","node.exe");
    static bool VergeUp(){
        foreach(var p in Process.GetProcessesByName("clash-verge")){
            using(p)try{if(string.Equals(p.MainModule.FileName,Verge,StringComparison.OrdinalIgnoreCase))return true;}catch{}
        }
        return false;
    }
    static int Main(string[] args){
        if(args.Length==1&&args[0]=="--stop"){
            try{using(var ev=EventWaitHandle.OpenExisting(Scope+"_exit"))ev.Set();}catch(WaitHandleCannotBeOpenedException){}
            return 0;
        }
        if(args.Length!=0)return 2;
        bool owns;
        using(var mutex=new Mutex(true,Scope,out owns)){
            if(!owns)return 0;
            using(var exit=new EventWaitHandle(false,EventResetMode.ManualReset,Scope+"_exit")){
                if(!VergeUp())return 4;
                int own=Process.GetCurrentProcess().Id,retries=0;
                while(!exit.WaitOne(0)&&VergeUp()&&File.Exists(Path.Combine(Here,"enabled"))){
                    var info=new ProcessStartInfo(Node,"\""+Path.Combine(Here,"bridge.cjs")+"\" "+own.ToString(CultureInfo.InvariantCulture));
                    info.CreateNoWindow=true;info.WindowStyle=ProcessWindowStyle.Hidden;info.UseShellExecute=false;info.WorkingDirectory=Here;
                    info.EnvironmentVariables.Remove("NODE_OPTIONS");info.EnvironmentVariables.Remove("NODE_PATH");
                    var since=DateTime.UtcNow;
                    try{
                        using(var child=Process.Start(info)){
                            while(!child.HasExited){
                                if(exit.WaitOne(2000)||!VergeUp()||!File.Exists(Path.Combine(Here,"enabled")))return 0;
                            }
                        }
                    }catch{return 3;}
                    if((DateTime.UtcNow-since).TotalSeconds>90)retries=0;
                    if(++retries>3||exit.WaitOne(2800))return 5;
                }
            }
        }
        return 0;
    }
}
