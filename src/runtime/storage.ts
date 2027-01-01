import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { WorkspaceOptions } from "../types.js";

// 只登记仍在使用的私有目录。没有应用配置、项目、凭据或会话句柄。
const officialUsers = new Map<string, number>();
const reserved = new Set<string>();
// 另一实例关闭不能让已有资料授权突然读到它的存档。最后一个实例退出后释放路径记录。
const privateRoots = new Set<string>();
let taskReaders = 0;

function releasePrivateRoots() {
  if (!taskReaders && !reserved.size && !officialUsers.size) privateRoots.clear();
}

/** 仅有显式目录的任务保留拒绝列表，不授予存储权。包括等待期间新登记又关闭的根。 */
export function retainTaskPaths() {
  const home = officialHome();
  privateRoots.add(home);
  taskReaders++;
  return () => {
    taskReaders--;
    releasePrivateRoots();
  };
}
const privateError = "该路径与应用私有保留区冲突。请为应用指定独立的 dataRoot，并选择普通项目目录。";

function inside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
}

function isOfficial(pathname: string): boolean {
  return pathname.split(path.sep).some((part) => part.toLowerCase() === ".mewcode");
}

export function isPrivateMaterial(absolute: string): boolean {
  return isOfficial(absolute) || isPrivateStorage(absolute);
}

const taskMarker = ".mewagent-tasks-v1";

/** 跨进程只检查归属标记，不能按 tasks/sessions 同名目录推断私有区，也不穿过联接探测。 */
function hasTaskMarker(absolute: string): boolean {
  let current = path.parse(absolute).root;
  try {
    for (const part of absolute.slice(current.length).split(path.sep)) {
      current = path.join(current, part);
      if (!lstatSync(current, { throwIfNoEntry: false })?.isDirectory()) return false;
      if (part.toLowerCase() === "tasks" && lstatSync(path.join(current, taskMarker), { throwIfNoEntry: false })) {
        return true;
      }
    }
    return false;
  } catch {
    return true; // 无法确认标记时不放行。
  }
}

/** 项目扩展有独立的文件名白名单，仍不能穿过应用数据根或官方用户目录。 */
export function isPrivateStorage(absolute: string): boolean {
  for (const root of privateRoots) if (inside(root, absolute)) return true;
  // 也识别不在当前进程登记的标准存储布局。
  const normalized = path.resolve(absolute);
  const parts = normalized.toLowerCase().split(path.sep);
  return parts.some((part, i) => part === ".env" || part.startsWith(".env.")
    || (part === "workspaces" && /^(default|project-[a-f0-9]{64})$/.test(parts[i + 1] ?? "")))
    || (parts.includes("tasks") && hasTaskMarker(normalized));
}

/** 允许首次使用时目录尚不存在。先找已有祖先，坏链接或文件不能当作缺失的目录。 */
function directory(input: string, expected?: string): string {
  let current = path.resolve(input);
  const suffix: string[] = [];
  try {
    while (!lstatSync(current, { throwIfNoEntry: false })) {
      const parent = path.dirname(current);
      if (parent === current) throw new Error();
      suffix.unshift(path.basename(current));
      current = parent;
    }
    const real = realpathSync.native(current);
    const resolved = path.join(real, ...suffix);
    // 先比较真实位置。缺少末级目录时，不能为排查坏联接而枚举别处的父目录。
    if (expected && path.relative(expected, resolved)) throw new Error();
    if (!statSync(real).isDirectory()) throw new Error();
    // 部分 Windows 文件系统把坏联接报告为 ENOENT，父目录里却仍有同名条目。
    if (process.platform === "win32") {
      // 并发首次开档可能在两次检查之间建好目录。逐级确认新增项，仍拒绝坏联接或重定向。
      let parent = real;
      for (const part of suffix) {
        if (!readdirSync(parent).some(name => name.toLowerCase() === part.toLowerCase())) break;
        parent = path.join(parent, part);
        if (!lstatSync(parent).isDirectory() || path.relative(parent, realpathSync.native(parent))) throw new Error();
      }
    }
    return resolved;
  } catch {
    if (expected) throw new Error("存储目录无效或已被重定向。请检查目录、链接目标及读取权限。");
    throw new Error("dataRoot 目录无效。请检查已有父目录、链接目标和访问权限。");
  }
}

/** 工作区选定后，存档目录必须仍在原位。缺失的目录只核对已有祖先。 */
export function assertStorageDirectory(expected: string): void {
  directory(expected, expected);
}

