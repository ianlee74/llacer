#!/usr/bin/env node
// llacer MCP server (stdio), for Claude Desktop and Claude Code. The tools live in tools.ts.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { BrainSet } from "../core/brains.ts";
import { readRegistry } from "../core/app-config.ts";
import { onStop } from "../core/shutdown.ts";
import { createMcpServer } from "./tools.ts";

// --vault <path> wins over $LLACER_VAULT and the registered brains (and keeps llacer to that one).
const vaultArg = process.argv.includes("--vault") ? process.argv[process.argv.indexOf("--vault") + 1] : undefined;
const brains = BrainSet.resolve({ vaultArg });
if (vaultArg && readRegistry().brains.length > 1) {
  console.error(`llacer: --vault limits this server to one brain, but ${readRegistry().brains.length} are registered. Remove --vault from the MCP config to use them all.`);
}

// The client stops us by closing stdin (or with a signal): close the indexes before exiting.
onStop(() => {
  brains.close();
  process.exit(0);
}, { stdin: true });

await createMcpServer(brains.default().vault).connect(new StdioServerTransport());
