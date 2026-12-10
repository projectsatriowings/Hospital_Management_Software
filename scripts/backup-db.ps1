param(
  [string]$BackupDir = ".\backups",
  [int]$RetentionDays = 30
)

$ErrorActionPreference = "Stop"

if (-not $env:DATABASE_URL) {
  Write-Error "DATABASE_URL environment variable is required."
  exit 1
}

New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$backupFile = Join-Path $BackupDir "hms-backup-$timestamp.dump"

Write-Host "Starting PostgreSQL backup to $backupFile ..."
pg_dump --format=custom --no-owner --no-privileges --dbname="$env:DATABASE_URL" --file="$backupFile"
if ($LASTEXITCODE -ne 0) {
  Write-Error "pg_dump failed with exit code $LASTEXITCODE"
  exit $LASTEXITCODE
}

Write-Host "Verifying backup archive integrity ..."
pg_restore --list "$backupFile" | Out-Null
if ($LASTEXITCODE -ne 0) {
  Write-Error "Backup verification failed for $backupFile"
  exit $LASTEXITCODE
}

$cutoff = (Get-Date).AddDays(-$RetentionDays)
Get-ChildItem -Path $BackupDir -Filter "hms-backup-*.dump" | Where-Object { $_.LastWriteTime -lt $cutoff } | Remove-Item -Force

Write-Host "Backup completed and verified: $backupFile"
