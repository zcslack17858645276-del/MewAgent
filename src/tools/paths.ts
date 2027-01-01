import { closeSync, constants, fstatSync, lstatSync, openSync, realpathSync } from "node:fs";
import type { BigIntStats } from "node:fs";
import path from "node:path";
import type { ToolRunContext } from "../types.js";


export type PathRejectionReason =
  | "输入为空"
  | "路径包含 NUL 字符"
  | "不支持 %VAR% 环境变量展开"
  | "不支持 ~ 用户目录展开"
  | "不支持盘符相对路径"
  | "绝对路径在工作区外"
  | "路径通过符号链接/junction 指向工作区外";

/** 路径被边界校验拒绝时抛出的错误（消息面向模型/用户，带下一步提示）。 */
export class UnsafePathError extends Error {
  override readonly name = "UnsafePathError";
  readonly input: string;
  readonly workspace: string;
  readonly reason: PathRejectionReason;

  constructor(input: string, workspace: string, reason: PathRejectionReason) {
    super(
      `不安全的路径：${JSON.stringify(input)}（${reason}）。\n` +
        `下一步：改用工作区内的相对路径（如 src/index.ts），或通过 --workspace 指定包含该文件的工作区。`,
    );
    this.input = input;
    this.workspace = workspace;
    this.reason = reason;
  }
}

/** 把路径统一成正斜杠形式（仅用于输出/展示）。POSIX 下反斜杠是合法文件名字符，不做替换。 */
export function toPosixPath(value: string): string {
  if (path.sep !== "\\") {
    return value;
  }
  return value.replaceAll("\\", "/");
}

/** 解析工作区为绝对路径（不做存在性检查，`config.ts` 已保证目录存在）。 */
export function resolveWorkspace(workspace: string): string {
  return path.resolve(workspace);
}

function isWindows(): boolean {
  return process.platform === "win32";
}

/** 用于包含比较的规范化：绝对路径 + Windows 下转小写（大小写不敏感）。 */
function normalizeForCompare(value: string): string {
  const resolved = path.resolve(value);
  return isWindows() ? resolved.toLowerCase() : resolved;
}

/** parent 是否包含 child（含相等）。两边都必须已 resolve 成绝对路径。 */
function isWithin(parent: string, child: string): boolean {
  const parentNorm = normalizeForCompare(parent);
  const childNorm = normalizeForCompare(child);
  if (childNorm === parentNorm) {
    return true;
  }
  const prefix = parentNorm.endsWith(path.sep) ? parentNorm : parentNorm + path.sep;
  return childNorm.startsWith(prefix);
}

/** 真实路径；不存在/无权限时返回 undefined（用于向上找最近的已存在祖先）。 */
function tryRealPath(value: string): string | undefined {
  try {
    // Windows 上部分 Node 22 版本的 JS 实现会原样返回 junction 路径。
    return isWindows() ? realpathSync.native(value) : realpathSync(value);
  } catch {
    return undefined;
  }
}

/**
 * 求"真实路径"：若路径本身不存在，则找到最近的已存在祖先目录取真实路径，
 * 再把剩余不存在的部分拼回去——这样 `junction/new-file.txt` 也能按 junction 解析。
 */
function canonicalizeWithAncestors(value: string): string {
  const absolute = path.resolve(value);
  const missingParts: string[] = [];
  let current = absolute;
  for (;;) {
    const real = tryRealPath(current);
    if (real !== undefined) {
      return path.join(real, ...missingParts);
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return absolute;
    }
    missingParts.unshift(path.basename(current));
    current = parent;
  }
}

const DRIVE_RELATIVE_RE = /^[a-zA-Z]:(?![\\/])/;
const ENV_VAR_RE = /%[^%\\/\s]+%/;
const HOME_PREFIX_RE = /^~(?=$|[\\/])/;

/**
 * 把用户/模型给的路径解析为工作区内的绝对路径；越界或不支持的写法一律拒绝。
 */
