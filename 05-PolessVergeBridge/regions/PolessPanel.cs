using System;
using System.Linq;
using System.Collections.Generic;
using System.Text;
using System.Text.RegularExpressions;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Windows.Automation;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Web.Script.Serialization;
using Accessibility;

// Region panel adapter for the signed Windows PolessVPN 2.0.0 desktop client.
// Scope is the current user's client window. No credentials, screen scraping or global input.
internal static class PolessPanel {
    static readonly string product=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"PolessVPN","PolessVPN.exe");
    const string sha="834B248E5A8162E13B8A6B3A91911F96DDF58BDEE34BB736142169D91F14DBE3";
    static readonly string[] codes=("HK TW SG JP KR VN PH MY TH IN US BR AR CA UA CH TR DE GB RU").Split(' ');
    static readonly string[] names=("香港 台湾 新加坡 日本 韩国 越南 菲律宾 马来西亚 泰国 印度 美国 巴西 阿根廷 加拿大 乌克兰 瑞士 土耳其 德国 英国 俄罗斯").Split(' ');
    static readonly string[] actions=("首页 节点 断开 连接 已保护 未连接 连接中 正在连接 切换中 亚太 美洲 欧洲 选择节点 自动选择 已连接 选择地区").Split(' ');
    const int maxElements=400;
    static IntPtr hwnd; static int pid;
    delegate bool EnumWin(IntPtr h,IntPtr ignored);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWin f,IntPtr val);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder text,int limit);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out int id);
    [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr handle,uint objectId,ref Guid id,[MarshalAs(UnmanagedType.Interface)] out IAccessible acc);
    [DllImport("oleacc.dll")] static extern int AccessibleChildren(IAccessible parent,int start,int count,[Out,MarshalAs(UnmanagedType.LPArray,SizeParamIndex=2)]object[] children,out int returned);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h,EnumWin each,IntPtr x);
    class Choice {
        public IAccessible node;
        public object child;
        public string region;
        public bool namedAction;
    }
    static void Visit(IAccessible n,List<Choice> results,int depth,ref int total){
        if(depth>14||++total>maxElements||n==null)return;
        int count=n.accChildCount;
        if(count<=0||count>maxElements)return;
        var items=new object[count];int got;
        if(AccessibleChildren(n,0,count,items,out got)<0)return;
        for(int i=0;i<got;i++){
            var item=items[i] as IAccessible;
            var parent=item??n;object child=item==null?items[i]:(object)0;
            try{
                string text=parent.get_accName(child);
                string code=Tile(text);
                if(code!=""){
                    string action="";
                    try{action=parent.get_accDefaultAction(child)??"";}catch{}
                    results.Add(new Choice{node=parent,child=child,region=code,namedAction=!string.IsNullOrEmpty(action)});
                }
                if(item!=null)Visit(item,results,depth+1,ref total);
            }catch(COMException){}
        }
    }
    static List<Choice> Legacy(){
        Verify();
        Guid id=typeof(IAccessible).GUID;
        var list=new List<IntPtr>{hwnd};
        EnumChildWindows(hwnd,delegate(IntPtr h,IntPtr x){int app;GetWindowThreadProcessId(h,out app);if(app==pid)list.Add(h);return true;},IntPtr.Zero);
        foreach(var h in list){
            IAccessible root;
            if(AccessibleObjectFromWindow(h,0xfffffffc,ref id,out root)!=0||root==null)continue;
            var found=new List<Choice>();
            int total=0;Visit(root,found,0,ref total);
            if(found.Count==20&&found.Select(c=>c.region).Distinct().Count()==20)return found;
        }
        return new List<Choice>();
    }
    static string Tile(string text){
        var parts=(text??"").Trim().Split(new[]{'\n','\r'},StringSplitOptions.RemoveEmptyEntries);
        if(parts.Length<2)return "";
        int i=Array.IndexOf(names,parts[0].Trim());
        return i<0?"":codes[i];
    }
    static void Identify(){
        using(var digest=SHA256.Create())using(var stream=File.OpenRead(product)){
            if(BitConverter.ToString(digest.ComputeHash(stream)).Replace("-","")!=sha)throw new InvalidOperationException("version");
        }
        var valid=new List<int>();
        foreach(var proc in Process.GetProcessesByName("PolessVPN"))using(proc) {
            if(proc.SessionId!=Process.GetCurrentProcess().SessionId)continue;
            if(string.Equals(proc.MainModule.FileName,product,StringComparison.OrdinalIgnoreCase))valid.Add(proc.Id);
        }
        if(valid.Count!=1)throw new InvalidOperationException("no-client");
        pid=valid[0];
        var windows=new List<IntPtr>();
        EnumWindows(delegate(IntPtr h,IntPtr x){
            int owner;
            GetWindowThreadProcessId(h,out owner);
            if(owner!=pid)return true;
            var caption=new StringBuilder(128);GetWindowText(h,caption,128);
            if(caption.ToString()=="PolessVPN")windows.Add(h);
            return true;
        },IntPtr.Zero);
        if(windows.Count!=1)throw new InvalidOperationException("ambiguous-window");
        hwnd=windows[0];
    }
    static void Verify(){
        int owner; GetWindowThreadProcessId(hwnd,out owner);
        if(!IsWindow(hwnd)||owner!=pid)throw new InvalidOperationException("client-changed");
    }
    internal class Widget {
        internal AutomationElement element;
        internal string name,role,label;
        internal bool inv,select,scroll,enabled,off;
    }
    static string Label(string name){
        string s=Regex.Replace(name??"",@"\s+"," ").Trim();
        foreach(string action in actions)if(s==action||s==action+". "+action)return action;
        for(int i=0;i<names.Length;i++){
            if(s.Contains(names[i]))return codes[i];
        }
        return "";
    }
    static List<Widget> Read(){
        Verify();
        var root=AutomationElement.FromHandle(hwnd);
        var result=new List<Widget>();
        {var req=new CacheRequest();
            req.TreeScope=TreeScope.Element;
            req.Add(AutomationElement.NameProperty);req.Add(AutomationElement.ControlTypeProperty);
            req.Add(AutomationElement.IsEnabledProperty);req.Add(AutomationElement.IsOffscreenProperty);
            req.Add(AutomationElement.IsInvokePatternAvailableProperty);
            req.Add(AutomationElement.IsSelectionItemPatternAvailableProperty);req.Add(AutomationElement.IsScrollPatternAvailableProperty);
            using(req.Activate()){
                var all=root.FindAll(TreeScope.Descendants,Condition.TrueCondition);
                if(all.Count>maxElements)throw new InvalidOperationException("unexpected-page");
                foreach(AutomationElement e in all){
                    var n=e.Cached.Name??"";
                    result.Add(new Widget{element=e,name=n,label=Label(n),role=e.Cached.ControlType.ProgrammaticName.Replace("ControlType.",""),
                        inv=(bool)e.GetCachedPropertyValue(AutomationElement.IsInvokePatternAvailableProperty),
                        select=(bool)e.GetCachedPropertyValue(AutomationElement.IsSelectionItemPatternAvailableProperty),
                        scroll=(bool)e.GetCachedPropertyValue(AutomationElement.IsScrollPatternAvailableProperty),
                        enabled=e.Cached.IsEnabled,off=e.Cached.IsOffscreen});
                }
            }
        }
        return result;
    }
    static string Area(List<Widget> all){
        var a=all.Where(c=>codes.Contains(c.label)&&c.name.Contains("·")).Select(w=>w.label).Distinct().ToList();
        if(a.Count==1&&all.Any(x=>x.label=="已保护"||x.label=="断开"))return a[0];
        return "";
    }
    static void Emit(object o){Console.WriteLine(new JavaScriptSerializer().Serialize(o));}
    static bool Navigate(string tab){
        if(tab!="首页"&&tab!="节点")return false;
        var btn=Read().Where(w=>w.label==tab&&w.role=="Button"&&w.enabled&&w.inv).ToList();
        if(btn.Count!=1)return false;
        var el=btn[0].element;
        Verify();
        if(el.Current.ProcessId!=pid||Label(el.Current.Name)!=tab)return false;
        ((InvokePattern)el.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
        return true;
    }
    static bool IsList(List<Widget> all){
        return all.Where(w=>codes.Contains(w.label)).Select(w=>w.label).Distinct().Count()>=3;
    }
    static List<Widget> Stable(){
        var all=Read();
        for(int i=0;i<12&&!all.Any(c=>c.label=="节点");i++){Thread.Sleep(130);all=Read();}
        return all;
    }
    static List<Widget> ShowList(){
        var all=Stable();
        if(!IsList(all)&&!Navigate("节点"))throw new InvalidOperationException("no-tab");
        for(int i=0;i<20;i++){
            Thread.Sleep(110);all=Read();
            if(all.Select(w=>Tile(w.name)).Where(c=>c!="").Distinct().Count()==codes.Length)break;
        }
        return all;
    }
    static string Home(){
        var all=Stable();
        if(Area(all)!="")return Area(all);
        if(!all.Any(w=>w.label=="连接")&&Navigate("首页")){
            for(int i=0;i<15;i++){
                Thread.Sleep(120);
                all=Read();
                if(Area(all)!="")return Area(all);
                if(all.Any(c=>c.label=="连接"))break;
            }
        }
        return "";
    }
    static int Catalog(){
        var all=Stable();
        bool home=Area(all)!="";
        try{
            all=ShowList();
            var items=all.Select(x=>Tile(x.name)).Where(s=>s!="").ToArray();
            var legacy=Legacy();
            Emit(new {mode="catalog",minimized=IsIconic(hwnd),visible=IsWindowVisible(hwnd),count=items.Length,
                accessible=legacy.Count,items=items});
            return items.Distinct().Count()==codes.Length&&items.Length==codes.Length?0:1;
        }finally{if(home&&IsList(all))Home();}
    }
    static int Inspect(){
        var all=Stable();
        var choices=all.Select(x=>Tile(x.name)).Where(c=>c!="").ToArray();
        Emit(new {mode="inspect",minimized=IsIconic(hwnd),visible=IsWindowVisible(hwnd),current=Area(all),regions=choices.Length,
            protectedState=Area(all)!="",nodeTab=all.Any(c=>c.label=="节点"&&c.inv)});
        return 0;
    }
    static string Header(List<Widget> all){
        if(!IsList(all))return Area(all);
        var tags=all.Where(w=>codes.Contains(w.label)&&w.name.Trim()==names[Array.IndexOf(codes,w.label)]).ToList();
        return tags.Count==1?tags[0].label:"";
    }
    static int Switch(string code){
        if(!codes.Contains(code))return 2;
        string previous=Home();
        if(previous=="")throw new InvalidOperationException("not-connected");
        if(code==previous){Emit(new {current=code,method="already-current",minimized=IsIconic(hwnd)});return 0;}
        string method="accessibility";
        bool changed=false;
        try {
            var all=ShowList();
            var rows=all.Where(w=>Tile(w.name)!="").ToList();
            if(rows.Count!=codes.Length||rows.Select(w=>Tile(w.name)).Distinct().Count()!=codes.Length)throw new InvalidOperationException("partial-list");
            if(Header(all)!=previous)throw new InvalidOperationException("state-changed");
            var tile=rows.Single(w=>Tile(w.name)==code);
            if(!tile.enabled||tile.element.Current.ProcessId!=pid)throw new InvalidOperationException("unavailable");
            var data=Legacy();
            var pick=data.SingleOrDefault(w=>w.region==code);
            if(pick==null||Tile(pick.node.get_accName(pick.child))!=code)throw new InvalidOperationException("no-region-action");
            Verify();
            try{pick.node.accDoDefaultAction(pick.child);}catch(COMException){method="unsupported";}
            for(int i=0;i<14;i++){
                Thread.Sleep(165);
                var next=Read();
                if(Header(next)==code){changed=true;break;}
                if(Header(next)!=""&&Header(next)!=previous)break;
            }
        }finally{
            if(IsList(Read()))Navigate("首页");
        }
        var actual="";
        for(int i=0;i<30;i++){
            Thread.Sleep(155);actual=Area(Read());
            if(actual==code)break;
            if(i>5&&!changed&&actual==previous)break;
        }
        Emit(new {current=actual,method=method,changed=changed,minimized=IsIconic(hwnd),error=actual==code?null:"region-not-confirmed"});
        return actual==code?0:1;
    }
    [MTAThread]
    static int Main(string[] args){
        Console.OutputEncoding=new UTF8Encoding(false);
        try {
            Identify();
            if(args.Length==1&&args[0]=="inspect")return Inspect();
            if(args.Length==1&&args[0]=="catalog")return Catalog();
            if(args.Length==2&&args[0]=="switch")return Switch(args[1]);
            return 2;
        }catch(Exception ex){
            var err=ex is InvalidOperationException&&Regex.IsMatch(ex.Message,@"^[a-z-]+$")?ex.Message:ex.GetType().Name;
            Emit(new {error=err});return 1;
        }
    }
}
