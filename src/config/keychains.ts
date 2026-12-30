// The three system keychains, each driven through the tool its system ships.
//
// A secret only ever travels on standard input and output: process arguments are visible to
// every user of the machine. Output is never copied into an error, as it can hold the secret.
import { ToolError, type ToolResult, type ToolRunner } from "./run-tool.ts"

/** Why a keychain operation failed: nothing usable answered, or the value cannot be stored. */
export type SecretFailure = "unavailable" | "invalid"

/** A keychain failure. The message is a plain sentence that never contains the secret. */
export class SecretStoreError extends Error {
  failure: SecretFailure

  constructor(failure: SecretFailure, message: string) {
    super(message)
    this.name = "SecretStoreError"
    this.failure = failure
  }
}

/** One system keychain. An entry is found by service and account, compared exactly. */
export type Keychain = {
  get(service: string, account: string): Promise<string | null>
  set(service: string, account: string, secret: string): Promise<void>
  /** Does nothing when there is no such entry. */
  delete(service: string, account: string): Promise<void>
}

const otherSources = "You can use PGPASSWORD or a pgpass file instead."

function unavailable(message: string): SecretStoreError {
  return new SecretStoreError("unavailable", `${message} ${otherSources}`)
}

/** Runs a tool and turns "not installed" and "no answer" into an unavailable keychain. */
async function runOrExplain(
  run: ToolRunner,
  command: string,
  args: string[],
  input: string,
  missing: string,
): Promise<ToolResult> {
  try {
    return await run(command, args, input)
  } catch (error) {
    if (error instanceof ToolError && error.failure === "timeout") {
      throw unavailable("The system keychain did not answer in time.")
    }
    throw unavailable(missing)
  }
}

// macOS ------------------------------------------------------------------------------------

/** `security` ends with the low byte of the system error code. */
const macNotFound = 44
const macMessages: Record<string, string> = {
  "36": "The macOS keychain is locked and cannot ask for its password here. Unlock it with: security unlock-keychain.",
  "51": "The macOS keychain refused access.",
  "128": "Access to the macOS keychain was cancelled.",
}

/** `security -i` cuts longer lines at about 4096 bytes and stores the truncated value. */
const macLineLimit = 4000

function macFailure(status: number | null): SecretStoreError {
  return unavailable(
    macMessages[String(status)] ??
      `The macOS keychain could not be used (security ended with code ${status}).`,
  )
}

/** Quotes a name for a command line read by `security -i`. */
function macQuote(name: string): string {
  return `"${name.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`
}

/**
 * Reads the `password:` line of `security -g`: `"text"` when printable, `0xHEX "…"` otherwise.
 * The simpler `-w` option prints both forms bare, so they cannot be told apart.
 */
function macPassword(output: string): string | null {
  for (const line of output.split("\n")) {
    if (!line.startsWith("password: ")) {
      continue
    }
    const value = line.slice("password: ".length)
    if (value.startsWith("0x")) {
      const end = value.indexOf(" ")
      return Buffer.from(value.slice(2, end < 0 ? value.length : end), "hex").toString("utf8")
    }
    return value.length < 2 ? "" : value.slice(1, -1)
  }
  return null
}

/** The macOS Keychain, through `/usr/bin/security`. */
export function macKeychain(run: ToolRunner): Keychain {
  function security(args: string[], input: string): Promise<ToolResult> {
    const missing = "The macOS security tool could not be started."
    return runOrExplain(run, "/usr/bin/security", args, input, missing)
  }

  return {
    async get(service, account) {
      const args = ["find-generic-password", "-s", service, "-a", account, "-g"]
      const { status, stderr } = await security(args, "")
      if (status === macNotFound) {
        return null
      }
      const password = macPassword(stderr)
      if (status !== 0 || password === null) {
        throw macFailure(status)
      }
      return password
    },

    async set(service, account, secret) {
      const hex = Buffer.from(secret, "utf8").toString("hex")
      const names = `-s ${macQuote(service)} -a ${macQuote(account)}`
      const command = `add-generic-password -U ${names} -X "${hex}"\n`
      if (Buffer.byteLength(command, "utf8") > macLineLimit) {
        throw new SecretStoreError(
          "invalid",
          `This password is too long for the macOS keychain. ${otherSources}`,
        )
      }
      const { status, stderr } = await security(["-i"], command)
      if (status !== 0 || stderr !== "") {
        throw macFailure(status)
      }
    },

    async delete(service, account) {
      const args = ["delete-generic-password", "-s", service, "-a", account]
      const { status } = await security(args, "")
      if (status !== 0 && status !== macNotFound) {
        throw macFailure(status)
      }
    },
  }
}

// Linux ------------------------------------------------------------------------------------

