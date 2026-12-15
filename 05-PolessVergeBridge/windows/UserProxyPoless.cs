using System;
using System.Runtime.InteropServices;
using System.ComponentModel;

public class UserProxyPoless{
  [StructLayout(LayoutKind.Sequential)]
  struct PerConnList {
    public int size;
    public IntPtr connection;
    public int count;
    public int error;
    public IntPtr options;
  }
  [StructLayout(LayoutKind.Explicit,Size=16)]
  struct PerConnOption {
    [FieldOffset(0)]public int option;
    [FieldOffset(8)]public int flags;
    [FieldOffset(8)]public IntPtr str;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct IEConfig {
    [MarshalAs(UnmanagedType.Bool)]public bool autoDetect;
    public IntPtr configUrl,proxy,bypass;
  }
  [DllImport("wininet.dll",EntryPoint="InternetSetOptionW",SetLastError=true)]
  static extern bool Change(IntPtr handle,int option,ref PerConnList list,int size);
  [DllImport("wininet.dll",EntryPoint="InternetSetOptionW",SetLastError=true)]
  static extern bool Notify(IntPtr handle,int option,IntPtr value,int size);
  [DllImport("winhttp.dll",SetLastError=true)]
  static extern bool WinHttpGetIEProxyConfigForCurrentUser(out IEConfig config);
  [DllImport("kernel32.dll")]static extern IntPtr GlobalFree(IntPtr mem);

  public static string GetProxy() {
    IEConfig c;
    if(!WinHttpGetIEProxyConfigForCurrentUser(out c))throw new Win32Exception();
    try{return Marshal.PtrToStringUni(c.proxy)??"";}
    finally{
      if(c.proxy!=IntPtr.Zero)GlobalFree(c.proxy);
      if(c.configUrl!=IntPtr.Zero)GlobalFree(c.configUrl);
      if(c.bypass!=IntPtr.Zero)GlobalFree(c.bypass);
    }
  }

  public static void Set(int flags,string proxy) {
    if(IntPtr.Size!=8)throw new PlatformNotSupportedException();
    IntPtr name=Marshal.StringToHGlobalUni(proxy);
    IntPtr buf=Marshal.AllocHGlobal(32);
    try {
      PerConnOption a=new PerConnOption();a.option=1;a.flags=flags;
      PerConnOption b=new PerConnOption();b.option=2;b.str=name;
      Marshal.StructureToPtr(a,buf,false);
      Marshal.StructureToPtr(b,IntPtr.Add(buf,16),false);
      PerConnList data=new PerConnList();data.size=Marshal.SizeOf(typeof(PerConnList));
      data.count=2;data.options=buf;
      if(!Change(IntPtr.Zero,75,ref data,data.size))throw new Win32Exception();
      Notify(IntPtr.Zero,39,IntPtr.Zero,0);
      Notify(IntPtr.Zero,37,IntPtr.Zero,0);
    }finally{Marshal.FreeHGlobal(buf);Marshal.FreeHGlobal(name);}
  }
}