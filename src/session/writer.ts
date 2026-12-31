import { existsSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { assertStorageDirectory } from "../runtime/storage.js";
import { createSessionId, inspectApplicationStore, resolveSessionsDir, SESSION_ID_PATTERN, trySessionWriter } from "./store.js";

type WriterLocation = string | {
  readonly sessionsDir: string;
  readonly owner: string;
  readonly checkRoot: () => void;
};

type WriterRequest =
  | { readonly kind: "resume"; readonly id: string }
  | { readonly kind: "new"; readonly nextId?: () => string };

type WriterResult =
  | { readonly kind: "busy"; readonly id: string; readonly reason: string }
  | NonNullable<ReturnType<typeof trySessionWriter>>;

const occupied = "会话已被占用，可只读查看或另开会话。若原进程异常退出，请核实进程，确认无人写入后再处理残留锁。";

function writerDirectory(location: WriterLocation, create: boolean) {
  const project = typeof location === "string";
  const input = project ? location : location.sessionsDir;
  if (!path.isAbsolute(input) || (process.platform === "win32" && path.parse(input).root.length === 1)) {
    throw new Error("请指定项目或存储目录的绝对路径。");
  }
  const owner = project ? realpathSync.native(location) : location.owner;
  const dir = project ? resolveSessionsDir(owner) : location.sessionsDir;
  const alias = project ? path.resolve(location) : undefined;
  function checkDirectory() {
    if (typeof location === "string") {
      if (path.relative(owner, realpathSync.native(location))) throw new Error("项目已被重定向。请重新打开工作区。");
      assertStorageDirectory(path.dirname(dir));
    } else {
      location.checkRoot();
    }
    assertStorageDirectory(dir);
  }
  checkDirectory();
  if (create) {
    if (!project) inspectApplicationStore(dir, owner, location.checkRoot).list();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } else if (!existsSync(dir)) {
    throw new Error("会话不存在。请重新查看会话列表。");
  }
  return { dir, owner, alias, checkDirectory };
}

/** 官方项目传项目根，其他存储传已定位的工作区。获权后通过同一凭证提交、修索引，最后释放。 */
export function acquireSessionWriter(location: WriterLocation, request: WriterRequest): WriterResult {
  const create = request.kind === "new";
  const nextId = create ? request.nextId ?? createSessionId : () => request.id;
  let storage: ReturnType<typeof writerDirectory> | undefined;
  for (let attempt = 0; attempt < 16; attempt++) {
    const id = nextId();
    if (typeof id !== "string" || !SESSION_ID_PATTERN.test(id)) {
      throw new Error("会话 ID 无效。请从会话列表中选择。");
    }
    storage ??= writerDirectory(location, create);
    const writer = trySessionWriter(storage, id, create ? "new" : "resume");
    if (writer) return writer;
    if (!create) return { kind: "busy", id, reason: occupied };
  }
  throw new Error("无法分配不冲突的会话 ID。请检查存储目录并重试。");
}
