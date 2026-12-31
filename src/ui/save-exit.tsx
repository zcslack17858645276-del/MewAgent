import { Box, Text, useApp, useStdout } from "ink";
import type { Key } from "ink";
import { useRef, useState } from "react";
import type { Session, SessionSnapshot, UnsavedState } from "../types.js";

export interface ExitControl {
  prepare(): Promise<UnsavedState | undefined>;
  discard(snapshot: UnsavedState): void;
}

/** 主动退出先等结算。Ink 保持挂载直到正文已存或用户再次明确确认。 */
export function useSaveExit(session: Session, view: SessionSnapshot | undefined, control: ExitControl) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [mode, setMode] = useState<"work" | "waiting" | "confirm" | "discard">("work");
  const [detail, show] = useState(false);
  const [notice, report] = useState("");
  const processing = useRef(false);
  const failed = view?.saveStatus === "failed" || view?.saveStatus === "conflict";
  const snapshot = failed ? session.unsaved() : undefined;
  const active = !!snapshot || mode !== "work";

  const perform = async (operation: () => Promise<boolean>) => {
    if (processing.current) return;
    processing.current = true;
    setMode("waiting");
    report("");
    try {
      if (await operation()) {
        exit();
        return;
      }
    } catch (error) {
      report(error instanceof Error ? error.message : "保存状态无法确认，请核对磁盘。");
      setMode("work");
    }
    processing.current = false;
  };
  const request = () => void perform(async () => {
    const pending = await control.prepare();
    if (!pending) return true;
    setMode("confirm");
    return false;
  });

  function handle(typed: string, key: Key) {
    if (processing.current) return true;
    if (key.ctrl && (typed === "d" || (typed === "c" && !session.snapshot().activeTurnId))) {
      request();
      return true;
    }
    if (!active && view?.saveStatus === "index_pending" && key.ctrl && typed === "s") {
      void perform(async () => {
        const result = await session.repairIndex();
        report(result.kind === "saved" ? "已修复索引。" : result.reason);
        setMode("work");
        return false;
      });
      return true;
    }
    if (!active) return false;
    if (!snapshot || key.ctrl || key.meta) return true;
    if (key.escape || typed === "b") {
      setMode("work");
      show(false);
      report("已返回处理，仍保留未保存内容。");
    } else if (typed === "v") {
      show(value => !value);
    } else if (typed === "c") {
      // 终端决定是否接受 OSC 52，不读取剪贴板或创建临时副本。
      const data = Buffer.from(JSON.stringify(snapshot.unsaved, null, 2)).toString("base64");
      stdout.write("\x1b]52;c;" + data + "\x07");
      report("已请求终端复制。请核对剪贴板，终端可能不支持。正文仍未保存。");
    } else if (typed === "r") {
      const leaving = mode !== "work";
      void perform(async () => {
        const result = await session.retrySave();
        if ("unsaved" in result) {
          setMode(leaving ? "confirm" : "work");
          report(result.reason);
          return false;
        }
        setMode("work");
        report("正文已保存。");
        show(false);
        return leaving;
      });
    } else if (typed === "d" && mode === "confirm") {
      setMode("discard");
    } else if (typed === "d" && mode === "discard") {
      control.discard(snapshot);
      exit();
    }
    return true;
  }

  const panel = <Box flexDirection="column">
    {mode === "waiting" && <Text>正在等待本轮结束和保存…</Text>}
    {snapshot && <>
      <Text>这轮对话尚未保存。{snapshot.reason}</Text>
      {detail && <Text>未保存内容{"\n"}{JSON.stringify(snapshot.unsaved, null, 2)}</Text>}
      <Text>v 查看或收起 · c 复制 · r 仅重试保存 · {mode === "work" ? "Ctrl+D 退出" : "b 返回处理"}</Text>
      {mode === "confirm" && <Text>d 放弃未保存内容并退出</Text>}
      {mode === "discard" && <Text>再次按 d 确认放弃未保存内容并退出。旧档和项目改动保留，Esc 返回。</Text>}
    </>}
    {view?.saveStatus === "index_pending" && <Text>正文已存，索引待修 · Ctrl+S 仅修复索引</Text>}
    {notice && <Text>{notice}</Text>}
  </Box>;
  return { active, panel, handle };
}
