# Runs a program in a pseudo console of Windows (ConPTY), as Windows Terminal does.
#
# Reads lines on its input: `w <base64>` types bytes, `r <columns> <rows>` changes the size.
# Writes lines on its output: `o <base64>` is what the console draws, then `x <exit code>`.
# The program is in PSEUDO_CONSOLE_COMMAND, and its size in PSEUDO_CONSOLE_COLUMNS and _ROWS.
#
# C# 5 only: it is the version that Windows PowerShell compiles.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public static class PseudoConsole {
  [StructLayout(LayoutKind.Sequential)]
  struct Size { public short X; public short Y; }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfo {
    public int cb;
    public IntPtr reserved, desktop, title;
    public int x, y, xSize, ySize, xCount, yCount, fill, flags;
    public short show, reserved2Size;
    public IntPtr reserved2, input, output, error;
    public IntPtr attributes;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInfo { public IntPtr process, thread; public int processId, threadId; }

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CreatePipe(out SafeFileHandle read, out SafeFileHandle write, IntPtr attributes, int size);
  [DllImport("kernel32.dll")]
  static extern int CreatePseudoConsole(Size size, SafeFileHandle input, SafeFileHandle output, uint flags, out IntPtr console);
  [DllImport("kernel32.dll")]
  static extern int ResizePseudoConsole(IntPtr console, Size size);
  [DllImport("kernel32.dll")]
  static extern void ClosePseudoConsole(IntPtr console);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessW(string application, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, bool inherit, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInfo info);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetExitCodeProcess(IntPtr process, out uint code);

  static void Check(bool worked, string what) {
    if (!worked) throw new Win32Exception(Marshal.GetLastWin32Error(), what);
  }

  static Size SizeOf(string columns, string rows) {
    Size size = new Size();
    size.X = short.Parse(columns);
    size.Y = short.Parse(rows);
    return size;
  }

  public static void Run(string command, string columns, string rows) {
    SafeFileHandle inputRead, inputWrite, outputRead, outputWrite;
    Check(CreatePipe(out inputRead, out inputWrite, IntPtr.Zero, 0), "CreatePipe");
    Check(CreatePipe(out outputRead, out outputWrite, IntPtr.Zero, 0), "CreatePipe");
    IntPtr console;
    int result = CreatePseudoConsole(SizeOf(columns, rows), inputRead, outputWrite, 0, out console);
    if (result != 0) Marshal.ThrowExceptionForHR(result);

    IntPtr length = IntPtr.Zero;
    InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref length);
    StartupInfo startup = new StartupInfo();
    startup.cb = Marshal.SizeOf(typeof(StartupInfo));
    // Without this flag, the program would get the redirected streams of this script.
    startup.flags = 0x100;
    startup.attributes = Marshal.AllocHGlobal(length);
    Check(InitializeProcThreadAttributeList(startup.attributes, 1, 0, ref length), "InitializeProcThreadAttributeList");
    Check(UpdateProcThreadAttribute(startup.attributes, 0, (IntPtr)0x20016, console, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero), "UpdateProcThreadAttribute");
    ProcessInfo info;
    Check(CreateProcessW(null, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, false, 0x80000, IntPtr.Zero, null, ref startup, out info), "CreateProcess");
    inputRead.Dispose();
    outputWrite.Dispose();

    StreamWriter lines = new StreamWriter(Console.OpenStandardOutput(), new ASCIIEncoding());
    lines.AutoFlush = true;
    Thread drawing = new Thread(delegate() {
      FileStream drawn = new FileStream(outputRead, FileAccess.Read);
      byte[] buffer = new byte[65536];
      try {
        int count;
        while ((count = drawn.Read(buffer, 0, buffer.Length)) > 0) {
          lines.WriteLine("o " + Convert.ToBase64String(buffer, 0, count));
        }
      } catch (IOException) {
        // The console is closed.
      }
    });
    drawing.Start();

    Thread typing = new Thread(delegate() {
      FileStream typed = new FileStream(inputWrite, FileAccess.Write);
      StreamReader orders = new StreamReader(Console.OpenStandardInput(), new ASCIIEncoding());
      try {
        string line;
        while ((line = orders.ReadLine()) != null) {
          string[] words = line.Split(' ');
          if (words[0] == "w") {
            byte[] bytes = Convert.FromBase64String(words[1]);
            typed.Write(bytes, 0, bytes.Length);
            typed.Flush();
          } else if (words[0] == "r") {
            ResizePseudoConsole(console, SizeOf(words[1], words[2]));
          }
        }
      } catch (IOException) {
        // The program has ended.
      }
    });
    typing.IsBackground = true;
    typing.Start();

    WaitForSingleObject(info.process, 0xffffffff);
    uint code;
    Check(GetExitCodeProcess(info.process, out code), "GetExitCodeProcess");
    // The console gives the end of what it draws, then closes the pipe that the thread reads.
    ClosePseudoConsole(console);
    drawing.Join(10000);
    lines.WriteLine("x " + code);
    Environment.Exit(0);
  }
}
'@
[PseudoConsole]::Run($env:PSEUDO_CONSOLE_COMMAND, $env:PSEUDO_CONSOLE_COLUMNS, $env:PSEUDO_CONSOLE_ROWS)
