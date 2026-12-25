// How fast-check behaves under Stryker (stryker.vitest.config.mjs). Instrumented code is many times slower,
// so each property gets a time budget and then stops drawing new cases; the fixed seed keeps the cases the
// same from run to run. Normal test runs don't load this file.
import * as fc from 'fast-check';

fc.configureGlobal({ seed: 20261225 });
fc.installGlobalPlugin(fc.interruptAfterTimeLimit(2_000));
