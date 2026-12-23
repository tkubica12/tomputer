#!/usr/bin/env node
// tomputer: the upstream CLI has its own provider selection outside Electron.
console.error(
  "Use Tomputer on Windows with Microsoft Foundry. The upstream CLI is disabled.",
);
process.exitCode = 1;
