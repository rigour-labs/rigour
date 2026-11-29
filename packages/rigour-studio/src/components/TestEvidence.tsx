import React from 'react';

export interface TestReview { head: string; base: string; lines: string[]; independent: boolean; at: string }

export function TestEvidence({ review }: { review: TestReview }) {
    return <details className="st-card">
        <summary>Last compared at <code>{review.head.slice(0, 9)}</code> · {review.lines.length ? 'View evidence' : 'No changes reported'}</summary>
        <p>{review.independent ? 'Independent review' : 'Local review'} · {new Date(review.at).toLocaleString()} · <code>{review.base.slice(0, 9)} → {review.head.slice(0, 9)}</code></p>
        {review.lines.length > 0 && <ul>{review.lines.map((line, i) => <li key={i}>{line}</li>)}</ul>}
    </details>;
}
