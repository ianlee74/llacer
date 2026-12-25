param([ValidateSet('seal', 'open')][string]$Mode)
# Encrypts or decrypts a secret for the signed-in Windows user (DPAPI, CurrentUser).
# Base64 comes in over stdin and goes out over stdout: a secret on the command line could be read by
# other processes. An error says only its type, never what it was about.
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Security
  $data = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
  $entropy = [Text.Encoding]::UTF8.GetBytes('llacer accounts')
  $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
  $out = if ($Mode -eq 'seal') { [Security.Cryptography.ProtectedData]::Protect($data, $entropy, $scope) }
         else { [Security.Cryptography.ProtectedData]::Unprotect($data, $entropy, $scope) }
  [Console]::Out.Write([Convert]::ToBase64String($out))
} catch {
  [Console]::Error.Write($_.Exception.GetType().Name)
  exit 1
}
