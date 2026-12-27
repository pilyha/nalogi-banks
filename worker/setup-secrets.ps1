# Puts the three secrets into the Cloudflare Worker.
# Usage: .\setup-secrets.ps1 <path to the Enable Banking key .pem>
# The app secret is left in the clipboard, nothing secret is printed.
param([Parameter(Mandatory)][string]$KeyPath)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)
$key = Get-Item $KeyPath
$appSecret = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')

function Set-WorkerSecret($name, $value) {
  $value | npx.cmd wrangler secret put $name
  if ($LASTEXITCODE -ne 0) { throw "$name was not saved" }
}

Set-WorkerSecret 'EB_APP_ID' $key.BaseName
Set-WorkerSecret 'EB_PRIVATE_KEY' (Get-Content $key.FullName -Raw)
Set-WorkerSecret 'APP_SECRET' $appSecret
Set-Clipboard $appSecret
Write-Host 'DONE. The app secret is in the clipboard: save it in your password manager.' -ForegroundColor Green