export function resolveInside(workspace: string, input: string): string {
  const workspaceAbs = path.resolve(workspace);

  if (typeof input !== "string" || input.trim() === "") {
    throw new UnsafePathError(input, workspaceAbs, "输入为空");
  }
  if (input.includes("\0")) {
    throw new UnsafePathError(input, workspaceAbs, "路径包含 NUL 字符");
  }
  if (ENV_VAR_RE.test(input)) {
    throw new UnsafePathError(input, workspaceAbs, "不支持 %VAR% 环境变量展开");
  }
  if (HOME_PREFIX_RE.test(input)) {
    throw new UnsafePathError(input, workspaceAbs, "不支持 ~ 用户目录展开");
  }
  if (isWindows() && DRIVE_RELATIVE_RE.test(input)) {
    throw new UnsafePathError(input, workspaceAbs, "不支持盘符相对路径");
  }

  const resolved = path.isAbsolute(input)
    ? path.resolve(input)
    : path.resolve(workspaceAbs, input);

  // 第一层：词法包含（成本低，先挡住明显的 ../ 与越界绝对路径）。
  if (!isWithin(workspaceAbs, resolved)) {
    throw new UnsafePathError(input, workspaceAbs, "绝对路径在工作区外");
  }

  // 第二层：真实路径包含（挡住 symlink / junction 指向工作区外）。
  const workspaceCanonical = canonicalizeWithAncestors(workspaceAbs);
  const resolvedCanonical = canonicalizeWithAncestors(resolved);
  if (!isWithin(workspaceCanonical, resolvedCanonical)) {
    throw new UnsafePathError(input, workspaceAbs, "路径通过符号链接/junction 指向工作区外");
  }

  return toPosixPath(resolved);
}

/** 判断某个绝对路径是否在工作区内（词法 + 真实路径，含相等）。 */
export function isInsideWorkspace(workspace: string, target: string): boolean {
  const workspaceAbs = path.resolve(workspace);
  const targetAbs = path.resolve(target);
  if (!isWithin(workspaceAbs, targetAbs)) {
    return false;
  }
  const workspaceCanonical = canonicalizeWithAncestors(workspaceAbs);
  const targetCanonical = canonicalizeWithAncestors(targetAbs);
  return isWithin(workspaceCanonical, targetCanonical);
}

/** 工作区内的绝对路径 → 相对工作区的正斜杠路径；工作区根返回 "."。 */
export function toWorkspaceRelative(workspace: string, target: string): string {
  const relative = path.relative(path.resolve(workspace), path.resolve(target));
  if (relative === "") {
    return ".";
  }
  return toPosixPath(relative);
}

const invalidMaterial = "资料不可用。请重新指定可访问且不在私有区的普通文件或目录绝对路径。";

export function sameMaterial(a: Pick<BigIntStats, "dev" | "ino" | "birthtimeNs">, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
}

/** 路径分量只接受实际名称，避免 Windows 设备、数据流和短名别名。 */
function validName(absolute: string): boolean {
  const name = path.basename(absolute);
  return !isWindows() || !(/:|[. ]$/.test(name) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name));
}

function materialNode(absolute: string, isPrivate: (file: string) => boolean): BigIntStats | undefined {
  if (isPrivate(absolute) || !validName(absolute)) return;
  const info = lstatSync(absolute, { bigint: true, throwIfNoEntry: false });
  if (!info || !(info.isDirectory() || (info.isFile() && info.nlink === 1n))) return;
  const real = realpathSync.native(absolute);
  if (path.relative(absolute, real) || isPrivate(real)) return;
  return info;
}

/** 仅宿主显式指定时调用。单文件自身就是边界，不把父目录交给工具。 */
export function materialRoot(input: string, isPrivate: (file: string) => boolean): Required<Pick<ToolRunContext, "workspace" | "material">> {
  if (typeof input !== "string" || !path.isAbsolute(input) || /[\0\r\n]/.test(input)
      || (isWindows() && !/^[a-z]:[\\/]/i.test(input))) throw new Error(invalidMaterial);
  const absolute = path.resolve(input);
  let current = path.parse(absolute).root;
  if (absolute === current || isPrivate(absolute)) throw new Error(invalidMaterial);
  try {
    // 指定的路径本身也可能经过联接。先核对祖先，再探测末级，整个过程不枚举父目录。
    for (const part of path.dirname(absolute).slice(current.length).split(path.sep)) {
      if (!part) continue;
      current = path.join(current, part);
      if (!materialNode(current, isPrivate)?.isDirectory()) throw new Error(invalidMaterial);
    }
    const info = materialNode(absolute, isPrivate);
    if (!info) throw new Error(invalidMaterial);
    const workspace = realpathSync.native(absolute);
    const { dev, ino, birthtimeNs } = info;
    const material = { label: path.basename(workspace), directory: info.isDirectory(), dev, ino, birthtimeNs, isPrivate };
    const ctx = { workspace, material };
    if (path.relative(absolute, workspace) || !materialEntry(ctx, workspace)) throw new Error(invalidMaterial);
    return ctx;
  } catch {
    // 文件系统异常可能带出未授权的路径，统一返回可纠正的错误。
    throw new Error(invalidMaterial);
  }
}

