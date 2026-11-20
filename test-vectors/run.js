// Runs reference.test.js (the independent implementation checked against
// published BIP32/BIP39 vectors and the fixed vectors).  Needs no packages.
//   node test-vectors/run.js
const { run } = require('./harness');
require('./reference.test');
run().then(failed => {
  process.exitCode = failed ? 1 : 0;
});
