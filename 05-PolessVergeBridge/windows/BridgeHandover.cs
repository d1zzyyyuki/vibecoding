using System;

// Pure post-GUI handover orchestration. Process, port and proxy access is
// supplied by the launcher, so the state machine is testable with fakes and a
// fake clock. 0 is only returned when the standby takeover really completed.
internal enum HandoverOutcome { Takeover, Reopened, Preserved, Timeout, StopFailed }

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
                        if(RunningClient()||RunningCore()||!ReadyBackup())continue;
                        bool own=OwnNetwork();
                        string target="127.0.0.1:"+Port();
                        if(own&&(!Standby||ProxyWanted())&&CurrentProxy()!=target)SetProxy();
                        Info((Standby?"Safe standby / ":"PolessGuard fallback / ")+target+
                            (own?"":" / existing proxy or PAC preserved"));
                        return own?HandoverOutcome.Takeover:HandoverOutcome.Preserved;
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
            default:return 14;
        }
    }
}
