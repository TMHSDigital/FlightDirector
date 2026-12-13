// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary';
import { render } from './testDom';

function Broken(): never {
  throw new Error('cannot read flights');
}

describe('ErrorBoundary (#463)', () => {
  it('shows what failed and Reload instead of a blank window', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { host } = render(
        <ErrorBoundary>
          <Broken />
        </ErrorBoundary>,
      );
      const alert = host.querySelector('[role="alert"]');
      expect(alert?.querySelector('h1')?.textContent).toBe('This window could not be drawn');
      expect(alert?.textContent).toContain('cannot read flights');
      expect(alert?.textContent).toContain('Your flights keep running');
      expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Reload']);
    } finally {
      quiet.mockRestore();
    }
  });

  it('draws its children when nothing fails', () => {
    const { host } = render(
      <ErrorBoundary>
        <p>board</p>
      </ErrorBoundary>,
    );
    expect(host.textContent).toBe('board');
  });
});
