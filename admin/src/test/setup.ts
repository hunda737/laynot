import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';

// afterEach is the global from `globals: true`. Importing it from 'vitest' here can load a second copy.
afterEach(() => {
  cleanup();
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
});
