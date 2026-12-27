# Puts the personal Monobank token into the Cloudflare Worker.
# Usage: .\setup-mono.ps1 <path to a text file with the token>
# The token is the line that is a bare token or "<label>: <token>"; nothing secret is printed.
param([Parameter(Mandatory)][string]$TokenFile, [switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$file = (Resolve-Path -LiteralPath $TokenFile).Path
$found = @(Get-Content -LiteralPath $file -Encoding UTF8 | ForEach-Object {
  if ($_ -match '^\s*(?:[^:]{1,20}:)?\s*([A-Za-z0-9_-]{40,50})\s*$') { $Matches[1] }
})
if ($found.Count -ne 1) { throw "Expected one Monobank token in the file, found $($found.Count)" }
if ($CheckOnly) { Write-Host 'One token found.'; return }
Set-Location (Split-Path $PSScriptRoot)
$found[0] | npx.cmd wrangler secret put MONO_TOKEN
if ($LASTEXITCODE -ne 0) { throw 'MONO_TOKEN was not saved' }
Write-Host 'DONE. The Monobank token is in the Worker.' -ForegroundColor Green
