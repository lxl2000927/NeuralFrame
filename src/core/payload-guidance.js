'use strict';

// #220: "No payload found - run \"npm run payload\" in app/" is a build
// instruction, and it was reaching people who installed the app and have no
// npm. Worse, it named the wrong cause: the reports that followed were
// antivirus taking files out of the app's own folder, and a portable copy
// whose self-extraction into %TEMP% never finished - Mr-Fulgore found that one
// by running as administrator and watching it work.
//
// Kept apart from main.js so the wording is testable without Electron.
//
// The shape of this - a separate module, a packaged/from-source split, and a
// test over the wording - is BillyMRX1's, from PR #226. What is added here is
// the portable case, which #220 turned up afterwards: running as administrator
// fixed it, which rules out quarantine and points at the self-extraction.
const path = require('node:path');

function missingPayload({ packaged, resourcesPath, appRoot, portable = false }) {
  const directory = path.join(packaged ? resourcesPath : appRoot, 'payload');
  if (!packaged) {
    return {
      code: 'errPayloadMissing',
      message: `The payload is missing or incomplete at ${directory}. Run "npm run payload" from the project directory.`
    };
  }
  const cause = portable
    ? 'Close NeuralFrame and run the portable executable again to extract a fresh copy. If extraction keeps failing, use the installer instead.'
    : `Your antivirus has most likely quarantined them - parts of the payload are unsigned native DLLs. Check its quarantine and restore them, exclude the app's folder, then install the app again.`;
  return {
    code: 'errPayloadMissing',
    message: `The files this app installs into games are missing from ${directory}. ${cause} No game files were changed.`
  };
}

module.exports = { missingPayload };
