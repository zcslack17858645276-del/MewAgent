import { usageForChat, runAgent } from "../agent/loop.js";
import { displayTurn } from "../agent/messages.js";
import type { AgentLoopResult, UsageSummary } from "../agent/loop.js";
import { createPlanModeController } from "../agent/plan-mode.js";
import { buildConversationPrompt } from "../agent/prompt.js";
import { DEFAULT_MOCK_MODEL } from "../config.js";
import { DEFAULT_CONTEXT_TOKENS } from "../context/tokens.js";
import { createCompressor } from "../context/compress.js";
import type { SkillDefinition } from "../context/skills.js";
import { createOpenAiLlmClient, LlmHttpError } from "../llm/openai.js";
import { createSessionId, EMPTY_SESSION_USAGE, freezeHistory } from "../session/store.js";
import { acquireSessionWriter } from "../session/writer.js";
import type { Gate, LlmClient, Message, SaveState, SessionOptions } from "../types.js";
import { Credentials } from "./credentials.js";
import type { ProjectExtensions } from "./extensions.js";
import { Materials } from "./materials.js";
import { Notifications } from "./notifications.js";
import { copySessionOptions } from "./options.js";
import type { requireConversation } from "./options.js";
import { projectTools } from "./project.js";
import type { Turn } from "./session.js";
import type { reserveDataRoot } from "./storage.js";

type Service = ReturnType<typeof requireConversation>;
type Location = ReturnType<ReturnType<typeof reserveDataRoot>["locate"]> & { officialProject?: string };
type Writer = Extract<ReturnType<typeof acquireSessionWriter>, { kind: "acquired" }>;

function acquire(location: Location, request: Parameters<typeof acquireSessionWriter>[1]): Writer {
  const result = acquireSessionWriter(location.officialProject ?? location, request);
  if (result.kind === "busy") throw new Error(result.reason);
  return result;
}

function clientFor(service: Service, model: string, notifications: Notifications): LlmClient {
  try {
    const client = service.createClient
      ? service.createClient(model)
      : createOpenAiLlmClient({
        model, apiKey: service.apiKey, baseUrl: service.baseUrl,
        onRetry: info => notifications.retry("start", info),
        onRetryEnd: info => notifications.retry("end", info),
      });
    if (typeof client?.chat === "function") return client;
  } catch {
    // 工厂错误可能带有接入方的配置和认证信息。
    throw new Error("模型客户端创建失败。请核对模型选择与服务配置。");
  }
  throw new Error("模型客户端无效。请让 createClient 返回带 chat 方法的客户端。");
}

function requestError(error: unknown): Error {
  const status = error instanceof LlmHttpError ? error.status : undefined;
  if (status === 401 || status === 403) {
    return new Error(`模型服务认证或授权失败（HTTP ${status}）。请检查凭据和访问权限。`);
  }
  // 只识别服务明确给出的模型错误。地址错误也可能返回 404，不能据此更换模型。
  const unavailable = /model[_ -]not[_ -]found|unknown model|model.*(?:not exist|not available|unsupported)|模型.*(?:不存在|不可用)/i;
  if (error instanceof Error && unavailable.test(error.message)) {
    return new Error("所选模型不可用。请重新选择可用模型后再继续。");
  }
  if (status !== undefined) {
    return new Error(`模型服务请求失败（HTTP ${status}）。请核对服务地址、模型和请求配置。`);
  }
  return new Error("模型请求失败。请检查网络连接、模型和服务状态。");
}

