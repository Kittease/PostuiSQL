# Installs PostuiSQL on Windows, from PowerShell 5.1 or later:
#
#   irm https://raw.githubusercontent.com/Kittease/PostuiSQL/main/install.ps1 | iex
#
# Downloads the archive of this system from the latest release, checks it and copies the executable
# to %LOCALAPPDATA%\Programs\PostuiSQL. Nothing else is changed. Settings, as environment variables:
#
#   POSTUISQL_VERSION       the version to install, such as 1.2.3 or 1.2.3-rc.1
#   POSTUISQL_INSTALL_DIR   the directory of the executable
#   POSTUISQL_RELEASES_URL  where the releases are, for a mirror
#
# Windows PowerShell reads a file without a byte order mark as ANSI: keep to ASCII here.

# In a function, so that the preferences below do not stay in the session that runs the script, and
# with throw rather than exit, which would close that session.
function Install-PostuiSQL {
  $ErrorActionPreference = 'Stop'
  # Windows PowerShell downloads many times slower while it draws a progress bar.
  $ProgressPreference = 'SilentlyContinue'
  if ($PSVersionTable.PSEdition -ne 'Core') {
    [Net.ServicePointManager]::SecurityProtocol =
      [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  }

  $releases = $env:POSTUISQL_RELEASES_URL
  if (-not $releases) { $releases = 'https://github.com/Kittease/PostuiSQL/releases' }

  # The second variable is that of the system when PowerShell itself is a 32-bit program.
  $machine = $env:PROCESSOR_ARCHITEW6432
  if (-not $machine) { $machine = $env:PROCESSOR_ARCHITECTURE }
  # A program can start PowerShell without either. The registry of the system has the value too.
  if (-not $machine) { $machine = [Environment]::GetEnvironmentVariable('PROCESSOR_ARCHITECTURE', 'Machine') }
  if ($machine -ne 'AMD64') {
    throw "PostuiSQL was not installed. There is no Windows binary for the '$machine' architecture, only for x64 (AMD64). On macOS and Linux, run install.sh instead."
  }

  if ($env:POSTUISQL_VERSION) {
    $version = $env:POSTUISQL_VERSION -replace '^v', ''
  } else {
    # GitHub redirects this address to the last final release, or to the list when there is none.
    try {
      $response = (Invoke-WebRequest -UseBasicParsing -Method Head -Uri "$releases/latest").BaseResponse
    } catch {
      throw "PostuiSQL was not installed. Could not reach $releases ($_). Check your connection and try again."
    }
    # Windows PowerShell and PowerShell 7 do not keep the final address in the same place.
    if ($response.ResponseUri) {
      $address = $response.ResponseUri.AbsoluteUri
    } else {
      $address = $response.RequestMessage.RequestUri.AbsoluteUri
    }
    if ($address -notmatch '/tag/v([^/]+)$') {
      throw "PostuiSQL was not installed. There is no final release yet. Choose a version in $releases and set POSTUISQL_VERSION to it."
    }
    $version = $Matches[1]
  }

  $name = "postuisql-$version-windows-x64"
  $directory = $env:POSTUISQL_INSTALL_DIR
  if (-not $directory) { $directory = Join-Path $env:LOCALAPPDATA 'Programs\PostuiSQL' }
  # .NET resolves a relative path from its own directory, not from that of the session.
  $directory = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($directory)
  $temporary = Join-Path ([IO.Path]::GetTempPath()) "postuisql-$([Guid]::NewGuid())"
  $archive = Join-Path $temporary "$name.zip"

  New-Item -ItemType Directory -Path $temporary | Out-Null
  try {
    Write-Output "Downloading PostuiSQL $version for windows-x64"
    foreach ($file in "$name.zip", "$name.zip.sha256") {
      try {
        Invoke-WebRequest -UseBasicParsing -Uri "$releases/download/v$version/$file" -OutFile (Join-Path $temporary $file)
      } catch {
        throw "PostuiSQL was not installed. Could not download $file ($_). Check that $releases has version $version, and your connection."
      }
    }

    $expected = ("$(Get-Content -Raw "$archive.sha256")".Trim() -split '\s+')[0]
    $actual = (Get-FileHash -Algorithm SHA256 -Path $archive).Hash
    # Compares without case: Get-FileHash writes capitals.
    if ($actual -ne $expected) {
      throw "PostuiSQL was not installed. The checksum of $name.zip is wrong: expected '$expected', got '$actual'. The download is damaged or was changed. Try again, and report it if it happens twice."
    }

    Expand-Archive -Path $archive -DestinationPath $temporary
    $program = Join-Path (Join-Path $temporary $name) 'postuisql.exe'
    # Tried first, so that a version that does not start replaces nothing.
    try {
      $output = & $program --version
      $started = $LASTEXITCODE -eq 0
    } catch {
      $output = $_
      $started = $false
    }
    if (-not $started) {
      throw "PostuiSQL was not installed. It does not start on this system: $output"
    }

    $installed = Join-Path $directory 'postuisql.exe'
    try {
      New-Item -ItemType Directory -Force -Path $directory | Out-Null
      Copy-Item -Force -Path $program -Destination $installed
    } catch {
      throw "PostuiSQL was not installed. Could not write $installed ($_). Close PostuiSQL if it is running, or set POSTUISQL_INSTALL_DIR to a directory you can write to."
    }
  } finally {
    Remove-Item -Recurse -Force -Path $temporary
  }

  Write-Output "Installed $installed"
  if (($env:PATH -split [IO.Path]::PathSeparator) -contains $directory) {
    $found = (Get-Command -CommandType Application -Name 'postuisql.exe' | Select-Object -First 1).Source
    if ($found -eq $installed) {
      Write-Output 'Run postuisql --help to start.'
    } else {
      Write-Output "The postuisql command still runs $found, which comes first in your PATH."
    }
  } else {
    $quoted = $directory -replace "'", "''"
    Write-Output "$directory is not in your PATH. To add it, run this command, then open a new terminal:"
    Write-Output "  [Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path', 'User') + ';$quoted', 'User')"
  }
}

Install-PostuiSQL
