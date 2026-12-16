# Real-window helper for the live layout harness. Touches only windows of the given process id.
# list | resize <w> <h> [x y] | shot <file> [titleFilter] | max | restore
param([int]$ProcessId,[string]$Action,[string]$A1,[string]$A2,[string]$A3,[string]$A4)
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;using System.Text;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Drawing;
public static class LiveWin{
 public delegate bool EnumProc(IntPtr h,IntPtr l);
 [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p,IntPtr l);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out RECT r);
 [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h,out RECT r);
 [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr a,int x,int y,int w,int c,uint f);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int c);
 [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr c);
 [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h,IntPtr dc,uint f);
 [StructLayout(LayoutKind.Sequential)] public struct RECT{public int L,T,R,B;}
 public static List<IntPtr> Of(uint pid){var l=new List<IntPtr>();EnumWindows((h,x)=>{uint p;GetWindowThreadProcessId(h,out p);if(p==pid&&IsWindowVisible(h))l.Add(h);return true;},IntPtr.Zero);return l;}
 public static string Title(IntPtr h){var s=new StringBuilder(512);GetWindowText(h,s,512);return s.ToString();}
 public static void Shot(IntPtr h,string file){RECT r;GetWindowRect(h,out r);var b=new Bitmap(r.R-r.L,r.B-r.T);using(var g=Graphics.FromImage(b)){var dc=g.GetHdc();PrintWindow(h,dc,2);g.ReleaseHdc(dc);}b.Save(file);}
}
'@
[void][LiveWin]::SetProcessDpiAwarenessContext([IntPtr]-4)
$wins=[LiveWin]::Of([uint32]$ProcessId) | Where-Object { [LiveWin]::Title($_) -ne '' }
function Pick($filter){ if($filter){ $wins | Where-Object { [LiveWin]::Title($_) -like "*$filter*" } | Select-Object -First 1 } else { $wins | Select-Object -First 1 } }
switch($Action){
 'list' { foreach($h in $wins){ $r=New-Object LiveWin+RECT; $c=New-Object LiveWin+RECT; [void][LiveWin]::GetWindowRect($h,[ref]$r); [void][LiveWin]::GetClientRect($h,[ref]$c); "{0}`t{1}`touter={2}x{3}@{4},{5}`tclient={6}x{7}`tdpi={8}" -f $h,[LiveWin]::Title($h),($r.R-$r.L),($r.B-$r.T),$r.L,$r.T,$c.R,$c.B,[LiveWin]::GetDpiForWindow($h) } }
 'resize' { $h=Pick $A4; [void][LiveWin]::ShowWindow($h,9); $x=40; $y=40; if($A3){$x,$y=$A3.Split(',')}; [void][LiveWin]::SetWindowPos($h,[IntPtr]::Zero,[int]$x,[int]$y,[int]$A1,[int]$A2,0x14); Start-Sleep -Milliseconds 600; $r=New-Object LiveWin+RECT; $c=New-Object LiveWin+RECT; [void][LiveWin]::GetWindowRect($h,[ref]$r);[void][LiveWin]::GetClientRect($h,[ref]$c); "outer={0}x{1} client={2}x{3} dpi={4}" -f ($r.R-$r.L),($r.B-$r.T),$c.R,$c.B,[LiveWin]::GetDpiForWindow($h) }
 'shot' { $h=Pick $A2; [LiveWin]::Shot($h,$A1); "saved $A1" }
 'max' { $h=Pick $A1; [void][LiveWin]::ShowWindow($h,3); 'maximized' }
 'restore' { $h=Pick $A1; [void][LiveWin]::ShowWindow($h,9); 'restored' }
}
