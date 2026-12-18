'use strict';

// Both the native and Proton installers are headless. Retain the diagnostic
// tail without buffering an unlimited stream or keeping a completed run alive.
module.exports = function waitForSetup(child) {
  return new Promise(resolve => {
    let output = '';
    const append = data => { output = (output + data.toString()).slice(-65536); };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    const timeout = setTimeout(() => { try { child.kill(); } catch {} }, 120000);
    function finish(code, message) {
      clearTimeout(timeout);
      child.stdout.off('data', append);
      child.stderr.off('data', append);
      resolve({code, output:message});
    }
    child.once('error', error => finish(-1, error.message));
    child.once('close', code => finish(code, output.trim()));
  });
};
