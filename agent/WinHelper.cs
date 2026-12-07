// Windows 主機輸入 / 截圖 / 音量 helper(PowerShell Add-Type 編譯,C# 5 語法;不需要 .NET SDK)。
// 由 winHost.ps1 載入,windowsClient.mjs 透過 stdin/stdout 的 JSON 行呼叫。
// 座標一律是「主螢幕實體像素」(程序設為 DPI aware;截圖與 SendInput 同一個空間)。
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// ── WASAPI(音量讀取)的 COM 介面 ────────────────────────────────────────────
//
// 為什麼不是用 ffmpeg 錄音:ffmpeg 在 Windows 的音訊輸入走 dshow,而 dshow 不暴露
// WASAPI loopback —— 要錄系統「播放出去」的聲音得先裝虛擬音訊驅動
// (virtual-audio-capturer / VB-CABLE 之類),那是核心模式驅動,在用完就消失的
// stream session 裡裝不了(見 agent/windowsCapture.mjs 的註解)。
//
// IAudioMeterInformation 不必裝任何東西、也不必開音訊串流:它直接問系統
// 「這個輸出端點現在的峰值是多少」。要判斷「遊戲有沒有在出聲」這就夠了。
//
// 介面方法**必須按 vtable 原順序宣告**(用不到的也要佔位),少一個後面全部錯位。

// 每個方法都要標 [PreserveSig]。
//
// 不標的話 COM interop 會把宣告的 int 回傳值當成額外的 [out, retval] 參數,然後自己
// 把真正的 HRESULT 轉成例外 —— 於是 `if (x.Method(...) == 0)` 檢查到的是一個未初始化
// 的值。實測這會表現成「有時候好、有時候丟 0x80070490」,而不是乾淨地失敗。
// (NAudio 之類的現成繫結也都是標 [PreserveSig] 的。)

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator
{
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
}