// 注入的客户端只收到请求副本。即使它改写数组，也不能污染待提交的历史。
function checkedClient(client: LlmClient, writer: Writer, unavailable: string, credentials: Credentials): LlmClient {
  return {
    async chat(messages, tools, options) {
      writer.assertOwned();
      const stream = credentials.stream(options?.onText);
      let response;
      try {
        response = await client.chat(structuredClone(messages), structuredClone(tools), { ...options, onText: stream.write });
        stream.end();
      } catch (error) {
        if (options?.signal?.aborted) throw new DOMException("会话关闭，模型请求已中断。", "AbortError");
        throw requestError(error);
      }
      if (typeof response?.content !== "string" || !Array.isArray(response.toolCalls)
          || typeof response.finishReason !== "string") {
        throw new Error("模型响应格式无效。请检查客户端是否按对话协议返回文本。");
      }
      if (!tools.length && (response.toolCalls.length || response.finishReason === "tool_calls")) {
        throw new Error(unavailable);
      }
      const { content, finishReason, usage } = response;
      if (finishReason === "error" || finishReason === "aborted"
          || (finishReason === "tool_calls" && !response.toolCalls.length)) {
        throw new Error("模型响应未完成。请检查服务状态后再试。");
      }
      const ids = new Set<string>();
      const toolCalls = response.toolCalls.map(call => {
        if (!call || typeof call.id !== "string" || !call.id.trim() || ids.has(call.id)
            || typeof call.name !== "string" || !call.name.trim() || typeof call.arguments !== "string") {
          throw new Error("模型工具请求格式无效。请检查调用标识、名称和参数。");
        }
        ids.add(call.id);
        // 不让已知凭据进入审批、脚本或历史，也不能把改写过的命令拿去执行。
        if (credentials.containsSensitiveJson(call.arguments)
            || [call.id, call.name].some(s => s !== credentials.redact(s))) {
          throw new Error("模型工具请求包含敏感配置，已拒绝。请移除凭据后重试。");
        }
        return { id: call.id, name: call.name, arguments: call.arguments };
      });
      // 外部客户端可能附带额外字段，快照和存档只接收协议中的用量数字。
      const totals = usage && [usage.promptTokens, usage.completionTokens, usage.totalTokens]
        .every(n => Number.isSafeInteger(n) && n >= 0) ? {
          promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, totalTokens: usage.totalTokens,
        } : undefined;
      return { content: credentials.redact(content), finishReason: credentials.redact(finishReason), usage: totals, toolCalls };
    },
  };
}

type Commit = Parameters<Writer["commit"]>[0];

function interrupted(turnId: string, save?: SaveState) {
  return Object.assign(new Error("本轮对话已中断。请核对已执行的工具结果。"),
    { name: "AbortError", turnId }, save ? { save } : {});
}

/** 历史、模型和比较基准跟随同一写入凭证。空会话在首次发送前不占用磁盘。 */
export class Conversation {
  readonly plan = createPlanModeController();
  readonly notifications: Notifications;
  readonly #materials = new Materials();
  #project?: Awaited<ReturnType<typeof projectTools>>;
  #started = false;
  #skill?: SkillDefinition;
  #prompt = "";
  readonly #credentials: Credentials;
  #writer?: Writer;
  #client?: LlmClient;
  #unsaved?: Extract<SaveState, { unsaved: unknown }>;
  #pending?: Commit;
  currentModel?: string;

