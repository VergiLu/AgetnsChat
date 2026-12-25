param(
  [string]$OutFile = ""
)

$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$pattern = '(?i)(antigravity|agy|codex|openai|deepseek|harness|dsh|cursor|claude|gemini|grok|copilot|windsurf|cline|aider|opencode|closure)'

$scannedKeysCount = 0
$uninstallEntries = New-Object System.Collections.ArrayList
$appPathEntries = New-Object System.Collections.ArrayList
$envPathDirs = New-Object System.Collections.ArrayList

$uninstallRoots = @(
  @{ Path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'; Source = 'uninstall_hkcu' },
  @{ Path = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'; Source = 'uninstall_hklm' },
  @{ Path = 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'; Source = 'uninstall_wow64' }
)

foreach ($root in $uninstallRoots) {
  $items = Get-ItemProperty -Path $root.Path -ErrorAction SilentlyContinue
  if ($null -eq $items) { continue }
  foreach ($item in $items) {
    $scannedKeysCount++
    $displayName = if ($null -ne $item.DisplayName) { [string]$item.DisplayName } else { '' }
    $publisher = if ($null -ne $item.Publisher) { [string]$item.Publisher } else { '' }
    $installLocation = if ($null -ne $item.InstallLocation) { [string]$item.InstallLocation } else { '' }
    $displayIcon = if ($null -ne $item.DisplayIcon) { [string]$item.DisplayIcon } else { '' }
    $uninstallString = if ($null -ne $item.UninstallString) { [string]$item.UninstallString } else { '' }
    $displayVersion = if ($null -ne $item.DisplayVersion) { [string]$item.DisplayVersion } else { '' }
    $keyName = if ($null -ne $item.PSChildName) { [string]$item.PSChildName } else { '' }
    $psPath = if ($null -ne $item.PSPath) { ([string]$item.PSPath -replace '^Microsoft\.PowerShell\.Core\\Registry::', '') } else { '' }

    $combined = "$displayName|$publisher|$installLocation|$displayIcon|$uninstallString|$keyName"
    if ($combined -match $pattern) {
      [void]$uninstallEntries.Add([PSCustomObject]@{
        displayName     = if ($displayName) { $displayName } else { $null }
        displayVersion  = if ($displayVersion) { $displayVersion } else { $null }
        publisher       = if ($publisher) { $publisher } else { $null }
        installLocation = if ($installLocation) { $installLocation } else { $null }
        displayIcon     = if ($displayIcon) { $displayIcon } else { $null }
        uninstallString = if ($uninstallString) { $uninstallString } else { $null }
        registryKey     = $psPath
        registrySource  = $root.Source
      })
    }
  }
}

$appPathRoots = @(
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\*',
  'HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths\*'
)

foreach ($apRoot in $appPathRoots) {
  $items = Get-ItemProperty -Path $apRoot -ErrorAction SilentlyContinue
  if ($null -eq $items) { continue }
  foreach ($item in $items) {
    $scannedKeysCount++
    $name = if ($null -ne $item.PSChildName) { [string]$item.PSChildName } else { '' }
    $exePath = if ($null -ne $item.'(default)') { [string]$item.'(default)' } else { '' }
    $dirPath = if ($null -ne $item.Path) { [string]$item.Path } else { '' }
    $psPath = if ($null -ne $item.PSPath) { ([string]$item.PSPath -replace '^Microsoft\.PowerShell\.Core\\Registry::', '') } else { '' }

    $combined = "$name|$exePath|$dirPath"
    if ($combined -match $pattern) {
      [void]$appPathEntries.Add([PSCustomObject]@{
        name           = if ($name) { $name } else { $null }
        executablePath = if ($exePath) { $exePath } else { $null }
        path           = if ($dirPath) { $dirPath } else { $null }
        registryKey    = $psPath
      })
    }
  }
}

$envTargets = @(
  @{ Path = 'HKCU:\Environment'; Scope = 'user' },
  @{ Path = 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment'; Scope = 'machine' }
)

$seenEnvDirs = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)

foreach ($target in $envTargets) {
  $regItem = Get-Item -Path $target.Path -ErrorAction SilentlyContinue
  if ($null -eq $regItem) { continue }
  $scannedKeysCount++
  # Use DoNotExpandEnvironmentNames so we can expand safely with [Environment]::ExpandEnvironmentVariables
  $rawPath = $regItem.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::None)
  if ([string]::IsNullOrWhiteSpace($rawPath)) { continue }
  $parts = ([string]$rawPath) -split ';'
  foreach ($part in $parts) {
    $trimmed = $part.Trim().Trim('"')
    if ([string]::IsNullOrWhiteSpace($trimmed)) { continue }
    $expanded = [Environment]::ExpandEnvironmentVariables($trimmed)
    $dedupeKey = "$($target.Scope)|$expanded"
    if ($seenEnvDirs.Add($dedupeKey)) {
      [void]$envPathDirs.Add([PSCustomObject]@{
        dir   = $expanded
        scope = $target.Scope
      })
    }
  }
}

$result = [PSCustomObject]@{
  scannedAt        = (Get-Date).ToUniversalTime().ToString('o')
  scannedKeysCount = $scannedKeysCount
  uninstallEntries = @($uninstallEntries)
  appPathEntries   = @($appPathEntries)
  envPathDirs      = @($envPathDirs)
}

$json = $result | ConvertTo-Json -Depth 6 -Compress

if (-not [string]::IsNullOrWhiteSpace($OutFile)) {
  try {
    $outDir = Split-Path -Parent $OutFile
    if (-not [string]::IsNullOrWhiteSpace($outDir) -and -not (Test-Path -LiteralPath $outDir)) {
      New-Item -ItemType Directory -Path $outDir -Force | Out-Null
    }
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($OutFile, $json, $utf8NoBom)
  } catch {
    # Non-fatal when called from installer; still print JSON to stdout if possible
  }
} else {
  [Console]::Out.Write($json)
}
