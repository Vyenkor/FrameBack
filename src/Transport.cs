using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.IO.Ports;
using System.Net;
using System.Net.Sockets;
using System.Text.RegularExpressions;
using System.Threading;

public class Request {
    public int id {get;set;}
    public string op {get;set;}
    public string mode {get;set;}
    public string ip {get;set;}
    public int port {get;set;}
    public string serial {get;set;}
    public int speed {get;set;}
    public int bits {get;set;}
    public string parity {get;set;}
    public int stop {get;set;}
    public string hex {get;set;}
}

// One worker owns each connection. Serial reads never run on the UI thread.
public sealed class Transport {
    readonly Request config;
    readonly Action<string,string> notify;
    readonly BlockingCollection<byte[]> queue = new BlockingCollection<byte[]>(1);
    volatile bool closed;
    TcpClient client;
    SerialPort serial;

    public Transport(Request options, Action<string,string> output) {
        config=options;
        notify=output;
    }
    public void Start() { new Thread(Run) { IsBackground=true }.Start(); }
    public void Close() { closed=true; }
    public void Send(string text) {
        string digits=text.Replace(" ","");
        if (digits.Length==0 || digits.Length%2!=0) throw new FormatException("HEX 字节不完整");
        var bytes=new byte[digits.Length/2];
        for(int i=0;i<bytes.Length;i++) bytes[i]=Convert.ToByte(digits.Substring(2*i,2),16);
        if(!queue.TryAdd(bytes)) throw new IOException("上一条请求尚未完成");
    }
    void Open() {
        if(config.mode=="TCP") {
            client=new TcpClient { NoDelay=true, SendTimeout=3000, ReceiveTimeout=1000 };
            var octets=Array.ConvertAll(config.ip.Split('.'),x=>Byte.Parse(x));
            var connect=client.ConnectAsync(new IPAddress(octets),config.port);
            if(!connect.Wait(4000)) throw new TimeoutException("连接超时");
        } else {
            if(!Regex.IsMatch(config.serial??"", @"^COM[1-9]\d*$")) throw new IOException("请选择串口");
            serial=new SerialPort(config.serial,config.speed,
                config.parity=="奇"?Parity.Odd:config.parity=="偶"?Parity.Even:Parity.None,
                config.bits,config.stop==2?StopBits.Two:StopBits.One);
            serial.ReadTimeout=500;
            serial.WriteTimeout=3000;
            serial.Open();
        }
    }
    void Report(string kind,byte[] data) { notify(kind,BitConverter.ToString(data).Replace('-',' ')); }
    void Run() {
        string stage="连接失败",error="";
        var input=new MemoryStream();
        try {
            Open();
            if(closed)return;
            notify("opened","");
            var clock=Stopwatch.StartNew();
            var buffer=new byte[8192];
            long last=0,deadline=0;
            int gap=serial==null?40:Math.Max(12,44000/config.speed);
            stage="接收失败";
            while(!closed) {
                bool eof=client!=null && client.Client.Poll(0,SelectMode.SelectRead) && client.Available==0;
                int available=client!=null?client.Available:serial.BytesToRead;
                if(available>0) {
                    int size=Math.Min(available,buffer.Length);
                    int count=client!=null?client.GetStream().Read(buffer,0,size):serial.Read(buffer,0,size);
                    if(count==0)throw new IOException("对方已断开连接");
                    input.Write(buffer,0,count);
                    last=clock.ElapsedMilliseconds;
                }
                // Standard TCP frames carry a length field. Preserve opaque bytes
                // and flush them after an idle interval, even for a partial frame.
                if(input.Length>0) {
                    byte[] data=input.GetBuffer();
                    bool mbap=client!=null && input.Length>=6 && data[2]==0 && data[3]==0;
                    int length=mbap?6+256*data[4]+data[5]:0;
                    bool header=length>=8 && length<=260;
                    bool complete=header && input.Length>=length;
                    int wait=header?2000:gap;
                    if(complete || eof || last+wait<=clock.ElapsedMilliseconds || input.Length>=65536) {
                        int n=complete?length:(int)input.Length;
                        var packet=new byte[n];
                        Array.Copy(data,packet,n);
                        int rest=(int)input.Length-n;
                        Array.Copy(data,n,data,0,rest);
                        input.SetLength(rest);
                        input.Position=rest;
                        Report("RX",packet);
                        deadline=0;
                        continue;
                    }
                }
                if(eof)throw new IOException("对方已断开连接");
                if(deadline!=0 && clock.ElapsedMilliseconds>=deadline && input.Length==0) {
                    deadline=0;
                    notify("timeout","");
                }
                byte[] output;
                if(queue.TryTake(out output,5) && !closed) {
                    stage="发送失败";
                    if(client!=null)client.GetStream().Write(output,0,output.Length);
                    else serial.Write(output,0,output.Length);
                    Report("TX",output);
                    deadline=clock.ElapsedMilliseconds+2000;
                    stage="接收失败";
                }
            }
        } catch(UnauthorizedAccessException) {
            error=config.serial+" 被占用，请关闭占用程序后重新打开串口";
        } catch(Exception ex) {
            if(!closed)error=stage+"，"+ex.GetBaseException().Message;
        } finally {
            if(input.Length>0)Report("RX",input.ToArray());
            try { if(client!=null)client.Close(); if(serial!=null)serial.Dispose(); }
            catch(Exception ex) {error=ex.Message;}
            notify("closed",error);
        }
    }
}
