import { execFileSync } from "node:child_process";
import { closeSync, fsyncSync, openSync, renameSync } from "node:fs";
import { resolve } from "node:path";

const moveWriteThrough = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition '
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class JournalMove {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool MoveFileEx(string existing, string replacement, int flags);

    public static void Replace(string existing, string replacement) {
        const int ReplaceExisting = 1, WriteThrough = 8;
        if (!MoveFileEx(existing, replacement, ReplaceExisting | WriteThrough))
            throw new Win32Exception(Marshal.GetLastWin32Error());
    }
}'
[JournalMove]::Replace($env:BULK_TITLE_SYNC_FROM, $env:BULK_TITLE_SYNC_TO)
`;

/** Publish an already fsynced journal file on the same filesystem. */
export function publishJournal(temp: string, target: string, directory: string) {
  if (process.platform === "win32") {
    // Directory descriptors cannot be flushed through Node on Windows.
    // The native rename requests write-through and forbids copy/delete fallback.
    const system = process.env.SystemRoot;
    if (!system) throw new Error("SystemRoot is required to publish the Windows journal");
    const command = Buffer.from(moveWriteThrough, "utf16le").toString("base64");
    execFileSync(resolve(system, "System32/WindowsPowerShell/v1.0/powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", command], {
        env: { ...process.env, BULK_TITLE_SYNC_FROM: resolve(temp), BULK_TITLE_SYNC_TO: resolve(target) },
        stdio: "pipe", windowsHide: true
      });
    return;
  }
  renameSync(temp, target);
  const fd = openSync(directory, "r");
  try { fsyncSync(fd); }
  finally { closeSync(fd); }
}
