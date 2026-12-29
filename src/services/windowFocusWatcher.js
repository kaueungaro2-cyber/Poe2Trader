/**
 * Passive Windows Foreground Window Watcher (Focus-Aware Auto-Hide)
 *
 * 100% GGG ToS Compliant:
 * - Only checks the OS foreground window title/process name via standard Win32 GetForegroundWindow.
 * - Never opens a handle to PoE 2 memory, never reads RAM, never injects into the game.
 * - Uses a single persistent low-CPU PowerShell listener (~0.01% CPU) instead of respawning processes.
 */

const { spawn } = require('child_process');

const POE2_PROCESS_PATTERNS = [
  /^PathOfExile/i,
  /^ExileVault/i,
  /^electron$/i,
];

function isPoE2OrOverlayProcess(procName) {
  if (!procName) return false;
  return POE2_PROCESS_PATTERNS.some((rx) => rx.test(procName));
}

class WindowFocusWatcher {
  constructor(onFocusChange) {
    this.onFocusChange = onFocusChange;
    this.child = null;
    this.lastIsGame = null;
    this.lastProcess = '';
    this.active = false;
  }

  start() {
    if (process.platform !== 'win32') return false;
    if (this.active) return true;
    this.active = true;

    const psScript = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class FgWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
}
"@
$last = ""
while ($true) {
  try {
    $h = [FgWin]::GetForegroundWindow()
    $pidOut = 0
    [void][FgWin]::GetWindowThreadProcessId($h, [ref]$pidOut)
    if ($pidOut -gt 0) {
      $p = Get-Process -Id $pidOut -ErrorAction SilentlyContinue
      $name = if ($p) { $p.ProcessName } else { "" }
      if ($name -ne $last) {
        $last = $name
        [Console]::WriteLine($name)
      }
    }
  } catch {}
  Start-Sleep -Milliseconds 900
}
`;

    try {
      this.child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });

      let buf = '';
      this.child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const raw of lines) {
          const procName = raw.trim();
          if (!procName) continue;
          const isGame = isPoE2OrOverlayProcess(procName);
          this.lastProcess = procName;
          if (isGame !== this.lastIsGame) {
            this.lastIsGame = isGame;
            if (typeof this.onFocusChange === 'function') {
              this.onFocusChange({ processName: procName, isGameOrOverlay: isGame, timestamp: Date.now() });
            }
          }
        }
      });

      this.child.on('exit', () => {
        this.active = false;
        this.child = null;
      });
      return true;
    } catch {
      this.active = false;
      return false;
    }
  }

  stop() {
    this.active = false;
    if (this.child) {
      try {
        this.child.kill();
      } catch {
        // ignore
      }
      this.child = null;
    }
    this.lastIsGame = null;
  }
}

module.exports = { WindowFocusWatcher, isPoE2OrOverlayProcess };
