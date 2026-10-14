#!/usr/bin/env node
// Shim so `vault` works after `npm link` (Node 24 runs the TypeScript directly).
import "../src/cli/llacer.ts";
