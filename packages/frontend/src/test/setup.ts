import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// jsdom does not implement layout APIs used for focus/scroll management.
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => undefined;
}
if (!window.scrollTo || String(window.scrollTo).includes('not implemented')) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
}

// Vitest globals are off, so Testing Library cannot register its own cleanup.
afterEach(() => cleanup());
