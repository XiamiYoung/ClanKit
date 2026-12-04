param([string]$Executable, [string]$Arguments, [string]$WorkingDirectory, [switch]$DedicatedCodex)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Threading;

public static class ClanKitTerminalSupervisor {
    [StructLayout(LayoutKind.Sequential)] struct StartupInfo {
        public int cb; public string reserved, desktop, title; public int x, y, xSize, ySize, xCountChars, yCountChars, fillAttribute, flags;
        public short showWindow, reserved2; public IntPtr reservedPtr, stdInput, stdOutput, stdError;
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public int processId, threadId; }
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
        public long processTime, jobTime; public uint flags; public UIntPtr minWorkingSet, maxWorkingSet;
        public uint activeProcessLimit; public UIntPtr affinity; public uint priorityClass, schedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong readOps, writeOps, otherOps, readBytes, writeBytes, otherBytes; }
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
        public BasicLimits basic; public IoCounters io; public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory;
    }
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern bool CreateProcess(string application, System.Text.StringBuilder command, IntPtr processAttrs, IntPtr threadAttrs, bool inherit, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInfo info);
    [DllImport("kernel32.dll", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint exitCode);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    static void Check(bool success) { if (!success) throw new Win32Exception(Marshal.GetLastWin32Error()); }
    public static void Run(string executable, string arguments, string cwd, bool dedicatedCodex) {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        ProcessInfo pi = new ProcessInfo();
        ProcessInfo server = new ProcessInfo();
        try {
            var limits = new ExtendedLimits(); limits.basic.flags = 0x2000;
            int size = Marshal.SizeOf(typeof(ExtendedLimits)); IntPtr buffer = Marshal.AllocHGlobal(size);
            try { Marshal.StructureToPtr(limits, buffer, false); Check(SetInformationJobObject(job, 9, buffer, (uint)size)); }
            finally { Marshal.FreeHGlobal(buffer); }
            var startup = new StartupInfo(); startup.cb = Marshal.SizeOf(typeof(StartupInfo));
            if (dedicatedCodex) {
                byte[] random = new byte[32]; using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(random);
                string token = BitConverter.ToString(random).Replace("-", "").ToLowerInvariant();
                string hash; using (var sha = SHA256.Create()) hash = BitConverter.ToString(sha.ComputeHash(System.Text.Encoding.UTF8.GetBytes(token))).Replace("-", "").ToLowerInvariant();
                Environment.SetEnvironmentVariable("CLANKIT_TERMINAL_AUTH_TOKEN", token);
                var listener = new TcpListener(IPAddress.Loopback, 0); listener.Start();
                int port = ((IPEndPoint)listener.LocalEndpoint).Port; listener.Stop();
                string address = "ws://127.0.0.1:" + port;
                var serverCommand = new System.Text.StringBuilder("\"" + executable + "\" app-server --listen " + address + " --ws-auth capability-token --ws-token-sha256 " + hash + " -c thread_unload_delay_secs=0");
                Check(CreateProcess(executable, serverCommand, IntPtr.Zero, IntPtr.Zero, false, 0x08000004, IntPtr.Zero, cwd, ref startup, out server));
                try { Check(AssignProcessToJobObject(job, server.process)); Check(ResumeThread(server.thread) != 0xffffffff); }
                catch { TerminateProcess(server.process, 1); throw; }
                bool listening = false;
                for (int attempt = 0; attempt < 200; attempt++) {
                    if (WaitForSingleObject(server.process, 0) == 0) throw new Exception("The dedicated Codex server exited before it was ready.");
                    try { using (var socket = new TcpClient()) { socket.Connect(IPAddress.Loopback, port); listening = true; break; } }
                    catch (SocketException) { Thread.Sleep(100); }
                }
                if (!listening) throw new Exception("The dedicated Codex server did not become ready.");
                arguments = "resume --remote " + address + " --remote-auth-token-env CLANKIT_TERMINAL_AUTH_TOKEN " + arguments.Substring("resume ".Length);
            }
            var command = new System.Text.StringBuilder("\"" + executable + "\" " + arguments);
            Check(CreateProcess(executable, command, IntPtr.Zero, IntPtr.Zero, false, 0x14, IntPtr.Zero, cwd, ref startup, out pi));
            try { Check(AssignProcessToJobObject(job, pi.process)); Check(ResumeThread(pi.thread) != 0xffffffff); }
            catch { TerminateProcess(pi.process, 1); throw; }
            Console.WriteLine("READY"); Console.Out.Flush();
            WaitForSingleObject(pi.process, 0xffffffff);
        } finally {
            if (pi.thread != IntPtr.Zero) CloseHandle(pi.thread);
            if (pi.process != IntPtr.Zero) CloseHandle(pi.process);
            CloseHandle(job);
            if (server.thread != IntPtr.Zero) CloseHandle(server.thread);
            if (server.process != IntPtr.Zero) CloseHandle(server.process);
        }
    }
}
'@
[ClanKitTerminalSupervisor]::Run($Executable, $Arguments, $WorkingDirectory, $DedicatedCodex.IsPresent)
