import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TestEvidence } from './TestEvidence';

it('shows the revision in the collapsed label and renders the recorded evidence as text', () => {
    const html = renderToStaticMarkup(<TestEvidence review={{ at: '2026-01-01', head: '123456789abc', base: 'abcdef', independent: false, lines: ['<test> focused'] }} />);
    expect(html).toContain('123456789');
    expect(html).toContain('&lt;test&gt; focused');
    expect(html).toContain('Local review');
});
