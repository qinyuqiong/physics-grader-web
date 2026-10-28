' launcher/launch.vbs — Windows 无黑窗入口（双击这个文件即可启动）
' 优先使用便携包自带运行时 runtime\pythonw.exe；没有则退回系统 pythonw.exe
Option Explicit
Dim fso, sh, base, py, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
base = fso.GetParentFolderName(WScript.ScriptFullName)
py = base & "\..\runtime\pythonw.exe"
If Not fso.FileExists(py) Then py = "pythonw.exe"
cmd = """" & py & """ """ & base & "\launch.py"""
sh.CurrentDirectory = base
sh.Run cmd, 0, False
