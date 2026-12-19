<#
.SYNOPSIS
  Restores a backup made by backup.ps1 into the NEW MUMBAI project. Never touches Tokyo.

.DESCRIPTION
  Destination: SUPABASE_DB_URL_MUMBAI (use the DIRECT connection or session pooler :5432, never the :6543 pooler).
  Safe by construction:
    * Default is a PLAN (preflight checks only). Writing requires -Apply.
    * Refuses if the destination is, or looks like, the Tokyo database.
    * Refuses to restore into tables that already contain rows, or into a public schema that already has tables from
      anything other than a recorded, completed schema stage. It never drops, truncates or deletes anything.
      If a previous attempt left Mumbai in a state it cannot reason about, it stops and tells you; resetting a
      brand-new, empty Mumbai project is a decision for you to make in the dashboard.
    * Each stage runs in ONE transaction (psql --single-transaction, ON_ERROR_STOP): a failure rolls that stage back.
    * Re-runnable: completed stages are recorded in restore-state.json (inside the backup folder) and skipped.
    * RLS is never disabled. Rows are loaded with session_replication_role=replica (skips FK ordering and triggers
      for the load only; the setting ends with the transaction). Integrity is proven afterwards by verify.mjs.
    * IMPORTANT: do NOT run `prisma migrate deploy` on Mumbai first. The dump already contains _prisma_migrations.

.PARAMETER BackupDir   Folder created by backup.ps1 (required)
.PARAMETER Apply       Actually write to Mumbai
.PARAMETER IncludeAuth Also restore auth.users / auth.identities (only when the backup has them, and only into an EMPTY auth.users)
.PARAMETER EnvFile     Default: ../../.env

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts/supabase-migration/restore.ps1 -BackupDir scripts\supabase-migration\backups\20261220-101500 -IncludeAuth          # plan
  powershell -ExecutionPolicy Bypass -File scripts/supabase-migration/restore.ps1 -BackupDir scripts\supabase-migration\backups\20261220-101500 -IncludeAuth -Apply   # write
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$BackupDir,
  [switch]$Apply,
  [switch]$IncludeAuth,
  [string]$EnvFile
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $EnvFile) { $EnvFile = Join-Path $here '..\..\.env' }
. (Join-Path $here 'common.ps1')
Import-DotEnv $EnvFile

function Invoke-Stage([string]$Name, [string[]]$PsqlArgs) {
  Write-Host "  running stage '$Name' in a single transaction..."
  $ErrorActionPreference = 'Continue'   # Windows PowerShell 5.1 turns native stderr (psql NOTICEs) into errors otherwise
  $out = & $script:psql -X -v ON_ERROR_STOP=1 --single-transaction @PsqlArgs 2>&1
  if ($LASTEXITCODE -ne 0) {
    $tail = ($out | Select-Object -Last 15 | Out-String).Trim()
    throw "Stage '$Name' FAILED and was rolled back (nothing from this stage was applied). Last output:`n$tail"
  }
}
function Save-State { Write-Utf8NoBom $script:statePath ($script:state | ConvertTo-Json -Depth 5) }

