using System;

// Pure post-GUI handover orchestration. Process, port and proxy access is
// supplied by the launcher, so the state machine is testable with fakes and a
// fake clock. 0 is only returned when the standby takeover really completed.
internal enum HandoverOutcome { Takeover, Reopened, Preserved, Timeout, StopFailed, WriteFailed }

internal sealed class HandoverPlan {
    internal Func<bool> RunningClient, RunningCore, RunningGuard, ReadyBackup, OwnNetwork, ProxyWanted;
    internal Func<string> CurrentProxy;
    internal Action SetProxy, StopGuard, StartGuard, SetFreePort;
    internal Action<long> Sleep;
    internal Action<string> Info;
    internal Func<int> Port, OwnerMixed, OwnerEdge;
    internal Func<long> Now;
    internal bool Standby;
    internal long LimitMs=40000;
    internal long SettleMs=350;
    internal long RetryMs=1000;
    internal long VerifyMs=1000;
    internal long VerifyPollMs=100;

    internal HandoverOutcome Run(){
        long start=Now(),retryAt=start;
        string last="";
        bool started=false;
        if(!OwnNetwork()){
            Info("Another proxy or PAC is active. Existing settings preserved.");
            return HandoverOutcome.Preserved;
        }
        if(RunningClient()){
            if(!StopForReopen())return HandoverOutcome.StopFailed;
            Info("Verge is still running.");
            return HandoverOutcome.Reopened;
        }
        while(Now()-start<LimitMs){
            if(RunningClient()){
                if(!StopForReopen())return HandoverOutcome.StopFailed;
                Info("Verge relaunched during handover.");
                return HandoverOutcome.Reopened;
            }
            if(!RunningCore()){
                try{
                    if(ReadyBackup()){
                        Sleep(SettleMs);
                        if(RunningClient()){
                            if(!StopForReopen())return HandoverOutcome.StopFailed;
                            Info("Verge relaunched during handover.");
                            return HandoverOutcome.Reopened;
                        }
                        if(Now()-start>=LimitMs){
                            Info("Handover deadline reached during settle.");
                            return HandoverOutcome.Timeout;
                        }
                        if(RunningCore()||!ReadyBackup())continue;
                        bool own=OwnNetwork();
                        string target="127.0.0.1:"+Port();
                        if(!own){
                            Info((Standby?"Safe standby / ":"PolessGuard fallback / ")+target+
                                " / existing proxy or PAC preserved");
                            return HandoverOutcome.Preserved;
                        }
                        if((!Standby||ProxyWanted())&&CurrentProxy()!=target){
                            SetProxy();
                            long until=Now()+VerifyMs;
                            string seen=CurrentProxy();
                            while(seen!=target&&Now()<until&&Now()-start<LimitMs){
                                if(!OwnNetwork()){
                                    Info("Another proxy became active during verification. Existing settings preserved.");
                                    return HandoverOutcome.Preserved;
                                }
                                Sleep(VerifyPollMs);
                                seen=CurrentProxy();
                            }
                            if(seen!=target){
                                if(!OwnNetwork())return HandoverOutcome.Preserved;
                                if(Now()-start>=LimitMs){
                                    Info("Handover deadline reached while verifying the proxy.");
                                    return HandoverOutcome.Timeout;
                                }
                                Info("Proxy write was not observed for "+target+".");
                                return HandoverOutcome.WriteFailed;
                            }
                        }
                        Info((Standby?"Safe standby / ":"PolessGuard fallback / ")+target);
                        return HandoverOutcome.Takeover;
                    }
                    // Only a guard that this run did not start can be stale.
                    // A fresh guard may legitimately need up to 22 seconds.
                    if(started&&!RunningGuard())started=false;
                    if(RunningGuard()&&!started){
                        try{StopGuard();}
                        catch(Exception ex){Info("Guard stop failed / "+ex.Message);return HandoverOutcome.StopFailed;}
                    }
                    if(Now()>=retryAt&&!RunningGuard()){
                        retryAt=Now()+RetryMs;
                        SetFreePort();
                        if(OwnerMixed()==0&&OwnerEdge()==0&&!RunningClient()&&!RunningCore()){
                            StartGuard();
                            started=true;
                        }
                    }
                }catch(Exception ex){last=ex.Message;}
            }
            Sleep(200);
        }
        Info("Handover incomplete. "+(last.Length>0?last:"timeout"));
        return HandoverOutcome.Timeout;
    }
    bool StopForReopen(){
        if(!RunningGuard())return true;
        try{StopGuard();return true;}
        catch(Exception ex){Info("Guard stop failed / "+ex.Message);return false;}
    }
}

internal static class HandoverPolicy {
    internal static int ExitCode(HandoverOutcome o){
        switch(o){
            case HandoverOutcome.Takeover:return 0;
            case HandoverOutcome.Reopened:return 10;
            case HandoverOutcome.Preserved:return 11;
            case HandoverOutcome.Timeout:return 12;
            case HandoverOutcome.StopFailed:return 13;
            case HandoverOutcome.WriteFailed:return 14;
            default:return 15;
        }
    }
}
