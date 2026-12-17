// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import App from './App';

vi.mock('./components/Week', () => ({ Week: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('keeps simultaneous approval requests visible in order and ignores replayed requests', async () => {
    let emit: (requestId: string, command: string) => void = () => {};
    vi.stubGlobal('EventSource', class {
        onmessage?: (message: { data: string }) => void;
        constructor() {
            emit = (requestId, command) => this.onmessage?.({
                data: JSON.stringify({ type: 'interception_requested', requestId, command, timestamp: new Date().toISOString() }),
            });
        }
        close() {}
    });
    const fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
    vi.stubGlobal('fetch', fetch);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const dialog = () => container.querySelector('[role="dialog"]');
    const click = (label: string) => Array.from(dialog()!.querySelectorAll('button')).find(b => b.textContent === label)!.click();
    try {
        await act(async () => { root.render(<App />); });
        act(() => {
            emit('first', 'npm test');
            emit('second', 'git status');
        });
        expect(dialog()?.textContent).toContain('npm test');
        await act(async () => click('Allow'));
        expect(fetch).toHaveBeenCalledWith('/api/arbitrate', expect.objectContaining({
            body: JSON.stringify({ requestId: 'first', decision: 'approve', command: 'npm test' }),
        }));
        expect(dialog()?.textContent).toContain('git status');
        act(() => emit('first', 'npm test'));
        act(() => click('Close'));
        expect(dialog()).toBeNull();
    } finally {
        act(() => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
    }
});
