import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { editYaml } from './yaml-edit.js';

const FILE = `# Our Rigour
version: 1
gates:
    max_file_lines: 400   # agreed in March
    ignore: [ 'a/**',  "b/**" ]
    reviewers:
        - pat

# How written rules count
rules:
    'agents-md-1':   stop
    'a very long rule id, longer than the eighty characters a YAML library would fold a line at': warn

ignore:
- dist/**
`;
/** The lines that are not in both, as a person's diff shows them. */
const diff = (before: string, after: string) => {
    const [a, b] = [before.split('\n'), after.split('\n')];
    return { gone: a.filter(line => !b.includes(line)), added: b.filter(line => !a.includes(line)) };
};

describe('one setting changed in a file people keep', () => {
    it.each(['\n', '\r\n'])('changes its own line and no other, with line ends as they are (%j)', newline => {
        const file = FILE.replaceAll('\n', newline);
        const end = newline === '\r\n' ? '\r' : '';
        expect(diff(file, editYaml(file, ['rules', 'agents-md-1'], 'warn'))).toEqual({ gone: [`    'agents-md-1':   stop${end}`], added: [`    'agents-md-1':   warn${end}`] });
        expect(diff(file, editYaml(file, ['rules', 'new-rule'], 'off'))).toEqual({ gone: [], added: [`    new-rule: off${end}`] });
        expect(diff(file, editYaml(file, ['rules', 'agents-md-1'], null))).toEqual({ gone: [`    'agents-md-1':   stop${end}`], added: [] });
        expect(diff(file, editYaml(file, ['review', 'reviewer', 'mode'], 'full'))).toEqual({ gone: [], added: [`review:${end}`, `    reviewer:${end}`, `        mode: full${end}`] });
        expect(diff(file, editYaml(file, ['rules', 'agents-md-1'], { mode: 'warn', rule: 'Never use `any`.' }))).toEqual({ gone: [`    'agents-md-1':   stop${end}`], added: [`    agents-md-1:${end}`, `        mode: warn${end}`, `        rule: Never use \`any\`.${end}`] });
        expect(diff(file, editYaml(file, ['gates', 'enabled'], true))).toEqual({ gone: [], added: [`    enabled: true${end}`] });
    });

    it('says what was asked whatever the file looks like', () => {
        const cases = ['', '# only a comment\n', 'rules: {}\n', 'rules: { a: stop }\n', 'rules:\n  a: stop', 'rules:\n', 'rules:\n  a: stop\n  b: |\n    text\n\nlast: 1\n', '---\nrules:\n  a: stop\n...\n', 'rules:\n  # none yet\nversion: 1\n'];
        for (const file of cases) for (const value of ['warn', null, 'it\'s: "odd" #1']) for (const name of ['a', 'z']) {
            const before = YAML.parse(file) as { rules?: Record<string, unknown> } | null;
            const rules = { ...before?.rules, [name]: value };
            if (value === null) delete rules[name];
            const after = YAML.parse(editYaml(file, ['rules', name], value)) as { rules?: Record<string, unknown> } | null;
            expect({ ...after, rules: after?.rules ?? {} }, `${JSON.stringify(file)} ${name}=${value}`).toEqual({ ...before, rules });
        }
    });
});
