# Shows or clears one of llacer's Windows toasts (src/server/nudges.ts). A toast's Tag is its
# nudge kind: showing one replaces the last toast with that tag, so they never stack.
# Needs Windows PowerShell 5.1 (powershell.exe), which can load WinRT types.
param(
  [Parameter(Mandatory)][ValidateSet('show', 'clear')][string]$Action,
  [Parameter(Mandatory)][string]$Tag,
  [string]$Title = '',
  [string]$Body = '',
  [string]$Url = '',
  [string]$Icon = ''
)
$ErrorActionPreference = 'Stop'
$AppId = 'llacer'
$Group = 'llacer'

# An unpackaged app's toasts need its app ID registered for this user (the name and icon on the toast).
$key = "HKCU:\Software\Classes\AppUserModelId\$AppId"
if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
Set-ItemProperty -Path $key -Name DisplayName -Value 'llacer'
if ($Icon -and (Test-Path $Icon)) { Set-ItemProperty -Path $key -Name IconUri -Value $Icon }

[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null

if ($Action -eq 'clear') {
  [Windows.UI.Notifications.ToastNotificationManager]::History.Remove($Tag, $Group, $AppId)
  exit 0
}

$e = { param($s) [Security.SecurityElement]::Escape($s) }
$launch = if ($Url) { " activationType=`"protocol`" launch=`"$(& $e $Url)`"" } else { '' }
$xml = @"
<toast$launch scenario="reminder">
  <visual><binding template="ToastGeneric">
    <text>$(& $e $Title)</text>
    <text>$(& $e $Body)</text>
  </binding></visual>
  <actions>
    $(if ($Url) { "<action content=`"Journal now`" activationType=`"protocol`" arguments=`"$(& $e $Url)`"/>" })
    <action content="Later" activationType="system" arguments="dismiss"/>
  </actions>
</toast>
"@
$doc = New-Object Windows.Data.Xml.Dom.XmlDocument
$doc.LoadXml($xml)
$toast = [Windows.UI.Notifications.ToastNotification]::new($doc)
$toast.Tag = $Tag
$toast.Group = $Group
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($AppId).Show($toast)
