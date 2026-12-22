using System;
using System.IO;
using System.Text;
using System.Net;
using System.Net.Sockets;
using System.Diagnostics;

// A listening socket and a successful HTTP CONNECT can both precede the first
// usable rule table. Verify data delivery through the intended proxy to a fresh
// loopback socket. No public website, DNS or client credentials are involved.
internal static class BridgeProbe {
    static void Send(NetworkStream stream,string data){
        var bytes=Encoding.ASCII.GetBytes(data);
        stream.Write(bytes,0,bytes.Length);
    }
    static string Headers(NetworkStream stream,Stopwatch timer){
        var data=new StringBuilder();
        while(data.Length<2048&&timer.ElapsedMilliseconds<1200){
            int b=stream.ReadByte();
            if(b<0)break;
            data.Append((char)b);
            int n=data.Length;
            if(n>=4&&data[n-4]=='\r'&&data[n-3]=='\n'&&data[n-2]=='\r'&&data[n-1]=='\n')
                return data.ToString();
        }
        throw new IOException("Incomplete loopback response");
    }
    internal static bool Through(int port){
        var timer=Stopwatch.StartNew();
        var origin=new TcpListener(IPAddress.Loopback,0);
        try{
            var listener=origin.Server;
            listener.ExclusiveAddressUse=true;
            origin.Start(1);
            string address=origin.LocalEndpoint.ToString();
            string token=Guid.NewGuid().ToString("N");
            using(var c=new TcpClient(AddressFamily.InterNetwork)){
                c.ReceiveTimeout=850;c.SendTimeout=850;c.NoDelay=true;
                if(!c.ConnectAsync(IPAddress.Loopback,port).Wait(650))return false;
                NetworkStream s=c.GetStream();
                Send(s,"CONNECT "+address+" HTTP/1.1\r\nHost: "+address+"\r\n\r\n");
                if(!Headers(s,timer).StartsWith("HTTP/1.1 200 ",StringComparison.Ordinal))return false;
                Send(s,"GET /"+token+" HTTP/1.1\r\nHost: "+address+"\r\nConnection: close\r\n\r\n");
                if(!listener.Poll(650000,SelectMode.SelectRead))return false;
                using(var dst=origin.AcceptTcpClient()){
                    dst.ReceiveTimeout=650;dst.SendTimeout=650;
                    var inbound=dst.GetStream();
                    if(!Headers(inbound,timer).StartsWith("GET /"+token+" HTTP/",StringComparison.Ordinal))return false;
                    Send(inbound,"HTTP/1.1 204 No Content\r\nX-Probe: "+token+"\r\nConnection: close\r\n\r\n");
                    return Headers(s,timer).Contains("X-Probe: "+token+"\r\n");
                }
            }
        }catch(IOException){return false;}
        catch(SocketException){return false;}
        catch(AggregateException){return false;}
        finally{origin.Stop();}
    }
}