/** 先做词法和私有区筛选，再逐级核实，绝不透过联接探测后面的名称。 */
export function materialEntry(ctx: ToolRunContext, target: string): BigIntStats | undefined {
  const { workspace, material } = ctx;
  if (!material || !isWithin(workspace, target) || material.isPrivate(target)) return;
  const relative = path.relative(workspace, target);
  if (relative && !material.directory) return;
  let current = workspace;
  let info = materialNode(current, material.isPrivate);
  if (!info || !sameMaterial(material, info) || info.isDirectory() !== material.directory) return;
  if (!relative) return info;
  for (const part of relative.split(path.sep)) {
    if (!info.isDirectory()) return;
    current = path.join(current, part);
    info = materialNode(current, material.isPrivate);
    if (!info) return;
  }
  return info;
}

/** 项目可创建新文件。逐级区分缺失和不可信的现有条目，不能把悬空链接当成可新建。 */
export function resolveProjectTarget(ctx: ToolRunContext, input: string): string {
  const { workspace, material } = ctx;
  const target = path.resolve(workspace, input);
  if (!material || material.label || !isWithin(workspace, target) || material.isPrivate(target)
      || !materialEntry(ctx, workspace)?.isDirectory()) throw new Error("项目根已改变或路径越界。");
  let current = workspace;
  const parts = path.relative(workspace, target).split(path.sep).filter(Boolean);
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part);
    if (!validName(current) || material.isPrivate(current)) throw new Error("路径不可用。");
    const info = materialNode(current, material.isPrivate);
    if (!info) {
      if (lstatSync(current, { throwIfNoEntry: false })) throw new Error("路径经过链接或受保护的条目。");
    } else if (i < parts.length - 1 && !info.isDirectory()) {
      throw new Error("父路径不是目录。");
    }
  }
  return resolveInside(workspace, input);
}

/** 固定审批时目录链及已有目标。等待中新增、删除或替换任一分量都需重新申请。 */
export function pinToolPath(ctx: ToolRunContext, input: string): () => boolean {
  const target = resolveProjectTarget(ctx, input);
  const entries: { file: string; before: BigIntStats | undefined }[] = [];
  let current = path.resolve(target);
  while (path.relative(ctx.workspace, current)) {
    entries.push({ file: current, before: materialEntry(ctx, current) });
    current = path.dirname(current);
  }
  return () => {
    if (resolveProjectTarget(ctx, input) !== target) return false;
    return entries.every(({ file, before }) => {
      const now = materialEntry(ctx, file);
      return before ? !!now && sameMaterial(before, now) : !now;
    });
  };
}

export function resolveReadTarget(ctx: ToolRunContext, input: string) {
  const info = ctx.material ? materialEntry(ctx, path.resolve(ctx.workspace, input)) : undefined;
  if (ctx.material && !info) throw new Error(invalidMaterial);
  return { absolute: resolveInside(ctx.workspace, input), info };
}

export function readSource(ctx: ToolRunContext, absolute: string): string {
  const relative = toWorkspaceRelative(ctx.workspace, absolute);
  if (!ctx.material?.label) return relative;
  return relative === "." ? ctx.material.label : ctx.material.label + "/" + relative;
}

/** 探测与读取都在同一描述符上完成。核对枚举时、打开前、打开后和路径当前身份。 */
export function withMaterialFile<T>(
  ctx: ToolRunContext, absolute: string, expected: BigIntStats | undefined, read: (fd: number) => T,
): T {
  const before = materialEntry(ctx, absolute);
  if (!before?.isFile() || (expected && !sameMaterial(expected, before))) throw new Error(invalidMaterial);
  return withCheckedFile(ctx, absolute, before, constants.O_RDONLY, read);
}

/** 已有目标不带 O_TRUNC 打开。新文件必须独占创建，不能跟随晚到的同名链接。 */
export function withProjectWriter(
  ctx: ToolRunContext, absolute: string, expected: BigIntStats | undefined, write: (fd: number) => void,
): void {
  resolveProjectTarget(ctx, absolute);
  const before = materialEntry(ctx, absolute);
  if ((before && !before.isFile()) || (expected && (!before || !sameMaterial(expected, before)))) {
    throw new Error("写入目标已改变。请重新核对文件。");
  }
  const flags = constants.O_WRONLY | (before ? 0 : constants.O_CREAT | constants.O_EXCL);
  withCheckedFile(ctx, absolute, before, flags, write);
}

function withCheckedFile<T>(
  ctx: ToolRunContext, absolute: string, before: BigIntStats | undefined, flags: number, action: (fd: number) => T,
): T {
  const fd = openSync(absolute, flags | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = fstatSync(fd, { bigint: true });
    const current = materialEntry(ctx, absolute);
    if (!current || !opened.isFile() || opened.nlink !== 1n
        || (before && !sameMaterial(before, opened)) || !sameMaterial(opened, current)) throw new Error(invalidMaterial);
    return action(fd);
  } finally {
    closeSync(fd);
  }
}
