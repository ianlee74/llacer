#!/usr/bin/env node
// Shim so `brain` works after `npm link` (Node 24 runs the TypeScript directly).
import "../src/cli/brain.ts";
