param(
  [Parameter(Mandatory=$true)][string]$BackupFile,
  [Parameter(Mandatory=$true)][string]$TargetDatabaseUrl
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $BackupFile)) {
  Write-Error "Backup file not found: $BackupFile"
  exit 1
}

if ($TargetDatabaseUrl -eq $env:DATABASE_URL -and $env:NODE_ENV -eq "production") {
  Write-Error "Refusing to restore directly over active production DATABASE_URL."
  exit 1
}

Write-Host "Verifying backup archive before restore ..."
pg_restore --list "$BackupFile" | Out-Null
if ($LASTEXITCODE -ne 0) {
  Write-Error "Backup verification failed."
  exit $LASTEXITCODE
}

Write-Host "Restoring $BackupFile to target database ..."
pg_restore --clean --if-exists --no-owner --no-privileges --dbname="$TargetDatabaseUrl" "$BackupFile"
if ($LASTEXITCODE -ne 0) {
  Write-Error "pg_restore failed with exit code $LASTEXITCODE"
  exit $LASTEXITCODE
}

Write-Host "Restore completed successfully."
