import { beforeEach, expect } from 'vitest';

beforeEach(({ task }) => {
  for (let suite = task.suite; suite; suite = suite.suite) {
    if (suite.name.startsWith('req.')) {
      expect.hasAssertions();
      break;
    }
  }
});

// jsdom ships no Web Animations API: Headless UI otherwise installs its own
// Element.prototype.getAnimations polyfill at import time and warns on every test
// that renders a transition-capable component. Pre-installing a stub keeps the API
// present so the library takes its normal path without warning. Node-environment
// files have no Element — the guard keeps this setup a no-op there.
if (typeof Element !== 'undefined' && typeof Element.prototype.getAnimations !== 'function') {
  Object.defineProperty(Element.prototype, 'getAnimations', {
    value: () => [],
    configurable: true,
    writable: true,
  });
}

if (typeof Element !== 'undefined') {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
}
