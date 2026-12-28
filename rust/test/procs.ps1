param($name, $parent = 0)
# Lists each process with its Windows integrity level and whether its token is restricted.
Add-Type @'
using System;using System.Runtime.InteropServices;
public class T{
[DllImport("kernel32.dll")]public static extern IntPtr OpenProcess(uint a,bool b,uint c);
[DllImport("advapi32.dll")]public static extern bool OpenProcessToken(IntPtr p,uint a,out IntPtr t);
[DllImport("advapi32.dll")]public static extern bool GetTokenInformation(IntPtr t,int c,IntPtr b,int l,out int r);
[DllImport("advapi32.dll")]public static extern IntPtr GetSidSubAuthority(IntPtr s,uint n);
[DllImport("advapi32.dll")]public static extern IntPtr GetSidSubAuthorityCount(IntPtr s);
[DllImport("advapi32.dll")]public static extern bool IsTokenRestricted(IntPtr t);
public static string Info(uint pid){IntPtr p=OpenProcess(0x1000,false,pid),t;if(p==IntPtr.Zero)return "no access";if(!OpenProcessToken(p,8,out t))return "token closed to us";
IntPtr b=Marshal.AllocHGlobal(256);int r;if(!GetTokenInformation(t,25,b,256,out r))return "?";IntPtr s=Marshal.ReadIntPtr(b);int n=Marshal.ReadByte(GetSidSubAuthorityCount(s));int l=Marshal.ReadInt32(GetSidSubAuthority(s,(uint)(n-1)));
string x="";if(GetTokenInformation(t,29,b,256,out r)&&Marshal.ReadInt32(b)!=0)x=" appcontainer";
return "integrity 0x"+l.ToString("x")+(IsTokenRestricted(t)?" restricted":"")+x;}}
'@
Get-CimInstance Win32_Process -Filter "Name='$name'" | Where-Object { -not $parent -or $_.ProcessId -eq $parent -or $_.ParentProcessId -eq $parent } | ForEach-Object { $t = if ($_.CommandLine -match '--type=([\w-]+)') { $Matches[1] } else { 'main' }; if ($_.CommandLine -match 'utility-sub-type=([\w.]+)') { $t += ' ' + $Matches[1] }; "$($_.ProcessId) $t : $([T]::Info($_.ProcessId))$(if ($_.CommandLine -match 'no-sandbox') { ' NO-SANDBOX' })" }
