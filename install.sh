#!/bin/sh
# Installs PostuiSQL on macOS and Linux:
#
#   curl -fsSL https://raw.githubusercontent.com/Kittease/PostuiSQL/main/install.sh | sh
#
# Downloads the archive of this system from the latest release, checks it and copies the executable
# to ~/.local/bin. Nothing else is changed. Settings, as environment variables of sh:
#
#   POSTUISQL_VERSION       the version to install, such as 1.2.3 or 1.2.3-rc.1
#   POSTUISQL_INSTALL_DIR   the directory of the executable
#   POSTUISQL_RELEASES_URL  where the releases are, for a mirror
set -eu

releases=${POSTUISQL_RELEASES_URL:-https://github.com/Kittease/PostuiSQL/releases}
temporary=
staged=

fail() {
  printf 'PostuiSQL was not installed. %s\n' "$1" >&2
  exit 1
}

clean() {
  [ -z "$temporary" ] || rm -rf "$temporary"
  [ -z "$staged" ] || rm -f "$staged"
}

# Runs curl. An https address cannot redirect to one that is not encrypted.
fetch() {
  case $releases in
    https://*) curl -fsSL --proto '=https' "$@" ;;
    *) curl -fsSL "$@" ;;
  esac
}

# Prints the end of the archive name for this machine.
find_target() {
  system=$(uname -s)
  machine=$(uname -m)
  case $system in
    Darwin)
      os=macos
      # A shell that runs under Rosetta says x86_64 on Apple silicon.
      if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ]; then
        machine=arm64
      fi
      ;;
    Linux) os=linux ;;
    MINGW* | MSYS* | CYGWIN*) fail "On Windows, run install.ps1 in PowerShell instead." ;;
    *) fail "There is no binary for $system, only for macOS, Linux and Windows." ;;
  esac
  case $machine in
    arm64 | aarch64) echo "$os-arm64" ;;
    x86_64 | amd64) echo "$os-x64" ;;
    *) fail "There is no binary for the $machine architecture, only for x64 and arm64." ;;
  esac
}

# Prints the version to install, without its v.
find_version() {
  if [ -n "${POSTUISQL_VERSION:-}" ]; then
    echo "${POSTUISQL_VERSION#v}"
    return
  fi
  # GitHub redirects this address to the last final release, or to the list when there is none.
  address=$(fetch --head -o /dev/null -w '%{url_effective}' "$releases/latest") ||
    fail "Could not reach $releases. Check your connection and try again."
  case $address in
    */tag/v*) echo "${address##*/tag/v}" ;;
    *) fail "There is no final release yet. Choose a version in $releases and set POSTUISQL_VERSION to it." ;;
  esac
}

checksum_of() {
  if command -v sha256sum >/dev/null; then
    sha256sum <"$1"
  elif command -v shasum >/dev/null; then
    shasum -a 256 <"$1"
  else
    fail "Checking the download needs sha256sum or shasum. Install one of them and try again."
  fi
}

print_path_advice() {
  case ":$PATH:" in
    *":$directory:"*)
      found=$(command -v postuisql || true)
      if [ "$found" = "$directory/postuisql" ]; then
        echo "Run postuisql --help to start."
      else
        echo "The postuisql command still runs $found, which comes first in your PATH."
      fi
      return
      ;;
  esac
  echo "$directory is not in your PATH. To add it, run this command, then open a new terminal:"
  line="export PATH=\"$directory:\$PATH\""
  case ${SHELL:-} in
    */fish) echo "  fish_add_path '$directory'" ;;
    */zsh) echo "  echo '$line' >> ~/.zshrc" ;;
    */bash)
      # Terminals of macOS open login shells, which do not read .bashrc.
      case $target in
        macos-*) echo "  echo '$line' >> ~/.bash_profile" ;;
        *) echo "  echo '$line' >> ~/.bashrc" ;;
      esac
      ;;
    *) echo "  echo '$line' >> ~/.profile" ;;
  esac
}

main() {
  command -v curl >/dev/null || fail "It is downloaded with curl. Install curl and try again."
  target=$(find_target)
  version=$(find_version)
  name=postuisql-$version-$target
  directory=${POSTUISQL_INSTALL_DIR:-$HOME/.local/bin}

  trap clean EXIT
  trap 'exit 1' HUP INT TERM
  temporary=$(mktemp -d)
  archive=$temporary/$name.tar.gz

  echo "Downloading PostuiSQL $version for $target"
  for file in "$name.tar.gz" "$name.tar.gz.sha256"; do
    fetch -o "$temporary/$file" "$releases/download/v$version/$file" ||
      fail "Could not download $file. Check that $releases has version $version, and your connection."
  done

  expected=$(cut -d ' ' -f 1 "$archive.sha256")
  actual=$(checksum_of "$archive")
  actual=${actual%% *}
  if [ -z "$expected" ] || [ "$actual" != "$expected" ]; then
    fail "The checksum of $name.tar.gz is wrong: expected ${expected:-one, found none}, got $actual. The download is damaged or was changed. Try again, and report it if it happens twice."
  fi

  tar -xzf "$archive" -C "$temporary" || fail "Could not extract $name.tar.gz."
  advice="Set POSTUISQL_INSTALL_DIR to a directory you can write to."
  mkdir -p "$directory" || fail "Could not create $directory. $advice"
  directory=$(cd "$directory" && pwd)

  # Tried under another name in the same directory: a version that does not start replaces nothing,
  # the temporary directory may forbid running programs, and a rename is safe while the old one runs.
  staged=$directory/.postuisql-$$
  cp "$temporary/$name/postuisql" "$staged" || fail "Could not write to $directory. $advice"
  chmod 755 "$staged"
  output=$("$staged" --version 2>&1) || {
    case $target in
      macos-*) needs="macOS 14 or later" ;;
      *) needs="glibc 2.31 or later (Debian 11, Ubuntu 20.04), and does not run on Alpine" ;;
    esac
    fail "It does not start on this system: ${output:-no message}. It needs $needs."
  }
  mv -f "$staged" "$directory/postuisql" || fail "Could not replace $directory/postuisql."
  staged=

  echo "Installed $directory/postuisql"
  print_path_advice
}

# On the last line, so that a script cut during its download does nothing.
main
