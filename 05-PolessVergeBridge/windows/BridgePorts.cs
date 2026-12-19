using System;
using System.IO;
using System.Text.RegularExpressions;

// Pure decisions shared by the launcher, backup core and subscription.
// Only the exact generated scalar lines below are supported.
public static class BridgePorts {
    public const int Edge=17895, DefaultMixed=17896, AlternateMixed=17897;
    public const int Subscription=17898, Relay=17899, Region=17900, Dns=1053;

    public static bool CanBeUpstream(int port) {
        return port>0 && port<=65535 && port!=Dns && (port<Edge || port>Region);
    }
    public static bool OwnNetwork(string pac,string current,int enabled,int autoDetect=0) {
        return String.IsNullOrWhiteSpace(pac) && autoDetect==0 && (enabled==0 ||
            (enabled==1 && Regex.IsMatch(current??"",@"\A(?:http://)?127\.0\.0\.1:1789[67]\z")));
    }
    public static bool ShouldFallback(bool restoreGuard,bool ownNetwork,bool clientRunning,bool coreRunning) {
        return restoreGuard || (ownNetwork && !clientRunning && !coreRunning);
    }
    static void CheckMixed(int port) {
        if(port!=DefaultMixed && port!=AlternateMixed)throw new IOException("Unexpected mixed port");
    }
    public static int Choose(int current,bool edgeAvailable,bool available,bool heldByPoless,bool alternateFree) {
        CheckMixed(current);
        if(!edgeAvailable)throw new IOException("Edge port already in use");
        if(available)return current;
        if(!heldByPoless)throw new IOException("Unexpected mixed port owner");
        if(!alternateFree)throw new IOException("Both system proxy ports in use");
        return current==DefaultMixed?AlternateMixed:DefaultMixed;
    }
    public static string Scalar(string text,string key) {
        var lines=Regex.Matches(text,@"(?m)^"+Regex.Escape(key)+@":[^\r\n]*");
        if(lines.Count!=1 || !lines[0].Value.StartsWith(key+": ",StringComparison.Ordinal))
            throw new IOException("Missing or ambiguous "+key);
        return lines[0].Value.Substring(key.Length+2);
    }
    public static int ReadMixed(string config) {
        string value=Scalar(config,"mixed-port");
        if(value=="17896")return DefaultMixed;
        if(value=="17897")return AlternateMixed;
        throw new IOException("Unexpected mixed port");
    }
    public static string Rebind(string body,string key,int oldPort,int newPort) {
        CheckMixed(oldPort);CheckMixed(newPort);
        if((key!="mixed-port" && key!="verge_mixed_port") || Scalar(body,key)!=oldPort.ToString())
            throw new IOException("Unexpected "+key);
        return Regex.Replace(body,@"(?m)^"+Regex.Escape(key)+": "+oldPort+@"(?=\r?$)",key+": "+newPort);
    }
    public static string RenderGuard(string source,int mixed,int upstream) {
        if(Scalar(source,"port")!=Edge.ToString() || Scalar(source,"allow-lan")!="false" ||
            Scalar(source,"mode")!="rule" || Scalar(source,"ipv6")!="false")
            throw new IOException("Invalid ingress template");
        string text=Rebind(source,"mixed-port",DefaultMixed,mixed);
        if(upstream==0 && !text.Contains("__POLESS_PORT__"))return text;
        if(!CanBeUpstream(upstream)||Regex.Matches(text,"__POLESS_PORT__").Count!=1 ||
            !Regex.IsMatch(text,@"(?m)^ +port: __POLESS_PORT__\r?$"))throw new IOException("Invalid proxy template");
        return text.Replace("__POLESS_PORT__",upstream.ToString());
    }
}
