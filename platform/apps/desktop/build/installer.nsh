; Kimi Work 法律版安装脚本补充（electron-builder nsis.include；v9.2 §3.7、调研 Y5 P1-5 / F4 / W8）
; 随包 Node 以独立文件名运行闸门（kwl-egress.exe）、Agent 宿主（kwl-host.exe）与解析进程（kwl-parse.exe）。
; 这些进程不在 Electron Crashpad 覆盖内，原生崩溃由 Windows 错误报告（WER）处理——其内存是令牌化后的案件文字与密钥材料，
; 把三个文件名登记为 WER 排除项（不生成报告、不上传）；卸载时移除。按用户安装写当前用户的注册表，不需要管理员权限；
; 为所有用户安装（IT 用分发工具以系统账户静默装）写全机的——SHCTX 随安装方式走，写死 HKCU 会登记到系统账户名下、对律师不起作用。
; 律所 IT 若配置了全机 LocalDumps，须另行排除（设备页环境自检会提示）。

!macro customInstall
  WriteRegDWORD SHCTX "Software\Microsoft\Windows\Windows Error Reporting\ExcludedApplications" "kwl-egress.exe" 1
  WriteRegDWORD SHCTX "Software\Microsoft\Windows\Windows Error Reporting\ExcludedApplications" "kwl-host.exe" 1
  WriteRegDWORD SHCTX "Software\Microsoft\Windows\Windows Error Reporting\ExcludedApplications" "kwl-parse.exe" 1
!macroend

!macro customUnInstall
  DeleteRegValue SHCTX "Software\Microsoft\Windows\Windows Error Reporting\ExcludedApplications" "kwl-egress.exe"
  DeleteRegValue SHCTX "Software\Microsoft\Windows\Windows Error Reporting\ExcludedApplications" "kwl-host.exe"
  DeleteRegValue SHCTX "Software\Microsoft\Windows\Windows Error Reporting\ExcludedApplications" "kwl-parse.exe"
!macroend
