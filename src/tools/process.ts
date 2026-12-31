import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { addAbortListener } from "node:events";
import path from "node:path";

export interface ProcessExit {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stopped?: "timeout" | "cancel";
  /** 只有实际收到退出并完成核对时才返回对应 PID。 */
  verified?: readonly number[];
  /** 旧调用方未接入轮次时，只能核实直接管理的 shell。 */
  shellExited?: boolean;
  spawnError?: Error;
}

// 固定脚本只接收进程号。先持有根句柄，再由 Node 核对原 child 仍在运行。
// 先固定在途进程，逐级停止后再核对新增子项。只等待控制台宿主自行退出。
// 直接用系统 WMI 查询 Win32_Process，避免每次停止时加载 PowerShell 模块。
const windowsStop = String.raw`
$ErrorActionPreference = 'Stop'
function Get-ProcessRows([string]$filter) {
  $query = [System.Management.ManagementObjectSearcher]::new(
    'SELECT ProcessId, ParentProcessId, Name, CreationDate FROM Win32_Process WHERE ' + $filter)
  try {
    $rows = $query.Get()
    try {
      foreach ($row in $rows) {
        try {
          [pscustomobject]@{
            ProcessId = $row.ProcessId
            ParentProcessId = $row.ParentProcessId
            Name = $row.Name
            CreationDate = [System.Management.ManagementDateTimeConverter]::ToDateTime($row.CreationDate)
          }
        } finally { $row.Dispose() }
      }
    } finally { $rows.Dispose() }
  } finally { $query.Dispose() }
}
function Get-OwnedProcess($row) {
  $item = [System.Diagnostics.Process]::GetProcessById($row.ProcessId)
  $null = $item.Handle
  if ([Math]::Abs($item.StartTime.Ticks - $row.CreationDate.Ticks) -ge 10) { throw 'changed' }
  return $item
}
function Add-Children($rows) {
  foreach ($row in $rows) {
    if ($known.ContainsKey($row.ProcessId)) { continue }
    $item = $known[$row.ParentProcessId]
    if (!$item) { throw 'owner' }
    if ($row.CreationDate.Ticks + 9 -lt $item.StartTime.Ticks) { continue }
    if ($item.HasExited -and $row.CreationDate -gt $item.ExitTime) { continue }
    try {
      $child = Get-OwnedProcess $row
      $known[$row.ProcessId] = $child
      if ($row.Name -eq 'conhost.exe') {
        $consoles.Add($child)
      } else {
        $owned.Add($child)
      }
    } catch { $script:unknown = $true }
  }
}
function Find-Children([uint32[]]$parentIds) {
  $filters = foreach ($id in $parentIds) { "ParentProcessId=$id" }
  Add-Children (Get-ProcessRows ($filters -join ' OR '))
}
$owned = [System.Collections.Generic.List[System.Diagnostics.Process]]::new()
$consoles = [System.Collections.Generic.List[System.Diagnostics.Process]]::new()
$known = @{}
$unknown = $false
$childId = [uint32]$env:MEW_CHILD
if (!$childId) { throw 'owner' }
$rows = Get-ProcessRows "ProcessId=$childId OR ParentProcessId=$childId"
$row = $null
foreach ($candidate in $rows) {
  if ($candidate.ProcessId -eq $childId) { $row = $candidate; break }
}
if (!$row -or $row.ParentProcessId -ne [int]$env:MEW_PARENT) { throw 'owner' }
$root = Get-OwnedProcess $row
[Console]::WriteLine('ready')
if ([Console]::ReadLine() -ne 'stop' -or $root.HasExited) { throw 'ended' }
$owned.Add($root)
$known[$row.ProcessId] = $root
Add-Children $rows
# 限制单次 WQL 条件数。每批只查已核实的父进程，复查时新发现的子进程也要处理。
$batchSize = 32
for ($i = 1; $i -lt $owned.Count; $i = $end) {
  $end = [Math]::Min($i + $batchSize, $owned.Count)
  Find-Children ($owned.GetRange($i, $end - $i).Id)
}
for ($i = 0; $i -lt $owned.Count; ) {
  $end = [Math]::Min($i + $batchSize, $owned.Count)
  $parents = for (; $i -lt $end; $i++) {
    $item = $owned[$i]
    try {
      if (!$item.HasExited) { $item.Kill() }
      if (!$item.WaitForExit(1500)) { throw 'unconfirmed' }
      $item.Id
    } catch { $unknown = $true }
  }
  if ($parents) {
    try { Find-Children $parents } catch { $unknown = $true }
  }
}
foreach ($console in $consoles) {
  if (!$console.WaitForExit(1500)) { $unknown = $true }
}
if ($unknown) { throw 'unknown' }
[Console]::WriteLine(($owned.Id -join ','))
`;

