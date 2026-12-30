// How the tools of Windows are driven: a script given to the PowerShell every Windows has.

/** A program and its arguments. */
export type CommandLine = {
  command: string
  args: string[]
}

/**
 * The command that runs a script with Windows PowerShell. Windows PowerShell compiles C# 5: no
 * newer syntax in `Add-Type`.
 *
 * @param systemRoot the value of `%SystemRoot%`, if any.
 */
export function powershell(script: string, systemRoot: string | undefined): CommandLine {
  const root = systemRoot ?? "C:\\Windows"
  // Encoded, so that no quoting rule applies to it.
  const encoded = Buffer.from(script, "utf16le").toString("base64")
  return {
    command: `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
    args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
  }
}