[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceCollection
{
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int Item(int index, out IMMDevice device);
}

// 程序層級的音訊 session。端點層的量表不動時,遊戲程序自己建立的 session 仍可能量得到
// —— 而且順便知道是「哪個程序」在出聲。
[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionManager2
{
    // 前兩個是 IAudioSessionManager 的,用不到但必須佔位(vtable 位置)。
    [PreserveSig] int GetAudioSessionControl(IntPtr guid, uint flags, out IntPtr ctl);
    [PreserveSig] int GetSimpleAudioVolume(IntPtr guid, int flags, out IntPtr vol);
    [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator e);
}

[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionEnumerator
{
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetSession(int index, out IAudioSessionControl2 session);
}

[ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionControl2
{
    // IAudioSessionControl 的九個:只用第一個(GetState),其餘純佔位。
    [PreserveSig] int GetState(out int state);
    [PreserveSig] int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    [PreserveSig] int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string name, IntPtr ctx);
    [PreserveSig] int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string path);
    [PreserveSig] int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string path, IntPtr ctx);
    [PreserveSig] int GetGroupingParam(out Guid g);
    [PreserveSig] int SetGroupingParam(IntPtr g, IntPtr ctx);
    [PreserveSig] int RegisterAudioSessionNotification(IntPtr n);
    [PreserveSig] int UnregisterAudioSessionNotification(IntPtr n);
    // IAudioSessionControl2 新增的:要的是 GetProcessId。
    [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetProcessId(out int pid);
    [PreserveSig] int IsSystemSoundsSession();
    [PreserveSig] int SetDuckingPreference(bool opt);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice
{
    [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    [PreserveSig] int OpenPropertyStore(int access, out IntPtr store);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetState(out int state);
}

[ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioMeterInformation
{
    [PreserveSig] int GetPeakValue(out float peak);
}

public static class WinHelper
{
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy, mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public int dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public int type; public INPUTUNION u; }
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern IntPtr SetProcessDpiAwarenessContext(IntPtr v);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    delegate bool EnumWindowsProc(IntPtr h, IntPtr p);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr p);

    const int MOUSEEVENTF_MOVE = 0x0001, LEFTDOWN = 0x0002, LEFTUP = 0x0004, ABSOLUTE = 0x8000, VIRTUALDESK = 0x4000;
    const int KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_UNICODE = 0x0004;

    public static void Init()
    {
        // PER_MONITOR_AWARE_V2 = -4;失敗退回系統 DPI aware。
        try { if (SetProcessDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero) SetProcessDPIAware(); } catch { SetProcessDPIAware(); }
    }

    public static int Width { get { return GetSystemMetrics(0); } }
    public static int Height { get { return GetSystemMetrics(1); } }

    /// 主螢幕截圖 → PNG base64。
    public static string Shot()
    {
        int w = Width, h = Height;
        using (var bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb))
        using (var g = Graphics.FromImage(bmp))
        using (var ms = new MemoryStream())
        {
            g.CopyFromScreen(0, 0, 0, 0, new Size(w, h));
            bmp.Save(ms, ImageFormat.Png);
            return Convert.ToBase64String(ms.ToArray());
        }
    }

    static INPUT Mouse(int x, int y, int flags)
    {
        // 絕對座標 0..65535 對應主螢幕。
        var i = new INPUT { type = 0 };
        i.u.mi.dx = (int)Math.Round(x * 65535.0 / Math.Max(1, Width - 1));
        i.u.mi.dy = (int)Math.Round(y * 65535.0 / Math.Max(1, Height - 1));
        i.u.mi.dwFlags = flags | ABSOLUTE | MOUSEEVENTF_MOVE;
        return i;
    }
    static void Send(params INPUT[] inputs) { SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))); }

    public static void Click(int x, int y)
    {
        SetCursorPos(x, y);
        Send(Mouse(x, y, 0));
        Send(Mouse(x, y, LEFTDOWN));
        Thread.Sleep(60);
        Send(Mouse(x, y, LEFTUP));
    }

    const int RIGHTDOWN = 0x0008, RIGHTUP = 0x0010, WHEEL = 0x0800;

    /// 右鍵點一下。
    public static void RightClick(int x, int y)
    {
        SetCursorPos(x, y);
        Send(Mouse(x, y, 0));
        Send(Mouse(x, y, RIGHTDOWN));
        Thread.Sleep(60);
        Send(Mouse(x, y, RIGHTUP));
    }

    /// 雙擊:兩下之間隔 60ms(Windows 預設雙擊時間 500ms 內),同一個位置。
    /// 必須在主機上一次送完 —— 拆成兩筆遠端指令,中間的網路延遲會讓遊戲只看到兩次單擊。
    public static void DoubleClick(int x, int y)
    {
        SetCursorPos(x, y);
        Send(Mouse(x, y, 0));
        Send(Mouse(x, y, LEFTDOWN));
        Thread.Sleep(40);
        Send(Mouse(x, y, LEFTUP));
        Thread.Sleep(60);
        Send(Mouse(x, y, LEFTDOWN));
        Thread.Sleep(40);
        Send(Mouse(x, y, LEFTUP));
    }

    /// 滑鼠滾輪:notches 正 = 往下捲(WHEEL_DELTA 為負),一格一格送,遊戲才收得到每一格。
    public static void Wheel(int x, int y, int notches)
    {
        SetCursorPos(x, y);
        Send(Mouse(x, y, 0));
        int n = Math.Max(-20, Math.Min(20, notches));
        for (int k = 0; k < Math.Abs(n); k++)
        {
            var i = new INPUT { type = 0 };
            i.u.mi.mouseData = n > 0 ? -120 : 120;
            i.u.mi.dwFlags = WHEEL;
            Send(i);
            Thread.Sleep(30);
        }
    }

    /// 按住左鍵沿著多個點走(實際拖過的軌跡),總時長 ms 平均分到每一段,每段再切成約 16ms 的小步。
    public static void PathDrag(int[] xs, int[] ys, int ms)
    {
        int n = Math.Min(xs.Length, ys.Length);
        if (n < 2) return;
        SetCursorPos(xs[0], ys[0]);
        Send(Mouse(xs[0], ys[0], 0));
        Send(Mouse(xs[0], ys[0], LEFTDOWN));
        int seg = Math.Max(16, ms / (n - 1));
        for (int s = 1; s < n; s++)
        {
            int sub = Math.Max(1, seg / 16);
            for (int k = 1; k <= sub; k++)
            {
                int px = xs[s - 1] + (xs[s] - xs[s - 1]) * k / sub, py = ys[s - 1] + (ys[s] - ys[s - 1]) * k / sub;
                Send(Mouse(px, py, 0));
                Thread.Sleep(Math.Max(1, seg / sub));
            }
        }
        Send(Mouse(xs[n - 1], ys[n - 1], LEFTUP));
    }

    /// 按住拖曳(滑動 / 搖桿 / 長按):從 (x,y) 到 (x2,y2),總時長 ms,中間持續送移動事件。
    public static void Drag(int x, int y, int x2, int y2, int ms)
    {
        SetCursorPos(x, y);
        Send(Mouse(x, y, 0));
        Send(Mouse(x, y, LEFTDOWN));
        int steps = Math.Max(1, ms / 16);
        for (int k = 1; k <= steps; k++)
        {
            int px = x + (x2 - x) * k / steps, py = y + (y2 - y) * k / steps;
            Send(Mouse(px, py, 0));
            Thread.Sleep(Math.Max(1, ms / steps));
        }
        Send(Mouse(x2, y2, LEFTUP));
    }

    /// 輸入文字(Unicode,中文也可以)。
    public static void TypeText(string text)
    {
        foreach (char c in text)
        {
            var down = new INPUT { type = 1 }; down.u.ki.wScan = c; down.u.ki.dwFlags = KEYEVENTF_UNICODE;
            var up = new INPUT { type = 1 }; up.u.ki.wScan = c; up.u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
            Send(down, up);
            Thread.Sleep(15);
        }
    }

    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);
    const int KEYEVENTF_EXTENDEDKEY = 0x0001;

    /// 方向鍵、Insert/Delete/Home/End/PageUp/PageDown 等是「延伸鍵」,掃描碼要帶 E0 前綴旗標。
    static bool IsExtended(int vk)
    {
        return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0x6F || vk == 0x90 || vk == 0xA3 || vk == 0xA5;
    }

    /// 按一個虛擬鍵(VK code,例:0x1B = Esc、0x0D = Enter),按住 holdMs 毫秒後放開。
    ///
    /// 2026-12-04(SuperTux,SDL2):原本只送 wVk、掃描碼 0、按下與放開同一次 SendInput ——
    /// 用掃描碼判鍵的遊戲(SDL、DirectInput、Unity 新輸入系統)完全收不到,世界地圖上按 Enter 沒反應。
    /// 現在同時帶 VK 與對應的掃描碼,並真的按住一小段時間(逐幀輪詢鍵盤狀態的遊戲才看得到)。
    public static void Key(int vk, int holdMs = 80)
    {
        ushort scan = (ushort)MapVirtualKey((uint)vk, 0);
        int ext = IsExtended(vk) ? KEYEVENTF_EXTENDEDKEY : 0;
        var down = new INPUT { type = 1 }; down.u.ki.wVk = (ushort)vk; down.u.ki.wScan = scan; down.u.ki.dwFlags = ext;
        var up = new INPUT { type = 1 }; up.u.ki.wVk = (ushort)vk; up.u.ki.wScan = scan; up.u.ki.dwFlags = ext | KEYEVENTF_KEYUP;
        Send(down);
        Thread.Sleep(Math.Max(20, Math.Min(10000, holdMs)));
        Send(up);
    }

    /// 某個程序(含子程序同名)最大的可見視窗;找不到回 Zero。
    public static IntPtr MainWindowOf(string processName)
    {
        IntPtr best = IntPtr.Zero; long bestArea = 0;
        var ids = new System.Collections.Generic.HashSet<int>();
        foreach (var p in Process.GetProcessesByName(processName)) ids.Add(p.Id);
        EnumWindows(delegate (IntPtr h, IntPtr p)
        {
            if (!IsWindowVisible(h)) return true;
            int pid; GetWindowThreadProcessId(h, out pid);
            if (!ids.Contains(pid)) return true;
            RECT r; GetWindowRect(h, out r);
            long a = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
            if (a > bestArea) { bestArea = a; best = h; }
            return true;
        }, IntPtr.Zero);
        return best;
    }

    /// 遊戲是否在前景(前景視窗屬於這個程序)。
    public static bool IsForeground(string processName)
    {
        var fg = GetForegroundWindow(); int pid; GetWindowThreadProcessId(fg, out pid);
        foreach (var p in Process.GetProcessesByName(processName)) if (p.Id == pid) return true;
        return false;
    }

    /// 目前前景視窗所屬的程序名稱(不含 .exe);取不到回空字串。
    ///
    /// 用途:啟動器型的遊戲(例如 Gamania Games Manager → 新楓之谷)真正的遊戲是**另一個程序**,
    /// 我們啟動的那個 exe 交棒後可能就結束了。只盯著啟動的 exe 會得到兩個錯誤結論:
    /// 「程序不在了 = 當掉了,重開」以及「前景不是它 = 失焦了,搶回來」——
    /// 前者會在遊戲上面一直重開啟動器,後者會把焦點從遊戲搶走。
    /// 所以要能問「現在前景到底是誰」,把它學進追蹤名單。
    public static string ForegroundName()
    {
        var fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return "";
        int pid; GetWindowThreadProcessId(fg, out pid);
        if (pid == 0) return "";
        try { return Process.GetProcessById(pid).ProcessName; }
        catch { return ""; }
    }

    public static bool Focus(string processName)
    {
        var h = MainWindowOf(processName);
        if (h == IntPtr.Zero) return false;
        ShowWindow(h, 9); // SW_RESTORE
        return SetForegroundWindow(h);
    }

    public static string WindowRect(string processName)
    {
        var h = MainWindowOf(processName);
        if (h == IntPtr.Zero) return "";
        RECT r; GetWindowRect(h, out r);
        return string.Format("{0},{1},{2},{3}", r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top);
    }

    // ── 音量 ────────────────────────────────────────────────────────────────

    static readonly Guid CLSID_MMDeviceEnumerator = new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E");
    const int eRender = 0, eConsole = 0, CLSCTX_INPROC_SERVER = 1;
    /// 列舉端點時把所有狀態都算進來(ACTIVE / DISABLED / NOTPRESENT / UNPLUGGED)。
    /// 只看 ACTIVE 會漏掉「存在但沒被啟用」的虛擬裝置,而那正是可能的答案。
    const int DEVICE_STATEMASK_ALL = 0x0000000F;

    static string JsonStr(string s)
    {
        if (s == null) return "\"\"";
        var sb = new StringBuilder("\"");
        foreach (char c in s)
        {
            if (c == '"' || c == '\\') sb.Append('\\').Append(c);
            else if (c < ' ') sb.Append(' ');
            else sb.Append(c);
        }
        return sb.Append('"').ToString();
    }

    /// 產生一段正弦波的 WAV(記憶體內,不碰檔案系統)。
    ///
    /// 為什麼不播 C:\Windows\Media 裡的 wav:Windows Server 的精簡安裝不保證有那些檔案,
    /// 而「找不到檔案」會被誤讀成「這台機器沒有聲音」。自己生一段就沒有這個變數。
    static byte[] SineWav(int ms, int freq)
    {
        int rate = 44100, bits = 16, ch = 1;
        int samples = rate * ms / 1000;
        int dataLen = samples * ch * bits / 8;
        var m = new MemoryStream();
        var w = new BinaryWriter(m);
        w.Write(Encoding.ASCII.GetBytes("RIFF")); w.Write(36 + dataLen);
        w.Write(Encoding.ASCII.GetBytes("WAVE"));
        w.Write(Encoding.ASCII.GetBytes("fmt ")); w.Write(16);
        w.Write((short)1); w.Write((short)ch); w.Write(rate);
        w.Write(rate * ch * bits / 8); w.Write((short)(ch * bits / 8)); w.Write((short)bits);
        w.Write(Encoding.ASCII.GetBytes("data")); w.Write(dataLen);
        for (int i = 0; i < samples; i++)
        {
            double t = (double)i / rate;
            w.Write((short)(Math.Sin(2 * Math.PI * freq * t) * 12000));
        }
        w.Flush();
        return m.ToArray();
    }

    /// 一次取樣的 JSON(與 AudioSample 的回傳形狀相同,讓解析端只有一套邏輯)。
    static string SampleJson(bool ok, float peak, float avg, int samples, string device, string why)
    {
        var ci = System.Globalization.CultureInfo.InvariantCulture;
        if (!ok) return "{\"ok\":false,\"why\":" + JsonStr(why) + "}";
        return "{\"ok\":true,\"peak\":" + peak.ToString("0.00000", ci)
            + ",\"avg\":" + avg.ToString("0.00000", ci)
            + ",\"samples\":" + samples
            + ",\"device\":" + JsonStr(device) + "}";
    }

    /// 預設輸出端點的音量表(連同它的 id 與狀態);取不到回 null,原因寫在 why。
    static IAudioMeterInformation DefaultMeter(out string id, out int state, out string why)
    {
        id = ""; state = 0; why = "";
        try
        {
            var t = Type.GetTypeFromCLSID(CLSID_MMDeviceEnumerator);
            if (t == null) { why = "no-mmdeviceenumerator"; return null; }
            var en = (IMMDeviceEnumerator)Activator.CreateInstance(t);
            IMMDevice dev;
            int hr = en.GetDefaultAudioEndpoint(eRender, eConsole, out dev);
            if (hr != 0 || dev == null) { why = "no-endpoint(hr=" + hr + ")"; return null; }
            dev.GetId(out id);
            dev.GetState(out state);
            var m = MeterOf(dev);
            if (m == null) { why = "activate-failed"; return null; }
            return m;
        }
        catch (Exception e) { why = e.Message; return null; }
    }

    /// 從一個端點取出音量表;取不到回 null。
    static IAudioMeterInformation MeterOf(IMMDevice dev)
    {
        try
        {
            var iid = typeof(IAudioMeterInformation).GUID;
            object o;
            if (dev.Activate(ref iid, CLSCTX_INPROC_SERVER, IntPtr.Zero, out o) != 0 || o == null) return null;
            return (IAudioMeterInformation)o;
        }
        catch { return null; }
    }

    /// 在 ms 毫秒內連續讀一組量表,回各自的峰值最大值。
    static float[] PeakBurst(IAudioMeterInformation[] meters, int ms)
    {
        var max = new float[meters.Length];
        int n = Math.Max(1, Math.Min(400, ms / 10));
        for (int k = 0; k < n; k++)
        {
            for (int j = 0; j < meters.Length; j++)
            {
                if (meters[j] == null) continue;
                float p;
                if (meters[j].GetPeakValue(out p) == 0 && p > max[j]) max[j] = p;
            }
            if (k + 1 < n) Thread.Sleep(10);
        }
        return max;
    }

    /// <summary>
    /// 列舉某個端點上的程序層級 session,量 ms 毫秒,回 JSON 陣列。
    ///
    /// **每次都重新列舉**,不能沿用之前那一份:session 是在程序開始播放時才建立的。
    /// 本機實測:在播測試音之前列舉,清單裡沒有播放者自己(只有早就在跑的 Unity),
    /// 所以那一輪量到的全是 0 —— 看起來像「session 層級量不到」,其實是列舉時機不對。
    /// </summary>
    static string SessionsJson(IMMDevice def, int ms, out string err)
    {
        err = "";
        if (def == null) { err = "no-default-endpoint"; return "[]"; }
        try
        {
            var iid = typeof(IAudioSessionManager2).GUID;
            object o;
            if (def.Activate(ref iid, CLSCTX_INPROC_SERVER, IntPtr.Zero, out o) != 0 || o == null) { err = "no-session-manager"; return "[]"; }
            IAudioSessionEnumerator se;
            if (((IAudioSessionManager2)o).GetSessionEnumerator(out se) != 0 || se == null) { err = "no-session-enumerator"; return "[]"; }
            int sc;
            se.GetCount(out sc);
            var pids = new int[sc];
            var states = new int[sc];
            var meters = new IAudioMeterInformation[sc];
            for (int i = 0; i < sc; i++)
            {
                IAudioSessionControl2 c;
                if (se.GetSession(i, out c) != 0 || c == null) continue;
                c.GetProcessId(out pids[i]);
                c.GetState(out states[i]);
                meters[i] = c as IAudioMeterInformation;
            }
            var peaks = PeakBurst(meters, ms);
            var sb = new StringBuilder("[");
            for (int i = 0; i < sc; i++)
            {
                if (i > 0) sb.Append(',');
                string pname = "";
                try { pname = Process.GetProcessById(pids[i]).ProcessName; } catch { pname = ""; }
                sb.Append("{\"pid\":").Append(pids[i])
                  .Append(",\"name\":").Append(JsonStr(pname))
                  .Append(",\"state\":").Append(states[i])
                  .Append(",\"meter\":").Append(meters[i] != null ? "true" : "false")
                  .Append(",\"peak\":").Append(peaks[i].ToString("0.00000", System.Globalization.CultureInfo.InvariantCulture))
                  .Append('}');
            }
            return sb.Append(']').ToString();
        }
        catch (Exception e) { err = e.Message; return "[]"; }
    }

    /// <summary>
    /// 音訊診斷:列出所有輸出端點與程序層級的 audio session,在「安靜時 / 播測試音時」各量一輪,
    /// 看是哪一個會動。
    ///
    /// 為什麼需要它:AudioSelfTest 在 GameLift 主機上回 test-tone-not-heard —— 預設端點是真的
    /// (state=ACTIVE、id 真實),但播出去的聲音量表不動。所以問題是「我們量錯了地方」,
    /// 而要知道正確的地方在哪,得把所有候選都列出來同時量。一次把答案拿齊,
    /// 不要每試一個猜測就燒一個 GPU session。
    /// </summary>
    public static string AudioDiagnose()
    {
        try
        {
            var t = Type.GetTypeFromCLSID(CLSID_MMDeviceEnumerator);
            if (t == null) return "{\"error\":\"no-mmdeviceenumerator\"}";
            var en = (IMMDeviceEnumerator)Activator.CreateInstance(t);

            string defaultId = "";
            IMMDevice def = null;
            if (en.GetDefaultAudioEndpoint(eRender, eConsole, out def) == 0 && def != null) def.GetId(out defaultId);

            // 所有輸出端點(不只 ACTIVE —— 存在但未啟用的虛擬裝置正是可能的答案)。
            IMMDeviceCollection col;
            int hr = en.EnumAudioEndpoints(eRender, DEVICE_STATEMASK_ALL, out col);
            if (hr != 0 || col == null) return "{\"error\":\"enum-failed\",\"hr\":" + hr + "}";
            int count;
            col.GetCount(out count);

            var ids = new string[count];
            var states = new int[count];
            var epMeters = new IAudioMeterInformation[count];
            for (int i = 0; i < count; i++)
            {
                IMMDevice d;
                if (col.Item(i, out d) != 0 || d == null) continue;
                d.GetId(out ids[i]);
                d.GetState(out states[i]);
                epMeters[i] = MeterOf(d);
            }

            string errIdle, errDuring;
            var epIdle = PeakBurst(epMeters, 200);
            string sessIdle = SessionsJson(def, 200, out errIdle);

            float[] epDuring;
            string sessDuring;
            var wav = SineWav(1500, 440);
            using (var ms = new MemoryStream(wav))
            using (var player = new System.Media.SoundPlayer(ms))
            {
                player.Load();
                player.Play();
                Thread.Sleep(120);
                epDuring = PeakBurst(epMeters, 300);
                // 播放中才列舉:播放者自己的 session 這時才存在。
                sessDuring = SessionsJson(def, 300, out errDuring);
                player.Stop();
            }

            var sb = new StringBuilder();
            sb.Append("{\"default\":").Append(JsonStr(defaultId));
            sb.Append(",\"endpoints\":[");
            for (int i = 0; i < count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append("{\"id\":").Append(JsonStr(ids[i] ?? ""))
                  .Append(",\"state\":").Append(states[i])
                  .Append(",\"meter\":").Append(epMeters[i] != null ? "true" : "false")
                  .Append(",\"idle\":").Append(epIdle[i].ToString("0.00000", System.Globalization.CultureInfo.InvariantCulture))
                  .Append(",\"during\":").Append(epDuring[i].ToString("0.00000", System.Globalization.CultureInfo.InvariantCulture))
                  .Append('}');
            }
            sb.Append("],\"sessionsIdle\":").Append(sessIdle);
            sb.Append(",\"sessionsDuring\":").Append(sessDuring);
            if (errDuring.Length > 0) sb.Append(",\"sessionError\":").Append(JsonStr(errDuring));
            sb.Append('}');
            return sb.ToString();
        }
        catch (Exception e)
        {
            return "{\"error\":" + JsonStr(e.Message) + "}";
        }
    }

    /// <summary>
    /// 音訊鏈自我檢查:自己播一段已知的聲音,看音量表有沒有跟著動。
    ///
    /// 為什麼需要這個:讀到「有輸出端點」不等於「遊戲的聲音會進到那個端點」。
    /// 沒有這個檢查的話,一整場 peak=0 有兩種完全不同的解釋 ——
    /// 遊戲真的沒出聲(是個發現),或者音訊鏈根本不通(我們的量測沒有意義)。
    /// 分不出來的量測不該拿去寫報告。
    ///
    /// 只在 runner 啟動時跑一次(遊戲還沒開),不然這段測試音會疊在遊戲聲音上。
    /// </summary>
    public static string AudioSelfTest()
    {
        // 量表與 wav 都要在播放之前準備好。
        //
        // 這個順序不是潔癖,是修一個實際踩到的 bug:原本是「播放 → 取得量表 → 量」,
        // 而取得量表要跑 COM 的 CoCreateInstance + Activate。本機那段很快所以量得到,
        // GameLift 主機上慢到足以吃掉整段 700ms 的測試音 —— 結果同一台機器,
        // 自我檢查回 peak=0(判定「音訊鏈不通」),而預先準備好量表的診斷在同一台機器上
        // 量到 0.36621。差別只在初始化的位置。
        string id, why;
        int state;
        var meter = DefaultMeter(out id, out state, out why);
        if (meter == null)
        {
            string bad = SampleJson(false, 0, 0, 0, "", why);
            return "{\"during\":" + bad + ",\"after\":" + bad + "}";
        }
        var meters = new IAudioMeterInformation[] { meter };
        try
        {
            // 暖機:**第一次**讀音量表會讓 Windows 把 audio engine 叫起來,在沒有實體音效卡
            // 的機器上那要幾百毫秒,而那段時間會整段吃掉測試音。
            //
            // 這是實測比對出來的,不是預防性的保險:GameLift 主機上自我檢查量到 0,
            // 而緊接著跑的診斷在**同一台機器、同一個端點**量到 0.36621。兩者剩下的唯一差別
            // 就是誰先碰音量表 —— 自我檢查是第一個,診斷是第二個(已經被暖機過)。
            // 本機踩不到,因為本機的 audio engine 一直是起來的。
            PeakBurst(meters, 600);

            // 播兩次:第一次還是量不到就再試一次。這條路已經為「第一次不準」錯過兩輪
            // (先是播放後才初始化 COM,再是 audio engine 冷啟動),不值得再錯第三次。
            float during = 0f, after = 0f;
            int tries = 0;
            while (tries < 2 && during <= 0.002f)
            {
                tries++;
                var wav = SineWav(1500, 440);
                using (var ms = new MemoryStream(wav))
                using (var player = new System.Media.SoundPlayer(ms))
                {
                    player.Load(); // 解碼也先做完,不要讓它佔掉播放時間
                    player.Play();
                    Thread.Sleep(100);
                    during = PeakBurst(meters, 500)[0];
                    player.Stop();
                }
                Thread.Sleep(250);
                after = PeakBurst(meters, 200)[0];
            }
            return "{\"during\":" + SampleJson(true, during, during, 50, id, "")
                + ",\"after\":" + SampleJson(true, after, after, 20, id, "")
                + ",\"tries\":" + tries + "}";
        }
        catch (Exception e)
        {
            return "{\"error\":" + JsonStr(e.Message) + "}";
        }
    }

    /// <summary>
    /// 取樣預設輸出端點的音量峰值。回傳 JSON 字串。
    ///
    /// peak 是「這一瞬間」的值,所以單次讀取判斷不了「有沒有聲音」—— 音效的波形會經過
    /// 零點,剛好讀在那裡就會誤判成靜音。所以在 ms 毫秒內以 10ms 間隔連續取樣,
    /// 看這段時間的最大值。
    ///
    /// ok=false 的兩種情形都要能分辨(查問題時差很多):
    ///   no-endpoint → 這台機器沒有預設輸出裝置(沒有音效卡也沒有虛擬裝置)
    ///   其他 hr     → 有裝置但 Activate/GetPeakValue 失敗
    /// </summary>
    public static string AudioSample(int ms)
    {
        try
        {
            var t = Type.GetTypeFromCLSID(CLSID_MMDeviceEnumerator);
            if (t == null) return "{\"ok\":false,\"why\":\"no-mmdeviceenumerator\"}";
            var en = (IMMDeviceEnumerator)Activator.CreateInstance(t);
            IMMDevice dev = null;
            int hr = en.GetDefaultAudioEndpoint(eRender, eConsole, out dev);
            if (hr != 0 || dev == null)
                return "{\"ok\":false,\"why\":\"no-endpoint\",\"hr\":" + hr + "}";
            string id = ""; dev.GetId(out id);
            int state = 0; dev.GetState(out state);
            var iid = typeof(IAudioMeterInformation).GUID;
            object o = null;
            hr = dev.Activate(ref iid, CLSCTX_INPROC_SERVER, IntPtr.Zero, out o);
            if (hr != 0 || o == null)
                return "{\"ok\":false,\"why\":\"activate-failed\",\"hr\":" + hr + ",\"device\":" + JsonStr(id) + "}";
            var meter = (IAudioMeterInformation)o;

            int n = Math.Max(1, Math.Min(400, ms / 10));
            float max = 0f, sum = 0f;
            int got = 0;
            for (int k = 0; k < n; k++)
            {
                float p;
                if (meter.GetPeakValue(out p) == 0)
                {
                    if (p > max) max = p;
                    sum += p;
                    got++;
                }
                if (k + 1 < n) Thread.Sleep(10);
            }
            float avg = got > 0 ? sum / got : 0f;
            return "{\"ok\":true,\"peak\":" + max.ToString("0.00000", System.Globalization.CultureInfo.InvariantCulture)
                + ",\"avg\":" + avg.ToString("0.00000", System.Globalization.CultureInfo.InvariantCulture)
                + ",\"samples\":" + got + ",\"state\":" + state + ",\"device\":" + JsonStr(id) + "}";
        }
        catch (Exception e)
        {
            return "{\"ok\":false,\"why\":" + JsonStr(e.Message) + "}";
        }
    }
}

