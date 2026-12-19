// How long the bridge waits for the plugin, and what it says when it stops waiting.
//
// The plugin sends { type: "progress", requestId, activity } every few seconds while a
// request runs. A request only times out after timeoutMs without any word from the
// plugin, or after the hard cap (maxWaitMs) in total.

export type PluginActivity = {
  stage?: string;
  command?: string;
  pageId?: string;
  pageName?: string;
  nodeId?: string;
  attempt?: number;
};

export type ProgressMessage = {
  type: "progress";
  requestId?: string;
  command?: string;
  elapsedMs?: number;
  activity?: PluginActivity | null;
};

export type LastError = {
  at: string;
  command: string;
  kind: "timeout" | "plugin_error" | "disconnected";
  message: string;
};

const DEFAULT_MAX_WAIT_MS = 10 * 60 * 1000;

function envMs(name: string) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Wait for one tool call: the tool's own timeout, raised by OPEN_FIGMA_MCP_TIMEOUT_MS. */
export function effectiveTimeoutMs(toolTimeoutMs: number | undefined) {
  return Math.max(toolTimeoutMs || 30000, envMs("OPEN_FIGMA_MCP_TIMEOUT_MS") ?? 0);
}

export function maxWaitMs(timeoutMs: number) {
  return Math.max(envMs("OPEN_FIGMA_MCP_MAX_WAIT_MS") ?? DEFAULT_MAX_WAIT_MS, timeoutMs);
}

export function describeActivity(activity: PluginActivity | null | undefined) {
  if (!activity?.stage) return "";
  const page = activity.pageId ? ` page "${activity.pageName ?? "?"}" (${activity.pageId})` : "";
  const node = activity.nodeId ? ` node ${activity.nodeId}` : "";
  const attempt = activity.attempt && activity.attempt > 1 ? `, attempt ${activity.attempt}` : "";
  return `${activity.stage}${page}${node}${attempt}`;
}

export function timeoutMessage(command: string, waitedMs: number, silentMs: number, last: ProgressMessage | null, capped: boolean) {
  const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;
  const doing = describeActivity(last?.activity);
  if (capped) {
    return `Gave up on ${command} after ${seconds(waitedMs)} (the most the bridge waits; OPEN_FIGMA_MCP_MAX_WAIT_MS). The plugin was still working${doing ? `: ${doing}` : ""}. Narrow the request (a nodeId, pageIds or a smaller limit) and retry.`;
  }
  if (last) {
    return `The Figma plugin stopped reporting progress on ${command}: nothing for ${seconds(silentMs)} (${seconds(waitedMs)} in total). Last activity: ${doing || "running"}. The plugin may be stuck on a very large page; open that page in Figma and retry.`;
  }
  return `Timed out waiting ${seconds(waitedMs)} for the Figma plugin to answer ${command}. The plugin is connected but sent nothing back. It may be busy with a large page or document (an older plugin build sends no progress); open the page in Figma, reload the plugin, or set OPEN_FIGMA_MCP_TIMEOUT_MS higher.`;
}

/**
 * A timer that fires after timeoutMs of silence; touch() restarts it. It also fires once
 * maxWaitMs has passed in total, whatever the progress.
 */
export class Deadline {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly startedAt = Date.now();
  private lastTouch = Date.now();
  last: ProgressMessage | null = null;

  constructor(
    readonly timeoutMs: number,
    private readonly onTimeout: (message: string) => void,
    private readonly command: string,
    private readonly maxMs = maxWaitMs(timeoutMs)
  ) {
    this.arm();
  }

  touch(progress: ProgressMessage) {
    this.last = progress;
    this.lastTouch = Date.now();
    this.arm();
  }

  clear() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private arm() {
    this.clear();
    const elapsed = Date.now() - this.startedAt;
    const untilCap = this.maxMs - elapsed;
    const capped = untilCap <= this.timeoutMs;
    this.timer = setTimeout(() => {
      this.timer = null;
      const now = Date.now();
      this.onTimeout(timeoutMessage(this.command, now - this.startedAt, now - this.lastTouch, this.last, capped));
    }, Math.max(0, Math.min(this.timeoutMs, untilCap)));
  }
}