try {
  $BackupDir = (Resolve-Path -LiteralPath $BackupDir).Path
  $manifestPath = Join-Path $BackupDir 'manifest.json'
  if (-not (Test-Path $manifestPath)) { throw "No manifest.json in $BackupDir" }
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json

  # --- integrity of the backup itself
  foreach ($f in $manifest.files) {
    $p = Join-Path $BackupDir $f.name
    if (-not (Test-Path $p)) { throw "Backup file missing: $($f.name)" }
    if ((Get-FileSha256 $p) -ne $f.sha256) { throw "Backup file changed since it was created (hash mismatch): $($f.name)" }
  }
  Write-Host "Backup integrity OK ($($manifest.files.Count) files, hashes match manifest)."
  if ($IncludeAuth -and -not $manifest.includesAuth) { throw 'Backup has no auth data (it was made without -IncludeAuth).' }

  # --- destination and safety
  $dstUrl = Get-EnvOrThrow 'SUPABASE_DB_URL_MUMBAI'
  $dst = Get-DbUrlParts $dstUrl
  if ($dst.Port -eq 6543) { throw 'SUPABASE_DB_URL_MUMBAI points at port 6543 (transaction pooler). Use the direct connection or session pooler (:5432).' }
  foreach ($name in 'DIRECT_URL','DATABASE_URL') {
    $v = [Environment]::GetEnvironmentVariable($name, 'Process')
    if ($v -and (Test-SameDatabase (Get-DbUrlParts $v) $dst)) { throw "SUPABASE_DB_URL_MUMBAI is the same database as $name (Tokyo). Refusing." }
  }
  if ($dst.Host -eq $manifest.sourceHost -and $dst.ProjectRef -eq '') { throw 'Destination host equals the backup source host. Refusing.' }
  $script:psql = Find-PgTool 'psql'
  if (-not $script:psql) { throw 'psql not found. Install the PostgreSQL client tools and put them on PATH.' }
  Write-Host "Destination (Mumbai) host: $($dst.Host):$($dst.Port)  database: $($dst.Database)"
  Write-Host "Mode: $(if ($Apply) { 'APPLY (writes to Mumbai)' } else { 'PLAN (no writes)' })"

  Set-PgEnv $dst
  $destNum = [int]((Invoke-PsqlQuery $script:psql 'show server_version_num')[0])
  $destMajor = [math]::Floor($destNum / 10000)
  if ($destMajor -lt [int]$manifest.serverMajor) { throw "Mumbai is PostgreSQL $destMajor but the backup comes from $($manifest.serverMajor). Create the Mumbai project on the same or a newer major version." }
  Write-Host "PostgreSQL: Tokyo $($manifest.serverMajor) -> Mumbai $destMajor"

  $script:statePath = Join-Path $BackupDir 'restore-state.json'
  $script:state = if (Test-Path $script:statePath) { Get-Content -LiteralPath $script:statePath -Raw | ConvertFrom-Json } else { [pscustomobject]@{ destinationHost = $dst.Host; completed = @() } }
  if ($script:state.destinationHost -ne $dst.Host) { throw 'restore-state.json belongs to a different destination host. Use a fresh copy of the backup folder for a different destination.' }
  $script:state.completed = @($script:state.completed)
  $done = { param($n) $script:state.completed -contains $n }

  $schemaList = ($manifest.schemas | ForEach-Object { "'$_'" }) -join ','
  $tables = Invoke-PsqlQuery $script:psql "select format('%I.%I', table_schema, table_name) from information_schema.tables where table_type='BASE TABLE' and table_schema in ($schemaList) order by 1"
  $anyRows = $false
  if ($tables.Count) {
    $probe = ($tables | ForEach-Object { "select exists(select 1 from $_)" }) -join ' union all '
    $anyRows = [bool](Invoke-PsqlQuery $script:psql "select bool_or(e) from ($probe) t(e)" | Where-Object { $_ -eq 't' })
  }
  Write-Host "Mumbai application tables present: $($tables.Count); any rows: $anyRows"

  $stages = @('extensions','schema','data') + $(if ($IncludeAuth) { @('auth') } else { @() })
  foreach ($s in $stages) { Write-Host ("  stage {0,-10} {1}" -f $s, $(if (& $done $s) { 'already completed (skipped)' } else { 'pending' })) }

  # --- preconditions per pending stage (never merge into unknown state)
  if (-not (& $done 'schema') -and $tables.Count -gt 0) { throw "Mumbai already contains $($tables.Count) application table(s) that this tool did not create. Refusing to restore a schema on top of them. (A fresh Supabase project has none; do not run Prisma migrations on it.)" }
  if (-not (& $done 'data') -and $anyRows) { throw 'Mumbai tables already contain rows. Refusing to load data into non-empty tables. Nothing was changed.' }
  if ($IncludeAuth -and -not (& $done 'auth')) {
    $authUsers = [int]((Invoke-PsqlQuery $script:psql 'select count(*) from auth.users')[0])
    if ($authUsers -gt 0) { throw "Mumbai auth.users already has $authUsers user(s). Refusing to merge auth data. See auth-migration.md." }
  }

  if (-not $Apply) { Write-Host "`nPLAN ONLY. Preconditions passed; re-run with -Apply to write to Mumbai."; return }

  # --- apply
  if (-not (& $done 'extensions')) {
    Invoke-Stage 'extensions' @('--file', (Join-Path $BackupDir '00-extensions.sql'))
    $script:state.completed += 'extensions'; Save-State
  }
  if (-not (& $done 'schema')) {
    # Mumbai already has schema "public"; drop only the statements that would try to create/comment it, and the
    # default privileges of supabase_admin (platform-owned, identical on every project, not changeable by postgres).
    $filtered = Join-Path $BackupDir '01-schema.restore.sql'
    $kept = [System.IO.File]::ReadAllLines((Join-Path $BackupDir '01-schema.sql'), [System.Text.Encoding]::UTF8) | Where-Object { $_ -notmatch '^CREATE SCHEMA public;\s*$' -and $_ -notmatch '^COMMENT ON SCHEMA public IS' -and $_ -notmatch '^ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin ' }
    Write-Utf8NoBom $filtered (($kept -join "`n") + "`n")
    Invoke-Stage 'schema' @('--file', $filtered)
    $script:state.completed += 'schema'; Save-State
  }
  if (-not (& $done 'data')) {
    Invoke-Stage 'data' @('-c', 'SET session_replication_role = replica', '--file', (Join-Path $BackupDir '02-data.sql'))
    $script:state.completed += 'data'; Save-State
  }
  if ($IncludeAuth -and -not (& $done 'auth')) {
    Invoke-Stage 'auth' @('-c', 'SET session_replication_role = replica', '--file', (Join-Path $BackupDir '03-auth-data.sql'))
    $script:state.completed += 'auth'; Save-State
  }
  Invoke-PsqlQuery $script:psql 'analyze' | Out-Null
  Write-Host "`nRestore finished. This is NOT yet a successful migration. Next steps:"
  Write-Host '  1. node --env-file=.env scripts/supabase-migration/storage-migration.mjs --apply   (then --verify)'
  Write-Host '  2. node --env-file=.env scripts/supabase-migration/verify.mjs'
  Write-Host '  3. Work through VERIFICATION_CHECKLIST.md. Do not switch the app until everything passes.'
}
finally { Clear-PgEnv }