// ── WASAPI loopback 錄音(整場錄影的聲音軌)──────────────────────────────────
//
// 為什麼自己寫:ffmpeg 在 Windows 只能經 dshow 收音,而 dshow 沒有 loopback(要錄「播放出去」
// 的聲音得裝虛擬音訊驅動,stream session 裡裝不了)。WASAPI 的共享模式本身就支援 loopback
// (AUDCLNT_STREAMFLAGS_LOOPBACK),不需要任何驅動。
//
// 輸出:16-bit PCM WAV(取樣率 / 聲道沿用系統混音格式)。系統沒有在出聲時 loopback 不會交付
// 封包,所以依「經過的牆鐘時間」補靜音 —— 不補的話 WAV 會比影片短,影音一路錯位。

[ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioClient
{
    [PreserveSig] int Initialize(int shareMode, int streamFlags, long bufferDuration, long periodicity, IntPtr format, IntPtr sessionGuid);
    [PreserveSig] int GetBufferSize(out uint frames);
    [PreserveSig] int GetStreamLatency(out long latency);
    [PreserveSig] int GetCurrentPadding(out uint padding);
    [PreserveSig] int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
    [PreserveSig] int GetMixFormat(out IntPtr format);
    [PreserveSig] int GetDevicePeriod(out long defPeriod, out long minPeriod);
    [PreserveSig] int Start();
    [PreserveSig] int Stop();
    [PreserveSig] int Reset();
    [PreserveSig] int SetEventHandle(IntPtr handle);
    [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
}

[ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioCaptureClient
{
    [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcPosition);
    [PreserveSig] int ReleaseBuffer(uint frames);
    [PreserveSig] int GetNextPacketSize(out uint frames);
}

public static class LoopbackRecorder
{
    static Thread worker;
    static volatile bool running;
    static string error = "";
    static long framesWritten, framesPadded;
    static int rate, channels;

    const int AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
    const int AUDCLNT_BUFFERFLAGS_SILENT = 0x2;

    static string Json(bool ok, string extra)
    {
        return "{\"ok\":" + (ok ? "true" : "false") + extra + "}";
    }

    /// 開始錄到 path(WAV)。已在錄就回錯誤(呼叫端要先 Stop)。
    public static string Start(string path)
    {
        if (running) return Json(false, ",\"why\":\"already-recording\"");
        error = ""; framesWritten = 0; framesPadded = 0; rate = 0; channels = 0;
        var ready = new ManualResetEvent(false);
        running = true;
        worker = new Thread(() => Run(path, ready));
        worker.IsBackground = true;
        worker.SetApartmentState(ApartmentState.MTA);
        worker.Start();
        // 等裝置初始化完成(或失敗),才回報結果。
        ready.WaitOne(5000);
        if (!running || error.Length > 0) { running = false; return Json(false, ",\"why\":" + Quote(error.Length > 0 ? error : "init-timeout")); }
        return Json(true, ",\"rate\":" + rate + ",\"channels\":" + channels);
    }

    /// 停止並把 WAV 標頭補完整。回傳實際錄到 / 補靜音的秒數。
    public static string Stop()
    {
        if (worker == null) return Json(false, ",\"why\":\"not-recording\"");
        running = false;
        worker.Join(5000);
        worker = null;
        var ci = System.Globalization.CultureInfo.InvariantCulture;
        double secs = rate > 0 ? (double)framesWritten / rate : 0;
        double pad = rate > 0 ? (double)framesPadded / rate : 0;
        return Json(error.Length == 0, ",\"seconds\":" + secs.ToString("0.000", ci) + ",\"padded\":" + pad.ToString("0.000", ci)
            + ",\"rate\":" + rate + ",\"channels\":" + channels + (error.Length > 0 ? ",\"why\":" + Quote(error) : ""));
    }

    static string Quote(string s)
    {
        return "\"" + (s ?? "").Replace("\\", "\\\\").Replace("\"", "'") + "\"";
    }

    static void Run(string path, ManualResetEvent ready)
    {
        FileStream fs = null;
        BinaryWriter w = null;
        IAudioClient client = null;
        try
        {
            var en = (IMMDeviceEnumerator)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")));
            IMMDevice dev;
            int hr = en.GetDefaultAudioEndpoint(0, 0, out dev);
            if (hr != 0 || dev == null) throw new Exception("no-endpoint(hr=" + hr + ")");
            var iid = typeof(IAudioClient).GUID;
            object o;
            hr = dev.Activate(ref iid, 1, IntPtr.Zero, out o);
            if (hr != 0 || o == null) throw new Exception("activate-failed(hr=" + hr + ")");
            client = (IAudioClient)o;
            IntPtr fmt;
            hr = client.GetMixFormat(out fmt);
            if (hr != 0) throw new Exception("mixformat-failed(hr=" + hr + ")");
            int tag = Marshal.ReadInt16(fmt, 0) & 0xFFFF;
            channels = Marshal.ReadInt16(fmt, 2);
            rate = Marshal.ReadInt32(fmt, 4);
            int block = Marshal.ReadInt16(fmt, 12);
            int bits = Marshal.ReadInt16(fmt, 14);
            bool isFloat = tag == 3 || (tag == 0xFFFE && Marshal.ReadInt32(fmt, 24) == 3);
            if (!(isFloat && bits == 32) && bits != 16) throw new Exception("unsupported-format(tag=" + tag + ",bits=" + bits + ")");
            hr = client.Initialize(0, AUDCLNT_STREAMFLAGS_LOOPBACK, 10000000, 0, fmt, IntPtr.Zero);
            if (hr != 0) throw new Exception("initialize-failed(hr=0x" + hr.ToString("X8") + ")");
            var ciid = typeof(IAudioCaptureClient).GUID;
            object co;
            hr = client.GetService(ref ciid, out co);
            if (hr != 0 || co == null) throw new Exception("capture-client-failed(hr=" + hr + ")");
            var cap = (IAudioCaptureClient)co;

            fs = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.Read);
            w = new BinaryWriter(fs);
            WriteHeader(w, rate, channels, 0);
            hr = client.Start();
            if (hr != 0) throw new Exception("start-failed(hr=" + hr + ")");
            var sw = Stopwatch.StartNew();
            ready.Set();

            var silence = new byte[channels * 2 * 480];
            while (running)
            {
                Thread.Sleep(10);
                uint packet;
                bool got = false;
                while (cap.GetNextPacketSize(out packet) == 0 && packet > 0)
                {
                    IntPtr data; uint frames, flags; ulong dp, qp;
                    if (cap.GetBuffer(out data, out frames, out flags, out dp, out qp) != 0) break;
                    got = true;
                    int n = (int)frames * channels;
                    if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || data == IntPtr.Zero)
                    {
                        WriteZeros(w, n * 2, silence);
                    }
                    else if (isFloat)
                    {
                        var f = new float[n];
                        Marshal.Copy(data, f, 0, n);
                        var b = new byte[n * 2];
                        for (int i = 0; i < n; i++)
                        {
                            float v = f[i];
                            if (v > 1f) v = 1f; else if (v < -1f) v = -1f;
                            short s = (short)(v * 32767f);
                            b[2 * i] = (byte)(s & 0xFF); b[2 * i + 1] = (byte)((s >> 8) & 0xFF);
                        }
                        w.Write(b);
                    }
                    else
                    {
                        var b = new byte[(int)frames * block];
                        Marshal.Copy(data, b, 0, b.Length);
                        w.Write(b);
                    }
                    framesWritten += frames;
                    cap.ReleaseBuffer(frames);
                }
                // 沒有封包(系統靜音):補到「牆鐘時間 - 50 ms」,留一點餘裕給還在路上的封包。
                if (!got)
                {
                    long expected = (long)((sw.Elapsed.TotalSeconds - 0.05) * rate);
                    long missing = expected - framesWritten;
                    if (missing > rate / 10)
                    {
                        WriteZeros(w, (int)missing * channels * 2, silence);
                        framesWritten += missing;
                        framesPadded += missing;
                    }
                }
            }
            client.Stop();
        }
        catch (Exception e)
        {
            error = e.Message;
            running = false;
            ready.Set();
        }
        finally
        {
            if (w != null)
            {
                try
                {
                    w.Flush();
                    long dataLen = fs.Length - 44;
                    fs.Seek(0, SeekOrigin.Begin);
                    WriteHeader(w, rate, channels, (int)Math.Min(dataLen, int.MaxValue));
                    w.Flush();
                }
                catch { }
                try { w.Close(); } catch { }
            }
        }
    }

    static void WriteZeros(BinaryWriter w, int bytes, byte[] buf)
    {
        while (bytes > 0)
        {
            int k = Math.Min(bytes, buf.Length);
            w.Write(buf, 0, k);
            bytes -= k;
        }
    }

    static void WriteHeader(BinaryWriter w, int rate, int ch, int dataLen)
    {
        w.Write(Encoding.ASCII.GetBytes("RIFF")); w.Write(36 + dataLen);
        w.Write(Encoding.ASCII.GetBytes("WAVE"));
        w.Write(Encoding.ASCII.GetBytes("fmt ")); w.Write(16);
        w.Write((short)1); w.Write((short)ch); w.Write(rate);
        w.Write(rate * ch * 2); w.Write((short)(ch * 2)); w.Write((short)16);
        w.Write(Encoding.ASCII.GetBytes("data")); w.Write(dataLen);
    }
}
