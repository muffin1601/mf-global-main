# Shared helpers, dot-sourced by backup.ps1 / restore.ps1:  . "$PSScriptRoot\common.ps1"
# Never prints credentials. Connection details are handed to PostgreSQL tools through PG* environment variables
# (not command-line arguments), and are cleared again by Clear-PgEnv.

$script:SystemSchemas = @('information_schema','auth','storage','extensions','graphql','graphql_public','pgsodium','pgsodium_masks','realtime','supabase_functions','supabase_migrations','vault','pgbouncer','net','cron','_realtime','_analytics','pgtle','topology','tiger','tiger_data')

function Import-DotEnv([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return }
  foreach ($line in Get-Content -LiteralPath $Path) {
    if ($line -match '^\s*#' -or $line -notmatch '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$') { continue }
    $name = $Matches[1]; $value = $Matches[2].Trim()
    if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) { $value = $value.Substring(1, $value.Length - 2) }
    # Variables already set in the shell win over the file.
    if (-not [Environment]::GetEnvironmentVariable($name, 'Process')) { [Environment]::SetEnvironmentVariable($name, $value, 'Process') }
  }
}

function Get-EnvOrThrow([string]$Name) {
  $v = [Environment]::GetEnvironmentVariable($Name, 'Process')
  if ([string]::IsNullOrWhiteSpace($v)) { throw "Missing required environment variable: $Name (value not shown)" }
  return $v.Trim()
}

function Get-DbUrlParts([string]$Url) {
  try { $u = [System.Uri]$Url } catch { throw 'A database URL is not a valid URI.' }
  if ($u.Scheme -notin @('postgresql','postgres')) { throw 'Database URL must start with postgresql://' }
  $userInfo = $u.UserInfo.Split(':', 2)
  $user = [System.Uri]::UnescapeDataString($userInfo[0])
  return [pscustomobject]@{
    Host = $u.Host; Port = $(if ($u.Port -gt 0) { $u.Port } else { 5432 }); User = $user
    Password = $(if ($userInfo.Count -gt 1) { [System.Uri]::UnescapeDataString($userInfo[1]) } else { '' })
    Database = $u.AbsolutePath.TrimStart('/')
    ProjectRef = $(if ($user.Contains('.')) { $user.Split('.')[1] } else { '' })
  }
}

function Test-SameDatabase($A, $B) { return ($A.Host -eq $B.Host -and $A.Port -eq $B.Port -and $A.Database -eq $B.Database -and $A.ProjectRef -eq $B.ProjectRef) }

function Set-PgEnv($Parts) {
  $env:PGHOST = $Parts.Host; $env:PGPORT = "$($Parts.Port)"; $env:PGUSER = $Parts.User; $env:PGPASSWORD = $Parts.Password
  $env:PGDATABASE = $Parts.Database; $env:PGCONNECT_TIMEOUT = '15'
  if ($Parts.Host -notin @('localhost','127.0.0.1','::1')) { $env:PGSSLMODE = 'require' } else { $env:PGSSLMODE = 'prefer' }
}
function Clear-PgEnv { foreach ($n in 'PGHOST','PGPORT','PGUSER','PGPASSWORD','PGDATABASE','PGCONNECT_TIMEOUT','PGSSLMODE') { Remove-Item "Env:$n" -ErrorAction SilentlyContinue } }

function Find-PgTool([string]$Name) {
  $cmd = Get-Command $Name -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($root in @("$env:ProgramFiles\PostgreSQL", "${env:ProgramFiles(x86)}\PostgreSQL")) {
    if (Test-Path $root) {
      $hit = Get-ChildItem $root -Directory -ErrorAction SilentlyContinue | Sort-Object { [int]($_.Name -replace '\D','0') } -Descending | ForEach-Object { Join-Path $_.FullName "bin\$Name.exe" } | Where-Object { Test-Path $_ } | Select-Object -First 1
      if ($hit) { return $hit }
    }
  }
  return $null
}

function Get-ToolMajor([string]$Tool) { $v = (& $Tool --version) -join ' '; if ($v -match '(\d+)(\.\d+)?') { return [int]$Matches[1] }; return 0 }

# Runs a SQL statement with psql and returns trimmed stdout lines. Throws on error.
function Invoke-PsqlQuery([string]$Psql, [string]$Sql) {
  $ErrorActionPreference = 'Continue'
  $out = & $Psql -X -A -t -v ON_ERROR_STOP=1 -c $Sql 2>&1
  if ($LASTEXITCODE -ne 0) { throw "psql query failed: $(($out | Out-String).Trim())" }
  return ,@($out | ForEach-Object { "$_".Trim() } | Where-Object { $_ -ne '' })
}

function Get-FileSha256([string]$Path) { return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }

function Write-Utf8NoBom([string]$Path, [string]$Text) { [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false))) }

function Get-AppSchemaSqlList {
  return ($script:SystemSchemas | ForEach-Object { "'$_'" }) -join ','
}
