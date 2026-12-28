param($id, $file)
Add-Type -AssemblyName System.Drawing
Add-Type 'using System;using System.Runtime.InteropServices;public class S{[StructLayout(LayoutKind.Sequential)]public struct R{public int l,t,r,b;}[DllImport("user32.dll")]public static extern bool SetProcessDPIAware();[DllImport("dwmapi.dll")]public static extern int DwmGetWindowAttribute(IntPtr h,int a,out R r,int s);}'
[void][S]::SetProcessDPIAware()
$h = (Get-Process -Id $id).MainWindowHandle; $r = New-Object S+R; [void][S]::DwmGetWindowAttribute($h, 9, [ref]$r, 16)
$b = New-Object Drawing.Bitmap ($r.r - $r.l), ($r.b - $r.t); $g = [Drawing.Graphics]::FromImage($b); $g.CopyFromScreen($r.l, $r.t, 0, 0, $b.Size); $b.Save($file)