/** The Linux Secret Service (GNOME Keyring, KWallet…), through `secret-tool`. */
export function linuxKeychain(run: ToolRunner): Keychain {
  async function secretTool(args: string[], input: string): Promise<ToolResult> {
    const missing =
      "The secret-tool command is not installed. Install the libsecret-tools or libsecret package."
    const result = await runOrExplain(run, "secret-tool", args, input, missing)
    // It ends with 1 both for "no such entry" and for a failure, which alone prints a message.
    if (result.status !== 0 && (result.status !== 1 || result.stderr !== "")) {
      throw unavailable(
        "No system keyring answered. Start or unlock one, such as GNOME Keyring or KWallet.",
      )
    }
    return result
  }

  /** The arguments that identify an entry. */
  function attributes(service: string, account: string): string[] {
    // Outside a UTF-8 locale, secret-tool refuses arguments that are not ASCII.
    return ["service", encodeURI(service), "account", encodeURI(account)]
  }

  return {
    async get(service, account) {
      const args = ["lookup", ...attributes(service, account)]
      const { status, stdout } = await secretTool(args, "")
      return status === 0 ? stdout : null
    },

    async set(service, account, secret) {
      const label = `--label=${encodeURI(service)} ${encodeURI(account)}`
      const args = ["store", label, ...attributes(service, account)]
      const { status } = await secretTool(args, secret)
      if (status !== 0) {
        throw unavailable("The system keyring did not save the password.")
      }
    },

    async delete(service, account) {
      await secretTool(["clear", ...attributes(service, account)], "")
    },
  }
}

// Windows ----------------------------------------------------------------------------------

const windowsNotFound = 44

/** The largest password Credential Manager accepts: 2560 bytes of UTF-16. */
const windowsSecretLimit = 1280

/**
 * Calls the Credential Manager API, which has no command that can read a password back.
 * Input: action, target, account and secret, one per line, in base64 of UTF-8 so that the
 * console encoding does not matter. `get` answers in base64 too.
 * Target names ignore case, hence the comparison with the account kept in the entry.
 * Windows PowerShell compiles C# 5: no newer syntax here.
 */
export const windowsScript = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class PostuiSqlCredentials {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Credential {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint BlobSize;
    public IntPtr Blob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }
  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential);
  [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredWrite(ref Credential credential, uint flags);
  [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredDelete(string target, uint type, uint flags);
  [DllImport("advapi32.dll")]
  static extern void CredFree(IntPtr credential);

  const uint Generic = 1;
  const uint LocalMachine = 2;
  const int NotFound = 1168;

  static string Next() {
    return Encoding.UTF8.GetString(Convert.FromBase64String(Console.In.ReadLine() ?? ""));
  }
  static int Failure() {
    return Marshal.GetLastWin32Error() == NotFound ? ${windowsNotFound} : 1;
  }
  public static int Run() {
    string action = Next();
    string target = Next();
    string account = Next();
    if (action == "set") return Write(target, account, Next());
    IntPtr pointer;
    if (!CredRead(target, Generic, 0, out pointer)) return Failure();
    try {
      Credential found = (Credential)Marshal.PtrToStructure(pointer, typeof(Credential));
      if (found.UserName != account) return ${windowsNotFound};
      if (action == "delete") return CredDelete(target, Generic, 0) ? 0 : Failure();
      string secret = found.BlobSize == 0 ? "" : Marshal.PtrToStringUni(found.Blob, (int)found.BlobSize / 2);
      Console.Out.Write(Convert.ToBase64String(Encoding.UTF8.GetBytes(secret)));
      return 0;
    } finally {
      CredFree(pointer);
    }
  }
  static int Write(string target, string account, string secret) {
    byte[] bytes = Encoding.Unicode.GetBytes(secret);
    IntPtr blob = Marshal.AllocHGlobal(bytes.Length + 1);
    try {
      Marshal.Copy(bytes, 0, blob, bytes.Length);
      Credential credential = new Credential();
      credential.Type = Generic;
      credential.TargetName = target;
      credential.UserName = account;
      credential.Persist = LocalMachine;
      credential.BlobSize = (uint)bytes.Length;
      credential.Blob = blob;
      return CredWrite(ref credential, 0) ? 0 : 1;
    } finally {
      Marshal.FreeHGlobal(blob);
    }
  }
}
'@
exit [PostuiSqlCredentials]::Run()
} catch { exit 1 }
`

/** The Windows Credential Manager, through Windows PowerShell. */
export function windowsKeychain(run: ToolRunner, systemRoot: string): Keychain {
  const powershell = `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
  const encoded = Buffer.from(windowsScript, "utf16le").toString("base64")
  const args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded]

  /** Returns what the script printed, or null when there is no such entry. */
  async function call(
    action: string,
    service: string,
    account: string,
    secret: string,
  ): Promise<string | null> {
    const lines = [action, `${service}:${account}`, account, secret]
    const input = lines.map((line) => `${Buffer.from(line, "utf8").toString("base64")}\n`).join("")
    const missing = "Windows PowerShell could not be started."
    const { status, stdout } = await runOrExplain(run, powershell, args, input, missing)
    if (status === windowsNotFound) {
      return null
    }
    if (status !== 0) {
      throw unavailable("Windows Credential Manager could not be used.")
    }
    return stdout
  }

  return {
    async get(service, account) {
      const answer = await call("get", service, account, "")
      return answer === null ? null : Buffer.from(answer.trim(), "base64").toString("utf8")
    },

    async set(service, account, secret) {
      if (secret.length > windowsSecretLimit) {
        throw new SecretStoreError(
          "invalid",
          `This password is too long for Windows Credential Manager. ${otherSources}`,
        )
      }
      await call("set", service, account, secret)
    },

    async delete(service, account) {
      await call("delete", service, account, "")
    },
  }
}
