param([string]$RootsJoined, [string]$ExtensionsJoined)
# Lists files with size, times and whether OneDrive keeps them cloud-only
# (reading those would trigger a download).
# Output: one tab-separated line per file: path, size, mtime, ctime, cloud(0/1)
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$exts = @{}
foreach ($e in ($ExtensionsJoined -split '\|')) { if ($e) { $exts[$e.ToLower()] = $true } }
foreach ($root in ($RootsJoined -split '\|')) {
  if (-not $root) { continue }
  Get-ChildItem -LiteralPath $root -Recurse -File -Force | ForEach-Object {
    if ($exts.Count -eq 0 -or $exts.ContainsKey($_.Extension.ToLower())) {
      $cloud = if (($_.Attributes -band 0x400000) -or ($_.Attributes -band 0x1000)) { 1 } else { 0 }
      "{0}`t{1}`t{2}`t{3}`t{4}" -f $_.FullName, $_.Length, $_.LastWriteTime.ToString('s'), $_.CreationTime.ToString('s'), $cloud
    }
  }
}
