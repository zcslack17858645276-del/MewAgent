import { defaultTools } from "../tools/index.js";
import { copyWorkspace } from "./options.js";
import { Scope } from "./scope.js";
import { ProjectExtensions } from "./extensions.js";
import { Conversation } from "./conversation.js";
import { SessionRuntime } from "./session.js";
import { officialStorage } from "./storage.js";
import type { LlmClient, Session, SessionOptions, WorkspaceOptions } from "../types.js";

/** 官方历史定位和用户级扩展只注入到本地适配器，不成为独立应用可传的开关。 */
export function officialWorkspace(home: string, input: WorkspaceOptions, options: {
  service: { defaultModel: string; apiKey: string; createClient(model: string, retry: Conversation["notifications"]["retry"]): LlmClient };
  session: SessionOptions;
  sources?: ConstructorParameters<typeof ProjectExtensions>[4];
  tuning: ConstructorParameters<typeof Conversation>[5];
}) {
  const selection = copyWorkspace(input);
  const location = officialStorage(home, selection.root);
  const agent = new Scope("agent", undefined, location.release);
  const extensions = location.projectIdentity && new ProjectExtensions(
    location.owner, location.projectIdentity, selection.extensions, options.service.apiKey, options.sources,
  );
  const workspace = new Scope("workspace", agent, () => extensions?.close());
  let current: SessionRuntime;
  let conversation: Conversation;
  async function open(id?: string, model?: string): Promise<Session> {
    workspace.assertOpen();
    const next: Conversation = new Conversation({
      ...options.service,
      createClient: name => options.service.createClient(name, next.notifications.retry),
    }, location,
      id ? { kind: "resume", id } : { kind: "new" }, { ...options.session, model }, extensions, options.tuning);
    try {
      const runtime = new SessionRuntime(workspace, selection, next, () => open());
      current = runtime;
      conversation = next;
      return runtime.handle;
    } catch (error) {
      await next.release();
      throw error;
    }
  }
  return {
    open,
    get session() { return current.handle; },
    prepareExit: () => current.prepareExit(),
    submitFile: (text: string, file: string, report: (label: string) => void) => current.submitFile(text, file, report),
    get plan() { return conversation.plan; },
    setSkill(name: string | null) { current.setSkill(name); },
    async prepare() {
      const mcp = await extensions?.prepareConnection();
      await conversation.start();
      return { mcp, toolNames: extensions
        ? [...defaultTools.map(t => t.name), "subagent", ...(mcp?.tools ?? []).map(t => t.name)] : [] };
    },
    close: () => agent.close(),
  };
}
