$ErrorActionPreference = 'Stop'
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class Idle {
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
  public static uint Seconds() { var i = new LASTINPUTINFO(); i.cbSize = (uint)Marshal.SizeOf(i); GetLastInputInfo(ref i); return ((uint)Environment.TickCount - i.dwTime) / 1000; }
}
"@
$idle = [Idle]::Seconds()
$out = @{ idle_seconds = $idle }
try {
  Add-Type -AssemblyName System.Device
  $w = New-Object System.Device.Location.GeoCoordinateWatcher([System.Device.Location.GeoPositionAccuracy]::High)
  $w.Start()
  $deadline = (Get-Date).AddSeconds(8)
  while (($w.Status -ne 'Ready') -and ($w.Permission -ne 'Denied') -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 200 }
  $out.permission = "$($w.Permission)"; $out.status = "$($w.Status)"
  $c = $w.Position.Location
  if (-not $c.IsUnknown) { $out.lat = $c.Latitude; $out.lon = $c.Longitude; $out.accuracy_m = $c.HorizontalAccuracy }
  $w.Stop()
} catch { $out.error = $_.Exception.Message }
$out | ConvertTo-Json -Compress
