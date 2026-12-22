using System;
using System.IO;
using System.Text.RegularExpressions;

// Keep the launcher, subscription and the legacy standalone guard in agreement.
// Pure functions here are also compiled into the offline Windows test runner.
internal static class BridgePolicy {
    internal const int Edge = 17895;
    internal const int DefaultMixed = 17896;
    internal const int AlternateMixed = 17897;
    internal const int Subscription = 17898;
    internal const int Relay = 17899;
    internal const int Region = 17900;
    internal const int Dns = 17953;

    internal static bool UpstreamPort(int port) {
        // The Poless compatibility listener can take over an old system port.
        // It must never be selected as the actual tunnel or we can form a loop.
        return port > 0 && port <= 65535 && port != 1053 && port != Dns &&
            (port < Edge || port > Region);
    }
    internal static int ReadMixedPort(string config) {
        if (String.IsNullOrEmpty(config) || Regex.Matches(config, @"(?m)^mixed-port:").Count != 1)
            throw new InvalidDataException("Unexpected mixed port");
        var match = Regex.Match(config, @"(?m)^mixed-port: (1789[67])\r?$");
        if (!match.Success) throw new InvalidDataException("Unexpected mixed port");
        return Int32.Parse(match.Groups[1].Value);
    }
    internal static bool ValidMainConfig(string settings, int mixed) {
        if (!Regex.IsMatch(settings ?? "", @"(?m)^mode:\s*rule\s*$") ||
            !Regex.IsMatch(settings, @"(?m)^port: 17895\r?$") ||
            !Regex.IsMatch(settings, @"(?m)^allow-lan: false\r?$") ||
            !Regex.IsMatch(settings, @"(?m)^ipv6: false\r?$")) return false;
        try { return ReadMixedPort(settings) == mixed; } catch (InvalidDataException) { return false; }
    }
    internal static bool ManagedProxy(int enabled, string server, string pac) {
        if (!String.IsNullOrWhiteSpace(pac)) return false;
        return enabled == 0 || (enabled == 1 && Regex.IsMatch(server ?? "",
            @"\A(?:http://)?127\.0\.0\.1:1789[67]\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant));
    }
    // Respect other applications' PAC, autodetect and active non-bridge proxies.
    internal static bool MayClaim(int enabled, string server, string pac, int flags) {
        return flags == (enabled == 1 ? 3 : 1) && ManagedProxy(enabled, server, pac);
    }
    internal static string QuietStartup(string settings) {
        // Only edit the three known top-level booleans of this Verge version.
        foreach (string name in new [] { "enable_silent_start", "auto_check_update", "enable_auto_launch" }) {
            var pattern = new Regex(@"(?m)^" + name + @": (true|false)(?=\r?$)");
            if (pattern.Matches(settings).Count != 1 ||
                Regex.Matches(settings, @"(?m)^" + name + @":").Count != 1)
                throw new InvalidDataException("Unexpected Verge login settings");
            settings = pattern.Replace(settings, name + (name == "enable_silent_start" ? ": true" : ": false"));
        }
        return settings;
    }
    internal static bool LocalEntry(string profile, string uid, string file, bool requireLocalUrl) {
        // Only the currently selected entry may supply the URL. A matching URL
        // in a different subscription or in a comment is insufficient.
        string[] records = Regex.Split(profile, @"(?m)^- uid: ");
        string selected = null;
        for (int n=1; n<records.Length; n++) {
            if (!Regex.IsMatch(records[n], @"\A"+Regex.Escape(uid)+@"\r?\n")) continue;
            if (selected != null) return false;
            selected = records[n];
        }
        if (selected == null || !Regex.IsMatch(selected, @"(?m)^  file: "+Regex.Escape(file)+@"\r?$") ||
            Regex.Matches(selected, @"(?m)^  file:").Count!=1) return false;
        if (!requireLocalUrl) return Regex.IsMatch(selected, @"(?m)^  type: local\r?$");
        return Regex.IsMatch(selected, @"(?m)^  type: remote\r?$") &&
            Regex.Matches(selected, @"(?m)^  url:").Count==1 &&
            Regex.IsMatch(selected, @"(?m)^  url: (['""]?)http://127\.0\.0\.1:17898/poless\.yaml\1\r?$");
    }
    internal static bool ValidStandby(string source) {
        int denyGoogle=source.IndexOf("\n  - GEOSITE,google,REJECT",StringComparison.Ordinal);
        int denyAi=source.IndexOf("\n  - RULE-SET,ai-core,REJECT",StringComparison.Ordinal);
        int denyClaude=source.IndexOf("\n  - RULE-SET,claude-core,REJECT",StringComparison.Ordinal);
        int direct=source.IndexOf(",DIRECT",StringComparison.Ordinal);
        return Regex.IsMatch(source, @"(?m)^mode: rule\r?$") &&
            Regex.IsMatch(source, @"(?m)^allow-lan: false\r?$") &&
            Regex.IsMatch(source, @"(?m)^tun: \{enable: false\}\r?$") &&
            Regex.IsMatch(source, @"(?m)^  enhanced-mode: redir-host\r?$") &&
            Regex.IsMatch(source, @"(?m)^  listen: 127\.0\.0\.1:" + Dns + @"\r?$") &&
            !Regex.IsMatch(source, @"(?m)^(?:proxies:|proxy-providers:|    type: http|    url:|external-controller)") &&
            denyGoogle>=0 && denyAi>=0 && denyClaude>=0 &&
            Math.Max(Math.Max(denyGoogle,denyAi),denyClaude) < direct &&
            source.Contains("'geosite:google': 'rcode://refused'") &&
            source.Contains("'rule-set:ai-core': 'rcode://refused'") &&
            source.Contains("'rule-set:claude-core': 'rcode://refused'") &&
            Regex.IsMatch(source,@"(?m)^  - MATCH,DIRECT\r?$") &&
            Regex.Matches(source,@"(?m)^  - MATCH,").Count==1;
    }
}
