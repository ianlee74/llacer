// Which llacer tools an MCP server exposes. Tool names are bare (`create_entry`), without
// Claude Code's `mcp__llacer__` prefix.

export interface ToolPolicy {
  /** Only these tools. Omitted: every tool. */
  allow?: readonly string[];
  /** Never these tools, even if allowed. */
  deny?: readonly string[];
  /** create_entry always encrypts, whatever the model passes. */
  alwaysPrivate?: boolean;
}

export function permits(policy: ToolPolicy, tool: string): boolean {
  if (policy.allow && !policy.allow.includes(tool)) return false;
  return !policy.deny?.includes(tool);
}
