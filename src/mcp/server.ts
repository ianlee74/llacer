#!/usr/bin/env node
// llacer MCP server (stdio), for Claude Desktop and Claude Code. The tools live in tools.ts.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Vault, defaultVaultPath } from "../core/vault.ts";
import { onStop } from "../core/shutdown.ts";
import { createMcpServer } from "./tools.ts";

// --vault <path> wins over $LLACER_VAULT and the saved default.
const vaultArg = process.argv.includes("--vault") ? process.argv[process.argv.indexOf("--vault") + 1] : undefined;
const vault = new Vault(vaultArg || defaultVaultPath());

// The client stops us by closing stdin (or with a signal): close the index before exiting.
onStop(() => {
  vault.close();
  process.exit(0);
}, { stdin: true });

await createMcpServer(vault).connect(new StdioServerTransport());
