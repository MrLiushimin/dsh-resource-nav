param(
  [switch]$All
)
# Enumerate EVERY visible top-level window: hwnd|pid|processname|title
#
# Used by scripts/smoke-window.mjs as a *snapshot diff*: list hwnds before a click,
# list them again afterwards, and the difference is exactly "the windows this click
# opened". That sidesteps three traps this check already hit (each one produced a
# wrong verdict before it was found):
#
#   1 A console window belongs to conhost.exe / WindowsTerminal.exe, NOT to the
#     cmd.exe / bash.exe we spawned. Asking our own pid for a window always answers
#     0, which reads as "no window" - a false FAIL.
#   2 `start ""` deliberately passes an EMPTY window title, so filtering on
#     "title is non-empty" silently drops exactly the windows we are looking for.
#   3 Matching processes by command line hits the script that carries the needle as
#     an argument, and its ancestor chain walks up to the DSH host - whose main
#     window then gets reported as "opened by this click" - a false PASS.
#
# Visibility is still IsWindowVisible: that is Windows' own answer, and the whole
# point is to tell "opened" from "opened but hidden behind DETACHED_PROCESS".
#
# ASCII only on purpose: Windows PowerShell 5.1 decodes a BOM-less file as ANSI, and
# one non-ASCII byte in a comment can swallow the following newline (a GBK trail byte
# eats 0x0A), merging the next line into the comment and producing bogus parse errors.
$ErrorActionPreference = 'SilentlyContinue'

Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class RnvWinList {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowTextLengthW(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static List<string> Visible() {
    var outp = new List<string>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid == 0) return true;
      int n = GetWindowTextLengthW(h);
      var sb = new StringBuilder(n + 2);
      if (n > 0) GetWindowTextW(h, sb, sb.Capacity);
      outp.Add(((long)h).ToString() + "|" + pid.ToString() + "|" + sb.ToString().Replace('|', '/'));
      return true;
    }, IntPtr.Zero);
    return outp;
  }
}
"@

$procs = @{}
foreach ($p in Get-CimInstance Win32_Process) { $procs[[int]$p.ProcessId] = $p }

foreach ($w in [RnvWinList]::Visible()) {
  $parts = $w.Split('|')
  $hwnd = $parts[0]
  $wpid = [int]$parts[1]
  $title = ''
  if ($parts.Length -gt 2) { $title = ($parts[2..($parts.Length - 1)] -join '|') }
  $name = '?'
  if ($procs[$wpid]) { $name = $procs[$wpid].Name }
  if (-not $All -and $title -eq '' -and $name -eq '?') { continue }
  '{0}|{1}|{2}|{3}' -f $hwnd, $wpid, $name, $title
}
