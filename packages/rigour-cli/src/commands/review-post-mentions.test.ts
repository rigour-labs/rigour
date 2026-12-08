import { describe, expect, it } from 'vitest';
import { commentBody, type ReportFinding } from './review-post.js';
import { withoutMentions } from './review-post-mentions.js';

const ZWJ = '‍';
const finding = (message: string, suggestion?: string): ReportFinding => ({
    id: 'f1', gate: 'deep-review', severity: 'high', provenance: 'deep', message, file: 'src/a.ts', line: 3, ...(suggestion ? { suggestion } : {}),
});

describe('model text in a pull request comment', () => {
    it('never notifies anyone a finding names: a zero-width joiner after each @ outside code', () => {
        const body = commentBody(finding('Ask @reviewer-a and @acme/security before merging.', 'Ping @dev-a, then **fix** it.'));
        expect(body).not.toMatch(/@[A-Za-z0-9]/);
        expect(body).toContain(`Ask @${ZWJ}reviewer-a and @${ZWJ}acme/security before merging.`);
        expect(body).toContain(`**Fix:** Ping @${ZWJ}dev-a, then **fix** it.`);
    });

    it('leaves code spans and fenced blocks exactly as written', () => {
        expect(withoutMentions('Use `@Injectable()` here, not @dev-a.')).toBe(`Use \`@Injectable()\` here, not @${ZWJ}dev-a.`);
        expect(withoutMentions('``a ` @b``, then @c')).toBe(`\`\`a \` @b\`\`, then @${ZWJ}c`);
        const fenced = '@a\n```ts\n@Component({})\nclass A {}\n```\n~~~\n@x\n~~~\n@b';
        expect(withoutMentions(fenced)).toBe(`@${ZWJ}a\n\`\`\`ts\n@Component({})\nclass A {}\n\`\`\`\n~~~\n@x\n~~~\n@${ZWJ}b`);
    });

    it('treats an unclosed backtick as text, as GitHub does, so a mention after it is still neutralised', () => {
        expect(withoutMentions('a ` @dev-a')).toBe(`a \` @${ZWJ}dev-a`);
    });

    it('changes nothing else: markdown, a bare @, an @ before punctuation', () => {
        const text = '**Bold** _it_ [link](https://example.com) @ alone, @. and @-';
        expect(withoutMentions(text)).toBe(text);
    });
});
