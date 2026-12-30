param([string]$AppDir)

# Close every process that runs from this app folder (and its subfolders).
$ErrorActionPreference = 'SilentlyContinue'

if ([string]::IsNullOrWhiteSpace($AppDir)) { exit 0 }
try {
    $root = [IO.Path]::GetFullPath($AppDir).TrimEnd('\') + '\'
} catch {
    exit 0
}

try {
    Get-Process | ForEach-Object {
        try {
            $path = $_.Path
            if ($path -and $path.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) {
                Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
            }
        } catch {
        }
    }
} catch {
}

Start-Sleep -Milliseconds 900
exit 0