  constructor(
    private readonly service: Service,
    private readonly location: Location,
    request: { kind: "new" } | { kind: "resume"; id: string },
    private readonly options: SessionOptions = {},
    private readonly extensions?: ProjectExtensions,
    private readonly tuning?: { summarizeTimeoutMs?: number; debug?: (message: string) => void },
  ) {
    this.#credentials = extensions?.credentials ?? new Credentials(service.apiKey);
    if (request.kind === "resume") this.#writer = acquire(location, request);
    this.notifications = new Notifications(this.#writer?.data?.usage ?? EMPTY_SESSION_USAGE);
    this.currentModel = options.model ?? this.storedModel ?? service.defaultModel;
  }

  get id() { return this.#writer?.id; }
  get storedModel() { return this.#writer?.data?.model.trim() || undefined; }
  get indexWarning() { return this.#writer?.indexWarning; }

  async start(signal?: AbortSignal) {
    if (this.#started || !this.extensions) return;
    this.#started = true;
    await this.extensions.sessionHook("session_start", signal, this.notifications.hook);
  }

  async release(): Promise<void> {
    this.#project?.reset();
    this.#materials.clear();
    try {
      if (this.#started) await this.extensions?.sessionHook("session_end");
    } finally {
      this.#writer?.release();
    }
  }

  expandCommand(name: string, args: readonly string[]) {
    if (!this.extensions) throw new Error("仅项目工作区可使用项目命令。");
    return this.extensions.expand(name, args);
  }

  setSkill(name: string | null) {
    const found = name === null ? undefined : this.extensions?.catalog.skills.find(item => item.name === name);
    if (name !== null && !found) throw new Error("项目技能未启用或不存在，请检查项目来源。");
    this.#skill = found;
  }

  attach(absolutePath: string, fileOnly = false) {
    if (this.location.owner !== "default") throw new Error("只有默认工作区可指定只读资料。");
    return this.#materials.attach(absolutePath, fileOnly);
  }

  repairIndex() {
    if (this.#unsaved) throw new Error("正文未保存，请先重试保存，不能单独修复索引。");
    if (!this.#writer?.indexWarning) throw new Error("当前没有待修复的会话索引。");
    const state = Object.freeze(this.#writer.repairIndex());
    this.notifications.save(state.kind, "reason" in state ? this.#credentials.redact(state.reason) : undefined);
    return state;
  }

  validateInput(text: string) {
    if (this.#unsaved) throw new Error("上轮正文未保存。请先处理未存内容。");
    if (typeof text !== "string" || !text.trim()) throw new TypeError("请发送非空文本消息。");
    return this.#credentials.redact(text);
  }

  history() {
    const data = this.#writer?.data;
    return {
      ...freezeHistory(data?.messages ?? [], data?.displayTurns),
      summary: data?.summary, summarizedTurns: data?.summarizedTurns,
    };
  }

  setModel(model: string) {
    if (this.#unsaved) throw new Error("正文未保存，请先处理未存内容。");
    const name = copySessionOptions({ model }).model;
    if (!name || this.#credentials.redact(name) !== name) throw new Error("请指定有效的模型名。");
    const next = clientFor(this.service, name, this.notifications);
    this.#client = next;
    this.currentModel = name;
  }

  private client(writer: Writer, model: string) {
    const raw = this.#client ??= clientFor(this.service, model, this.notifications);
    return checkedClient(raw, writer,
      "本会话未启用工具，未执行模型请求的操作。默认工作区仅支持对话和指定资料的只读调查。需要开发时请打开项目。",
      this.#credentials);
  }

  private compression(writer: Writer, llm: LlmClient, turn: Turn, manual: boolean) {
    const initial = writer.data;
    const model = this.currentModel;
    const end = initial?.messages.length ?? 0;
    const extra = new Set(initial?.displayTurns?.flatMap(display => display.supplements));
    let change: { summary: string; summarizedTurns: number } | undefined;
    let usage: UsageSummary | undefined;
    const summarizer: LlmClient = {
      async chat(messages, tools, options) {
        const response = await llm.chat(messages, tools, options);
        if (!options?.signal?.aborted) usage = usageForChat(messages, response);
        return response;
      },
    };
    // 仅两轮旧对话时也要能摘要超长首轮，不能直接丢掉它。
    const priorTurns = (initial?.messages.filter(m => m.role === "user").length ?? 0) - extra.size;
    const compress = createCompressor(summarizer, {
      ...this.tuning,
      previousSummary: initial?.summary, initialCoveredTurns: initial?.summarizedTurns,
      manual, injectSummaryWhenUnderBudget: true, keepRecentTurns: manual || priorTurns === 2 ? 2 : 3,
      isSupplement: index => index > end || extra.has(index),
      onSummaryChange: state => { change = state; },
    });
    const contextTokens = this.options.contextTokens ?? DEFAULT_CONTEXT_TOKENS;
    let confirmed: typeof change;
    const checked: typeof compress = async (messages, tokens, signal) => {
      const result = await compress(messages, tokens, signal);
      if (change || usage) {
        if (turn.currentTurn()?.turnId !== turn.id || writer !== this.#writer || initial !== writer.data ||
            model !== this.currentModel || signal?.aborted) throw interrupted(turn.id);
        writer.assertUnchanged();
        confirmed = change;
        if (usage) this.notifications.usage(manual ? "manual_summary" : "auto_summary", usage);
        usage = undefined;
      }
      return result;
    };
    return { compress: checked, contextTokens, updated: () => confirmed };
  }

  async compact(turn: Turn) {
    if (this.#unsaved) throw new Error("正文未保存，请先重试保存。");
    const writer = this.#writer;
    const data = writer?.data;
    if (!writer || !data) return;
    writer.assertUnchanged();
    const model = this.currentModel ?? DEFAULT_MOCK_MODEL;
    const n = this.notifications;
    n.begin({ workspaceId: turn.workspaceId, sessionId: writer.id, turnId: turn.id, messageId: turn.messageId });
    const job = this.compression(writer, this.client(writer, model), turn, true);
    n.compression("start");
    const before = n.total;
    const result = await job.compress(data.messages, job.contextTokens, turn.signal);
    n.compression("end", result);
    if (turn.signal.aborted) throw interrupted(turn.id);
    const change = job.updated();
    if (!change && data.messages.filter(m => m.role === "user").length -
        (data.displayTurns ?? []).reduce((n, d) => n + d.supplements.length, 0) > 2) {
      // 服务已返回可计费结果但摘要无效时，保存原文和用量，不替换旧摘要。
      if (n.total !== before) {
        turn.conclude();
        n.conclude("failed");
        await this.save(writer, { messages: data.messages, model, usage: n.total });
      }
      throw new Error("摘要失败，已保留原有摘要和全部消息。请检查模型服务后重试。");
    }
    turn.conclude();
    n.conclude("completed");
    if (!change || (change.summarizedTurns === data.summarizedTurns && change.summary === data.summary)) {
      n.save(writer.indexWarning ? "index_pending" : "saved");
      return;
    }
    return this.save(writer, { messages: data.messages, model, usage: n.total, ...change });
  }

  // 每次逻辑提交固定正文、展示、用量和时间。手动重试不重新组装本轮。
  private async save(writer: Writer, input: Commit) {
    const data = writer.data;
    this.#pending = Object.freeze({
      displayTurns: data?.displayTurns, summary: data?.summary, summarizedTurns: data?.summarizedTurns,
      ...input, now: new Date(),
    });
    freezeHistory(input.messages, this.#pending.displayTurns);
    return this.persist(writer, this.#pending, true);
  }

  retrySave() {
    if (!this.#pending || !this.#writer || !this.#unsaved) throw new Error("没有待保存的正文。");
    if (this.#unsaved.kind === "conflict") throw new Error("会话冲突，请取回未保存内容并核对磁盘版本。");
    return this.persist(this.#writer, this.#pending, false);
  }

  private async persist(writer: Writer, input: Commit, automatic: boolean): Promise<SaveState> {
    this.notifications.save("saving");
    await new Promise<void>(resolve => setImmediate(resolve));
    const result = writer.commit(input, automatic);
    let save: SaveState;
    if ("unsaved" in result) {
      const { model, summary, summarizedTurns, messages, displayTurns } = input;
      const unsaved = Object.freeze({ model, summary, summarizedTurns, usage: input.usage ?? EMPTY_SESSION_USAGE,
        ...freezeHistory(messages, displayTurns) });
      save = this.#unsaved = Object.freeze({
        kind: result.kind, reason: this.#credentials.redact(result.reason), unsaved,
      });
    } else {
      this.#unsaved = undefined;
      this.#pending = undefined;
      save = result.kind === "saved" ? Object.freeze(result) :
        Object.freeze({ kind: result.kind, reason: this.#credentials.redact(result.reason) });
    }
    this.notifications.save(save.kind, "reason" in save ? save.reason : undefined);
    return save;
  }

  get unsaved() { return this.#unsaved; }

  async send(text: string, turn: Turn, exclusive = false, material?: {file: string; report(label: string): void}) {
    const { signal, sessionId: proposedId } = turn;
    this.validateInput(text);
    let attempt = 0;
    const writer = this.#writer ??= acquire(this.location, {
      kind: "new", nextId: () => attempt++ === 0 ? proposedId : createSessionId(),
    });
    writer.assertOwned();
    const model = this.currentModel ??= DEFAULT_MOCK_MODEL;
    const history = writer.data;
    const { owner: workspace } = this.location;
    const { onEvent, onApproval } = this.options;
    const { redact } = this.#credentials;
    const origin = Object.freeze({ workspaceId: turn.workspaceId, sessionId: writer.id, turnId: turn.id });
    const openProject = "默认工作区仅支持对话和指定资料的只读调查。需要开发时请打开项目。";
    const { notifications } = this;
    // 首次初始化可能等待项目服务和脚本。只有实际取用的输入才能进入模型消息。
    notifications.begin({ ...origin, messageId: turn.messageId }, text);
    if (signal.aborted) throw interrupted(turn.id);
    const llm = this.client(writer, model);
    if (this.extensions && !this.#project) {
      try {
        const project = await projectTools(this.extensions, writer.id, turn, this.plan.current, onApproval, notifications, {
          llm: { chat: (...args) => this.client(writer, this.currentModel!).chat(...args) },
          systemPrompt: () => this.#prompt,
          onUsage: usage => notifications.usage("subagent", usage),
        });
        if (!signal.aborted) {
          this.#project = project;
          await this.start(signal);
        }
      } catch (error) {
        if (signal.aborted) throw interrupted(turn.id);
        throw error;
      }
    }
    if (signal.aborted) throw interrupted(turn.id);
    const input = notifications.dequeue("started");
    if (input === undefined || (exclusive && signal.aborted)) throw interrupted(turn.id);
    const messages: Message[] = [...(history?.messages ?? []), { role: "user", content: redact(input) }];
    if (material) material.report(this.attach(material.file, true));
    let tools = this.#project?.tools ?? this.#materials.registry(signal);
    this.#prompt = redact(buildConversationPrompt(workspace, tools.names(), this.#materials.sources, this.plan.current(),
      { memory: this.extensions?.memory(), skill: this.#skill && this.extensions?.catalog.skills.find(item => item.name === this.#skill?.name) }));
    let deniedDevelopment = false;
    const gate: Gate = this.#project?.gate ?? (async call => {
      if (tools.has(call.name)) return { allow: true };
      if (call.name === "glob" || call.name === "grep") return { allow: false, reason: "请先指定可搜索的目录。" };
      deniedDevelopment = true;
      return { allow: false, reason: openProject };
    });
    const compression = this.compression(writer, llm, turn, false);
    let eventWarning: string | undefined;
    let result: AgentLoopResult | undefined;
    let failure: Error | undefined;
    let completed: readonly Message[] = messages;
    let fragment = "";
    try {
      result = await runAgent({
        llm, messages, signal, workspace, tools, gate,
        takeSupplements: () => {
          const additions = turn.takeSupplements();
          if (!additions.texts.length || this.#project) return additions;
          tools = this.#materials.registry(signal);
          this.#prompt = redact(buildConversationPrompt(workspace, tools.names(), this.#materials.sources, this.plan.current()));
          return { ...additions, tools, systemPrompt: this.#prompt };
        },
        onHistory: current => { completed = current; },
        onStep: step => { fragment = ""; notifications.step(step); },
        onUsage: usage => notifications.usage("main", usage),
        onCompressPhase: notifications.compression,
        redactToolOutput: redact,
        systemPrompt: this.#prompt,
        isCurrent: () => {
          writer.assertOwned();
          return turn.currentTurn()?.turnId === turn.id;
        },
        emit(event) {
          // 结束回调可同步调用 cancel 或 close，此时不能再改写已确定的结论。
          if (event.type === "turn_end") turn.conclude();
          if (event.type === "assistant_text") fragment += event.delta;
          if (event.type === "tool_start") fragment = "";
          notifications.event(event);
          if (!onEvent || eventWarning) return;
          try {
            onEvent(event, origin);
          } catch {
            eventWarning = "事件处理失败，本轮已停止通知。请查看会话记录。";
          }
        },
        maxSteps: tools.size ? undefined : 1,
        ...(history?.summary || this.options.contextTokens || history?.messages.length
          ? { contextTokens: compression.contextTokens, compress: compression.compress } : {}),
      });
    } catch (error) {
      failure = error instanceof Error ? error : requestError(error);
    }
    // 唯一结算点。循环可能没有 turn_end，失败回调与结果不得各提交一次。
    turn.conclude();
    const full = (result?.messages ?? completed).filter(message => message.role !== "system");
    const last = full.at(-1);
    const stopped = signal.aborted;
    const status = stopped ? "cancelled" : result?.stopReason === "max_steps" ? "limit" :
      result?.stopReason === "stop" && last?.role === "assistant" ? "completed" : "failed";
    notifications.conclude(status);
    if (status !== "completed") {
      failure = stopped ? interrupted(turn.id) : failure ??
        new Error(status === "limit" ? "已达到本轮步数上限，请确认后继续。" : "模型未能完成回答。请检查模型服务状态。");
    }
    const start = history?.messages.length ?? 0;
    const display = displayTurn(full, start, turn.id, status, last?.role === "assistant" ? "" : fragment);
    // 独占接口保留旧调用者对拒绝的约定。普通提交和轮内补充统一提交已取用输入。
    const direct = exclusive && display.supplements.length === 0;
    if (direct && failure && !result?.toolCallCount) throw failure;
    const answer = last?.role === "assistant" ? last : undefined;
    if (!failure && deniedDevelopment && answer && !answer.content.includes("打开项目")) {
      answer.content += "\n\n" + openProject;
    }
    const save = await this.save(writer, {
      model, messages: full, ...compression.updated(),
      displayTurns: direct && status === "completed" && !display.steps.length ? history?.displayTurns
        : [...(history?.displayTurns ?? []), display],
      usage: notifications.total,
    });
    if (this.extensions?.noticeFailed) eventWarning ??= "扩展提示未能送达，请检查 onNotice。";
    if (failure) throw Object.assign(failure, { turnId: turn.id, save });
    return { sessionId: writer.id, model, content: answer!.content, save, ...(eventWarning && { eventWarning }) };
  }
}
