// V3-2-7：TUI 主题。为什么要单独一层：
// - 渲染组件（HistoryItem / App / 新 markdown 渲染）不该各自读环境变量，否则
//   "禁色是否生效"要追到每个组件里；入口解析一次、向下传 token 才能保证一致；
// - plain 不只是"把颜色设成 undefined"，dimColor 也是 ANSI 序列，必须一起关掉，
//   这样 testing 里"输出不含 \u001b["的断言才是真的。
//
// 优先级：`MEWCODE_THEME=plain`（显式）> `NO_COLOR`（存在即禁色，值不参与判断）
// > `MEWCODE_THEME=default` / 未设置（默认带色）。未知取值按 default 处理，
// 不报错：主题是外观选项，坏值不该阻止启动。

export type ThemeMode = "default" | "plain";

/** 渲染层用到的颜色/强调 token；plain 时颜色全为 undefined、dim 为 false。 */
export interface Theme {
  readonly mode: ThemeMode;
  readonly accent: string | undefined;
  readonly heading: string | undefined;
  readonly code: string | undefined;
  readonly quote: string | undefined;
  readonly tool: string | undefined;
  readonly error: string | undefined;
  readonly success: string | undefined;
  readonly warning: string | undefined;
  /** 是否允许 dimColor（plain 下必须为 false：它也会产生 ANSI）。 */
  readonly dim: boolean;
}

export const DEFAULT_THEME: Theme = createTheme("default");
export const PLAIN_THEME: Theme = createTheme("plain");

export function createTheme(mode: ThemeMode): Theme {
  if (mode === "plain") {
    return {
      mode,
      accent: undefined,
      heading: undefined,
      code: undefined,
      quote: undefined,
      tool: undefined,
      error: undefined,
      success: undefined,
      warning: undefined,
      dim: false,
    };
  }

  return {
    mode,
    accent: "cyan",
    heading: "magenta",
    code: "cyan",
    quote: "gray",
    tool: "green",
    error: "red",
    success: "green",
    warning: "yellow",
    dim: true,
  };
}

/** 从环境变量解析主题：`MEWCODE_THEME` 非法值回默认，不抛错。 */
export function resolveThemeMode(env: Readonly<Record<string, string | undefined>>): ThemeMode {
  const raw = env["MEWCODE_THEME"]?.trim().toLowerCase();
  if (raw === "plain") {
    return "plain";
  }

  // NO_COLOR 的约定是"存在即禁色"，连空字符串也算（见 no-color.org）。
  if (env["NO_COLOR"] !== undefined) {
    return "plain";
  }

  return "default";
}
