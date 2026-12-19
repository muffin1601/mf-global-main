<#
.SYNOPSIS
  Backs up the TOKYO Supabase database (schema + data) for migration to Mumbai. READ-ONLY on Tokyo.

.DESCRIPTION
  Uses the official PostgreSQL tools (pg_dump / psql) against DIRECT_URL (the session-mode/direct connection;
  the transaction pooler on :6543 does not work for pg_dump). Produces, in <OutDir>:
    00-extensions.sql   CREATE EXTENSION statements (generated from pg_extension)
    01-schema.sql       tables, keys, indexes, constraints, enums, functions, triggers, views, RLS, policies, grants,
                        sequences, custom schemas (application schemas only)
    02-data.sql         all rows (COPY) + sequence values, application schemas only
    03-auth-data.sql    OPT-IN (-IncludeAuth): auth.users + auth.identities rows incl. password hashes
    manifest.json       tool versions, schema list, file SHA-256 hashes, warnings (no credentials)
  NOT included, by design (see MIGRATION_GUIDE.md): Storage FILES (storage-migration.mjs), Edge Functions, Auth/provider/SMTP
  settings, JWT secret, project settings, Realtime config, secrets.

  The output contains personal data (and, with -IncludeAuth, password hashes). It is git-ignored; store it like a secret.

.PARAMETER OutDir      Default: scripts/supabase-migration/backups/<timestamp>
.PARAMETER IncludeAuth Also dump auth.users and auth.identities.
.PARAMETER Plan        Show what would happen; run no dump.
.PARAMETER EnvFile     Default: ../../.env (values already set in the shell win)

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts/supabase-migration/backup.ps1 -IncludeAuth
#>
[CmdletBinding()]
param(
  [string]$OutDir,
  [switch]$IncludeAuth,
  [switch]$Plan,
  [string]$EnvFile
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $EnvFile) { $EnvFile = Join-Path $here '..\..\.env' }
. (Join-Path $here 'common.ps1')
Import-DotEnv $EnvFile