function live(child: ChildProcess) {
  return child.pid !== undefined && child.exitCode === null && child.signalCode === null;
}

const WINDOWS_VERIFY_MS = 9000;

function stopWindows(child: ChildProcess): Promise<number[] | undefined> {
  const root = process.env.SystemRoot;
  if (!root || !live(child)) return Promise.resolve(undefined);
  const system = path.join(root, "System32");
  const powershell = path.join(system, "WindowsPowerShell", "v1.0");
  return new Promise(resolve => {
    const helper = spawn(path.join(powershell, "powershell.exe"),
      ["-NoLogo", "-NonInteractive", "-NoProfile", "-Command", windowsStop], {
        windowsHide: true, cwd: system, timeout: WINDOWS_VERIFY_MS, stdio: ["pipe", "pipe", "ignore"],
        env: {
          SystemRoot: root, windir: root, PATH: system, PSModulePath: path.join(powershell, "Modules"),
          HOMEDRIVE: "", HOMEPATH: "", LOGONSERVER: "", SYSTEMDRIVE: "",
          USERDOMAIN: "", USERNAME: "", USERPROFILE: "",
          MEW_CHILD: String(child.pid), MEW_PARENT: String(process.pid),
        },
      });
    let output = "";
    let sent = false;
    helper.stdin.on("error", () => resolve(undefined));
    helper.on("error", () => resolve(undefined));
    helper.stdout.setEncoding("utf8").on("data", (data: string) => {
      output += data;
      if (!sent && output.includes("\n")) {
        sent = true;
        helper.stdin.end(live(child) && output.trim() === "ready" ? "stop\n" : "\n");
      }
    });
    helper.on("close", code => {
      const verified = /^ready\s+(\d+(?:,\d+)*)$/.exec(output.trim())?.[1]?.split(",").map(Number);
      resolve(code === 0 && verified?.[0] === child.pid ? verified : undefined);
    });
  });
}

/** 只用于独立派发的前台命令和脚本。POSIX 由创建方分配独立进程组。 */
export function observeExit(
  child: ChildProcess, timeoutMs: number, signal?: AbortSignal, legacyShell = false,
): Promise<ProcessExit> {
  return new Promise(resolve => {
    let stopped: ProcessExit["stopped"];
    let verification: Promise<number[] | undefined> | undefined;
    let exited = false;
    let finished = false;
    let deadline: NodeJS.Timeout | undefined;
    const finish = (result: ProcessExit) => {
      if (finished) return;
      finished = true;
      listener?.[Symbol.dispose]();
      clearTimeout(timer);
      clearTimeout(deadline);
      resolve(result);
    };

    async function terminate() {
      if (!live(child) || !child.pid) return undefined;
      try {
        if (process.platform !== "win32") {
          process.kill(-child.pid, "SIGKILL");
          return [child.pid];
        }
        // 原来不带轮次的 shell 仍在到时直接通知原句柄。受管命令和脚本必须核对进程树。
        if (!legacyShell) {
          const verified = await stopWindows(child);
          if (verified) return verified;
        }
      } catch {
        // 无法核实进程组或子进程。只尝试通知原句柄，不能宣称整条命令已退出。
      }
      try {
        if (live(child)) child.kill();
      } catch {
        // 原句柄也无法通知。仍等 close 或清理时限，向调用方明确报告未知。
      }
      return undefined;
    }

    const stop = (reason: "cancel" | "timeout") => {
      if (finished) return;
      stopped ??= reason;
      verification ??= terminate();
      if (reason === "timeout") {
        // 已超过命令原时限，另给退出通知和树核对留出有界的清理时间。
        deadline = setTimeout(() => {
          child.stdin?.destroy();
          child.stdout?.destroy();
          child.stderr?.destroy();
          child.unref();
          finish({ stopped, exitCode: null, signal: null });
        }, process.platform === "win32" ? WINDOWS_VERIFY_MS + 500 : 500);
      }
    };
    const timer = setTimeout(() => stop("timeout"), timeoutMs);
    const listener = signal && addAbortListener(signal, () => stop("cancel"));
    child.once("exit", () => { exited = true; });
    child.on("error", error => {
      if (child.pid === undefined) finish({ exitCode: null, signal: null, spawnError: error });
    });
    child.once("close", async (exitCode, exitSignal) => {
      const ids = await verification;
      const shellExited = exited && child.killed && exitSignal !== null;
      finish({ exitCode, signal: exitSignal, stopped, verified: exited ? ids : undefined, shellExited });
    });
  });
}
