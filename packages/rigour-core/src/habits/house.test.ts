import { afterEach, describe, expect, it } from 'vitest';
import { codeHabits } from './code-habits.js';
import { many, removeTeamRepos, teamRepo } from './fixtures/team-repo.js';

afterEach(removeTeamRepos);

/** Twenty-four files that each hold `code`. */
const users = (code: string, folder = 'src/features', count = 24) => many(count, word => [`${folder}/${word}.ts`, `${code}\n`]);
const house = (files: Record<string, string>) => codeHabits(teamRepo(files)).filter(h => h.about.startsWith('own-'));
const HTTP = "import axios from 'axios';\n\nexport const http = axios.create({ timeout: 1000 });\n";

describe("the project's own way to something", () => {
    it('a client of its own over a package, with who goes direct', () => {
        const files = { 'src/lib/http.ts': HTTP, ...users("import { http } from '../lib/http';\nexport const load = () => http.get('/');"), 'src/legacy/old.ts': "import axios from 'axios';\nexport const old = () => axios.get('/');\n" };
        expect(house(files)).toMatchObject([{
            key: 'code:own-axios=src/lib/http.ts@.',
            text: "Import `http` from `src/lib/http.ts`, the project's own, instead of the `axios` package.",
            question: '24 of 25 files that need one or the other import `http` from `src/lib/http.ts` instead of the `axios` package. Is that how your team wants it?',
            evidence: { follows: 24, of: 25, exceptions: ['src/legacy/old.ts'] },
        }]);
        expect(house({ ...files, ...many(6, word => [`src/features/direct${word}.ts`, "import axios from 'axios';\nexport const x = () => axios.get('/');\n"]) })).toEqual([]);
    });

    it('a file that uses another of its own modules for it is no exception, in the count or by name; many of them are another way of working', () => {
        const direct = { 'src/legacy/old.ts': "import axios from 'axios';\nexport const old = () => axios.get('/');\n" };
        const files = (others: number) => ({
            'src/lib/http.ts': HTTP, 'src/queue/client.ts': HTTP.replace('http', 'queueClient'), ...direct,
            ...users("import { http } from '../lib/http';\nexport const load = () => http.get('/');", 'src/features', 40),
            ...users("import { queueClient } from '../queue/client';\nexport const send = () => queueClient.get('/');", 'src/jobs', others),
        });
        expect(house(files(18)).map(h => h.scope)).toEqual(['src/features/**/*.{ts,tsx,js,jsx}']); // two ways in the repository, one in this folder
        const [habit] = house({ ...files(18), ...users("import { http } from '../lib/http';\nexport const load = () => http.get('/');", 'src/features', 90), ...users("import { http } from '../lib/http';\nexport const more = () => http.get('/');", 'src/pages', 100) });
        expect(habit).toMatchObject({ scope: '**/*.{ts,tsx,js,jsx}', evidence: { follows: 190, of: 191, exceptions: ['src/legacy/old.ts'] } });
    });

    it('is found through a workspace package, an index file and a path alias, and named as most files import it', () => {
        const hook = "import { useTranslation } from 'react-i18next';\nexport function useLocale() {\n    return useTranslation();\n}\n";
        expect(house({
            'packages/i18n/package.json': '{"name":"@acme/i18n"}', 'packages/i18n/src/index.ts': "export * from './use-locale';\n", 'packages/i18n/src/use-locale.ts': hook,
            ...users("import { useLocale } from '@acme/i18n';\nexport const t = useLocale;", 'apps/web'),
        }).map(h => h.text)).toEqual(["Import `useLocale` from `@acme/i18n`, the project's own, instead of `useTranslation` from `react-i18next`."]);
        expect(house({
            'tsconfig.json': '{ // paths\n "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }', 'src/lib/http.ts': HTTP,
            ...users("import { http } from '@/lib/http';\nexport const load = http.get;"),
        }).map(h => h.text)).toEqual(["Import `http` from `@/lib/http`, the project's own, instead of the `axios` package."]);
    });

    it('a logger over console, whatever package it is built on, unless a linter says so already', () => {
        const files = { 'src/lib/logger.ts': "import pino from 'pino';\nexport const logger = pino();\n", ...users("import { logger } from '../lib/logger';\nexport const log = () => logger.info('x');") };
        expect(house(files).map(h => h.text)).toEqual(["Import `logger` from `src/lib/logger.ts`, the project's own, instead of `console`."]);
        expect(house({ ...files, 'eslint.config.js': "export default [{ rules: { 'no-console': 'error' } }];\n" }).map(h => h.text)).toEqual(["Import `logger` from `src/lib/logger.ts`, the project's own, instead of the `pino` package."]);
        expect(house({ ...files, 'AGENTS.md': '- Log through `logger` from `src/lib/logger.ts`, never `console`.\n' })).toEqual([]);
    });

    it('settings read in one module, over process.env', () => {
        const files = { 'src/env.ts': 'export const env = { url: process.env.URL };\n', ...users("import { env } from '../env';\nexport const url = env.url;") };
        expect(house(files).map(h => h.text)).toEqual(["Import `env` from `src/env.ts`, the project's own, instead of `process.env`."]);
    });

    it('a design system over one family of packages is one question', () => {
        const parts = ['Dialog', 'Select', 'Switch'];
        const own = Object.fromEntries(parts.map(p => [`src/ui/${p}.tsx`, `import * as Primitive from '@radix-ui/react-${p.toLowerCase()}';\nexport function ${p}() {\n    return <Primitive.Root />;\n}\n`]));
        const used = users(parts.map(p => `import { ${p} } from '../ui/${p}';`).join('\n') + `\nexport const all = [${parts.join(', ')}];`);
        expect(house({ ...own, ...used })).toMatchObject([{
            key: 'code:own-@radix-ui=src/ui@.',
            text: "Import `Dialog`, `Select`, `Switch` and the like from `src/ui`, the project's own, instead of the `@radix-ui` packages they are built on.",
            evidence: { follows: 24, of: 24 },
        }]);
    });

    it('a wrapper around a whole package is passed over by every import of one of its names', () => {
        const own = { 'src/ui/Dialog.tsx': "import * as Primitive from '@radix-ui/react-dialog';\nexport function Dialog() {\n    return <Primitive.Root />;\n}\n" };
        const past = Object.fromEntries(Object.entries(users("import { Root } from '@radix-ui/react-dialog';\nexport const all = Root;")).map(([file, text]) => [file.replace('.ts', 'Direct.ts'), text]));
        const through = users("import { Dialog } from '../ui/Dialog';\nexport const all = Dialog;");
        expect(house({ ...own, ...through })).toHaveLength(1);
        expect(house({ ...own, ...through, ...past })).toEqual([]);
    });

    it('names the part of a package it is in place of, or the whole package where that is closer', () => {
        const wrap = (name: string, used: string, from: string) => ({ [`src/lib/${name}.ts`]: `import { ${used} } from '${from}';\nexport function ${name}(...args: any[]) {\n    return ${used}(...args);\n}\n`, ...users(`import { ${name} } from '../lib/${name}';\nexport const x = ${name};`) });
        const instead = (files: Record<string, string>) => house(files).map(h => h.text.split('instead of ')[1]);
        expect(instead(wrap('showToast', 'toast', 'sonner'))).toEqual(['`toast` from `sonner`.']);
        expect(instead(wrap('rateLimiter', 'RateLimiterRes', 'rate-limiter-flexible'))).toEqual(['the `rate-limiter-flexible` package.']);
        expect(instead(wrap('shortDate', 'format', 'date-fns'))).toEqual(['the `date-fns` package.']);
    });

    it('is not a store, a schema or a service that only uses a package', () => {
        expect(house({
            'src/store.ts': "import { create } from 'zustand';\nexport const useCartStore = create(() => ({}));\n",
            'src/schema.ts': "import { z } from 'zod';\nexport const orderSchema = z.object({});\n",
            'src/orders.ts': `import { nanoid } from 'nanoid';\nimport { db } from './db';\nexport function createOrder() {\n${"    db.insert('order');\n".repeat(20)}    return nanoid();\n}\n`,
            'src/editorHelper.ts': `import { EditorState } from 'editor-state';\nexport class EditorHelper {\n${"    static read(state: unknown) { return EditorState.fromJSON(state); }\n".repeat(14)}}\n`,
            'src/db.ts': 'export const db = { insert(_: string) {} };\n',
            ...users("import { useCartStore } from '../store';\nimport { orderSchema } from '../schema';\nimport { createOrder } from '../orders';\nimport { EditorHelper } from '../editorHelper';\nexport const all = [useCartStore, orderSchema, createOrder, EditorHelper];"),
        })).toEqual([]);
    });
});
