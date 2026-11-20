// Minimal test runner for the files ported from namuyan/mpurse.
// This file is NOT a verbatim copy: the original test/extension/harness.js
// also loads Mpurse's TypeScript sources and bitcore-lib, which are not part
// of this repository. Only test(), run() and electrum1Words() are kept; the
// word list is read from ./external/mnemonic.js (MIT, see LICENSE-mpurse).
const fs = require('fs');
const path = require('path');

// The Electrum 1 word list, read without running any other code of Mpurse.
function electrum1Words() {
  const file = path.join(__dirname, 'external/mnemonic.js');
  const m = { exports: {} };
  new Function('module', 'exports', 'define', fs.readFileSync(file, 'utf8')).call(
    m.exports,
    m,
    m.exports,
    undefined
  );
  return m.exports.Mnemonic.words;
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

async function run() {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log('ok   ' + t.name);
    } catch (e) {
      failed++;
      console.log('FAIL ' + t.name);
      console.log('     ' + String((e && e.stack) || e).replace(/\n/g, '\n     '));
    }
  }
  console.log(`\n${tests.length - failed} passed, ${failed} failed`);
  return failed;
}

module.exports = { test, run, electrum1Words };