try {
  $sourceUrl = Get-EnvOrThrow 'DIRECT_URL'
  $src = Get-DbUrlParts $sourceUrl
  if ($src.Port -eq 6543) { throw 'DIRECT_URL points at port 6543 (transaction pooler). pg_dump needs the session pooler (:5432) or the direct connection.' }
  $pgDump = Find-PgTool 'pg_dump'; $psql = Find-PgTool 'psql'
  if (-not $pgDump -or -not $psql) { throw 'pg_dump/psql not found. Install the PostgreSQL client tools (same or newer major version than Tokyo) and put their bin folder on PATH.' }

  if (-not $OutDir) { $OutDir = Join-Path $here ("backups\" + (Get-Date -Format 'yyyyMMdd-HHmmss')) }
  Write-Host "Source (Tokyo) host: $($src.Host):$($src.Port)  database: $($src.Database)"
  Write-Host "Output directory:    $OutDir"
  Write-Host "Auth users included: $([bool]$IncludeAuth)"

  Set-PgEnv $src
  # Everything below is read-only on the source.
  $env:PGOPTIONS = '-c default_transaction_read_only=on -c statement_timeout=0'
  $serverNum = [int]((Invoke-PsqlQuery $psql 'show server_version_num')[0])
  $serverMajor = [math]::Floor($serverNum / 10000)
  $dumpMajor = Get-ToolMajor $pgDump
  Write-Host "Server major version: $serverMajor; pg_dump major version: $dumpMajor"
  if ($dumpMajor -lt $serverMajor) { throw "pg_dump $dumpMajor is older than the server ($serverMajor). Install a newer PostgreSQL client." }

  $excluded = Get-AppSchemaSqlList
  $schemas = Invoke-PsqlQuery $psql "select nspname from pg_namespace where nspname !~ '^pg_' and nspname not in ($excluded) order by 1"
  Write-Host "Application schemas: $($schemas -join ', ')"
  $customRoles = Invoke-PsqlQuery $psql "select rolname from pg_roles where rolname !~ '^(pg_|supabase_|pgbouncer|authenticator|anon$|authenticated$|service_role$|postgres$|dashboard_user|cli_login_)' order by 1"
  $warnings = @()
  if ($customRoles.Count) { $warnings += "Custom database roles exist and are NOT migrated by this tool: $($customRoles -join ', '). Recreate them in Mumbai manually (CREATE ROLE ...; passwords cannot be exported)." ; Write-Warning $warnings[-1] }

  if ($Plan) { Write-Host "`n-Plan: would write 00-extensions.sql, 01-schema.sql, 02-data.sql$(if ($IncludeAuth) { ', 03-auth-data.sql' }) and manifest.json. Nothing was dumped."; return }

  New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
  if (Get-ChildItem -LiteralPath $OutDir -File -ErrorAction SilentlyContinue) { throw "OutDir is not empty: $OutDir (a backup is never overwritten)." }

  # 00 extensions (pg_dump -n does not emit CREATE EXTENSION)
  $ext = Invoke-PsqlQuery $psql "select format('create extension if not exists %I with schema %I;', e.extname, n.nspname) from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname <> 'plpgsql' order by e.extname"
  Write-Utf8NoBom (Join-Path $OutDir '00-extensions.sql') ("-- Extensions installed in Tokyo. Mumbai may already have some; IF NOT EXISTS makes this safe.`n" + ($ext -join "`n") + "`n")

  $schemaArgs = $schemas | ForEach-Object { "--schema=$_" }
  $common = @('--no-owner', '--no-subscriptions', '--no-publications') + $schemaArgs

  Write-Host 'Dumping schema...'
  & $pgDump @common --schema-only --file (Join-Path $OutDir '01-schema.sql')
  if ($LASTEXITCODE -ne 0) { throw 'pg_dump (schema) failed.' }
  Write-Host 'Dumping data...'
  & $pgDump @common --data-only --file (Join-Path $OutDir '02-data.sql')
  if ($LASTEXITCODE -ne 0) { throw 'pg_dump (data) failed.' }
  if ($IncludeAuth) {
    Write-Host 'Dumping auth.users and auth.identities (contains password hashes)...'
    & $pgDump --no-owner --data-only --table=auth.users --table=auth.identities --file (Join-Path $OutDir '03-auth-data.sql')
    if ($LASTEXITCODE -ne 0) { throw 'pg_dump (auth) failed.' }
  }

  $files = Get-ChildItem -LiteralPath $OutDir -File | Where-Object { $_.Name -ne 'manifest.json' } | Sort-Object Name
  $manifest = [ordered]@{
    createdUtc = (Get-Date).ToUniversalTime().ToString('o'); sourceHost = $src.Host; sourceDatabase = $src.Database
    serverMajor = $serverMajor; pgDumpMajor = $dumpMajor; schemas = $schemas; includesAuth = [bool]$IncludeAuth; warnings = $warnings
    files = @($files | ForEach-Object { [ordered]@{ name = $_.Name; bytes = $_.Length; sha256 = (Get-FileSha256 $_.FullName) } })
  }
  Write-Utf8NoBom (Join-Path $OutDir 'manifest.json') ($manifest | ConvertTo-Json -Depth 5)
  Write-Host "`nBackup complete: $OutDir"
  $files | ForEach-Object { Write-Host ("  {0,-20} {1,12:N0} bytes" -f $_.Name, $_.Length) }
  Write-Host 'Treat this folder as a secret (personal data, and password hashes if -IncludeAuth). It is git-ignored.'
  Write-Host 'Next: restore.ps1 -BackupDir <that folder>   (plan first, then -Apply), then storage-migration.mjs and verify.mjs.'
}
finally { Clear-PgEnv; Remove-Item Env:PGOPTIONS -ErrorAction SilentlyContinue }
