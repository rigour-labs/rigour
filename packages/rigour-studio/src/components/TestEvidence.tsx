import React from 'react';

export interface TestReview { summary?: string; head: string; base: string; lines: string[]; independent: boolean; at: string }

export function TestEvidence({ review }: { review: TestReview }) {
    return <details className="st-card">
        <summary>{review.summary ?? (review.lines.length ? 'View test changes' : 'No changes reported')} · compared at <code>{review.head.slice(0, 9)}</code></summary>
        <p>{review.independent ? 'Independent review' : 'Local review'} · {new Date(review.at).toLocaleString()} · <code>{review.base.slice(0, 9)} → {review.head.slice(0, 9)}</code></p>
        {review.lines.length > 0 && <ul>{review.lines.map((line, i) => <li key={i}>{line}</li>)}</ul>}
    </details>;
}