function officialHome(): string {
  // 只核对官方路径的归属，不借用其中的用户配置。默认目录本身也可能是联接。
  const home = process.env.MEWCODE_HOME?.trim() || path.join(homedir(), ".mewcode");
  const absolute = path.resolve(home);
  try {
    return lstatSync(absolute, { throwIfNoEntry: false }) ? realpathSync.native(absolute) : absolute;
  } catch {
    throw new Error("无法核实官方保留区。请检查 MEWCODE_HOME 路径和访问权限。");
  }
}

function taskLocation(input: string, root: string, create: boolean) {
  const tasks = path.join(root, "tasks");
  const sessionsDir = path.join(tasks, "sessions");
  const marker = path.join(tasks, taskMarker);
  const key = process.platform === "win32" ? root.toLowerCase() : root;
  const owner = "task-" + createHash("sha256").update(key).digest("hex");
  function checkPaths() {
    directory(input, root);
    assertStorageDirectory(tasks);
    assertStorageDirectory(sessionsDir);
  }
  checkPaths();
  if (create) {
    mkdirSync(tasks, { recursive: true, mode: 0o700 });
    checkPaths();
    // 空文件排他发布。另一进程可以同时首次开档，已有标记只核对、不改写。
    if (!lstatSync(marker, { throwIfNoEntry: false })) {
      try {
        writeFileSync(marker, "", { flag: "wx", mode: 0o600 });
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      }
    }
  }
  function identity(file: string) {
    const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (!stat) throw new Error("任务档目录或归属标记不存在。请检查应用数据根。");
    if (file === marker ? !stat.isFile() || stat.nlink !== 1n || stat.size !== 0n : !stat.isDirectory()) {
      throw new Error("任务档目录或归属标记无效。请检查应用数据根。");
    }
    return stat;
  }
  const pinned = new Map([root, tasks, marker].map(file => [file, identity(file)]));
  if (create) mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
  pinned.set(sessionsDir, identity(sessionsDir));
  function checkRoot() {
    checkPaths();
    for (const [file, before] of pinned) {
      const after = identity(file);
      if (before.dev !== after.dev || before.ino !== after.ino || before.birthtimeNs !== after.birthtimeNs) {
        throw new Error("任务档目录或归属标记已被替换。请核实存档位置。");
      }
    }
  }
  checkRoot();
  return { owner, sessionsDir, checkRoot };
}

export function reserveDataRoot(input: string) {
  const root = directory(input);
  const home = officialHome();
  if (isOfficial(input) || isOfficial(root) || path.dirname(root) === root
      || inside(home, root) || inside(root, home)) {
    throw new Error(privateError);
  }
  for (const other of [...reserved, ...officialUsers.keys()]) {
    if (inside(other, root) || inside(root, other)) throw new Error(privateError);
  }
  reserved.add(root);
  privateRoots.add(root);
  privateRoots.add(home);
  return {
    release: () => {
      if (reserved.delete(root)) releasePrivateRoots();
    },
    locateTasks: (create: boolean) => taskLocation(input, root, create),
    locate(workspace: WorkspaceOptions) {
      const project = workspace.root;
      if (project) {
        if (isOfficial(project) || inside(home, project)) throw new Error(privateError);
        for (const other of reserved) if (inside(other, project)) throw new Error(privateError);
      }
      const owner = project ?? "default";
      const key = project ? "project-" + createHash("sha256").update(project).digest("hex") : "default";
      const sessionsDir = path.join(root, "workspaces", key, "sessions");
      // 保留原始入口。打开后它可能被替换为指向另一应用的联接。
      const checkRoot = () => { directory(input, root); };
      checkRoot();
      assertStorageDirectory(sessionsDir);
      // 在打开工作区时固定根身份，首次对话之前发生的目录调换也不能扩大访问范围。
      const projectIdentity = project ? statSync(project, { bigint: true }) : undefined;
      return { owner, sessionsDir, checkRoot, projectIdentity };
    },
  };
}

/** 官方客户端另用已有的用户目录和项目目录。此操作不从包入口导出。 */
export function officialStorage(input: string, project?: string) {
  const root = directory(input);
  for (const other of reserved) {
    if (inside(other, root) || inside(root, other) || (project && inside(other, project))) throw new Error(privateError);
  }
  const owner = project ? realpathSync.native(project) : "default";
  const projectIdentity = project ? statSync(owner, { bigint: true }) : undefined;
  const checkRoot = () => { directory(input, root); };
  const sessionsDir = project ? path.join(owner, ".mewcode", "sessions") : path.join(root, "workspaces", "default", "sessions");
  privateRoots.add(root);
  officialUsers.set(root, (officialUsers.get(root) ?? 0) + 1);
  return {
    owner, projectIdentity, checkRoot, sessionsDir, officialProject: project,
    release() {
      const count = officialUsers.get(root)! - 1;
      if (count) officialUsers.set(root, count);
      else officialUsers.delete(root);
      releasePrivateRoots();
    },
  };
}
