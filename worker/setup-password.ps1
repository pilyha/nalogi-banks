# Sets the password for signing in to the app at the Worker's address.
# Usage: .\setup-password.ps1   (asks for the password twice, nothing is printed)
# Running it again changes the password and signs every device out.
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)
function Read-Password($prompt) {
  $secure = Read-Host $prompt -AsSecureString
  [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
}
$first = Read-Password 'New password (12+ characters, Latin letters, digits, signs)'
if ($first -cnotmatch '^[\x21-\x7E]{12,100}$') { throw 'It needs at least 12 characters: Latin letters, digits and signs, no spaces' }
if (($first.ToCharArray() | Select-Object -Unique).Count -lt 6) { throw 'Too simple: use at least 6 different characters' }
if ($first -cne (Read-Password 'Once more')) { throw 'The two passwords differ' }
$first | npx.cmd wrangler secret put APP_PASSWORD
if ($LASTEXITCODE -ne 0) { throw 'APP_PASSWORD was not saved' }
Write-Host 'DONE. The password is set.' -ForegroundColor Green
