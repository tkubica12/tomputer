#!/usr/bin/env node
const { setDefaultAutoSelectFamilyAttemptTimeout } = require("node:net");
const { trustSystem } = require("../app/certificates");

// Connect like the app does, also on a slow line and behind an antivirus or a
// company network that checks secure connections.
setDefaultAutoSelectFamilyAttemptTimeout(1000);
trustSystem();

// tomputer: the upstream CLI has its own provider selection outside Electron.
console.error(
  "Use Tomputer on Windows with Microsoft Foundry. The upstream CLI is disabled.",
);
process.exitCode = 1;
