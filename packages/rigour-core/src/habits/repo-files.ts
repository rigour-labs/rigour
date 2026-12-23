/**
 * The files a team's habits are read from: the ones git has committed (an agent's unfinished file is no habit), without
 * tests, generated code, other people's code, documentation, examples and database migrations. Tests come back apart:
 * how a team writes them is a habit too.
 */
import fs from 'fs';
import path from 'path';
import { filesAtCommit } from '../gates/logic-drift-git-base.js';
import { isGeneratedSource } from '../review/generated-files.js';
import { isTestFile } from '../review/test-files.js';
import { VENDORED } from '../review-learning/repo-rules.js';

const CODE = /\.(?:[cm]?[jt]sx?|py|go|rb|php|java)$/;
/** Built, shown to a reader, or run once: none of it is how the team writes its product. */
const NOT_THE_PRODUCT = /(^|\/)(dist|build|out|coverage|\.next|public|static|docs?|docs_src|documentation|website|examples?|demos?|samples?|playgrounds?|benchmarks?|fixtures?|__fixtures__|__snapshots__|testdata|templates?|template-[\w-]+|stubs?|generators?|migrations?|migrate|scripts?|tooling|storybook|\.[\w-]+)\/|\.d\.[cm]?ts$|\.stories\.[jt]sx?$/;
const TEST_NAME = /_test\.(?:go|py|rb)$|(?:^|\/)test_[^/]*\.py$|_spec\.rb$|(?:^|\/)conftest\.py$|Tests?\.(?:php|java)$|(?:^|\/)(?:spec|specs|test-?utils?|testing|test-?helpers?|test-?setup)\/|[.-](?:e2e-spec|integration-test|integration|cy)\.[cm]?[jt]sx?$/;
/** A file longer than this is data or a bundle. */
const MAX_BYTES = 300_000;
/** The most files read of one repository: past this, every nth one, so the reading stays quick and always the same. */
const MAX_FILES = 12_000;

export interface SourceFile {
    file: string;
    text: string;
}

export interface RepoFiles {
    /** Every committed path, for finding what a file sits beside. */
    all: string[];
    code: string[];
    tests: string[];
}

const isTest = (file: string): boolean => isTestFile(file) || TEST_NAME.test(file);
/** A Java path says so only above its sources: below them, `samples` is a package. */
const aside = (file: string): boolean => NOT_THE_PRODUCT.test(file.replace(/(\/java\/).*\//, '$1'));
/** Whether a path is the product's own code: no test, example, document or tool. */
export const partOfTheProduct = (file: string): boolean => !isTest(file) && !aside(file);

export function repoFiles(cwd: string): RepoFiles {
    const all = filesAtCommit(cwd, 'HEAD');
    const candidates = all.filter(file => CODE.test(file) && !VENDORED.test(file));
    return {
        all,
        code: sampled(candidates.filter(partOfTheProduct).sort()),
        tests: sampled(candidates.filter(file => isTest(file) && !aside(file)).sort()),
    };
}

function sampled(files: string[]): string[] {
    const step = Math.ceil(files.length / MAX_FILES);
    return step > 1 ? files.filter((_, i) => i % step === 0) : files;
}

/** A file's text; undefined for a link, a file gone from the disk, one a tool wrote or one too long to be code. */
export function readSource(cwd: string, file: string): SourceFile | undefined {
    try {
        const target = path.join(cwd, file);
        const stat = fs.lstatSync(target);
        if (!stat.isFile() || stat.size > MAX_BYTES) return undefined;
        const text = fs.readFileSync(target, 'utf8').replace(/\r\n/g, '\n');
        return isGeneratedSource(file, text) ? undefined : { file, text };
    } catch {
        return undefined;
    }
}

export const extensionOf = (file: string): string => path.posix.extname(file).slice(1);
export const isJs = (file: string): boolean => /\.[cm]?[jt]sx?$/.test(file);

/**
 * The code without its comments, so an example in one is never read as the code itself. A block comment is one only
 * where it opens a line or follows a space or a bracket: the `/*` inside `"src/**\/*.ts"` is text.
 */
export function withoutComments(text: string, extension: string): string {
    if (extension === 'py') return text.replace(/^[ \t]*[rbuRBU]{0,2}("""|''')[\s\S]*?\1/gm, '').replace(/^[ \t]*#.*$/gm, '');
    if (extension === 'rb') return text.replace(/^=begin[\s\S]*?^=end/gm, '').replace(/^[ \t]*#.*$/gm, '');
    return text.replace(/(^|[\s({[,;])\/\*[\s\S]*?\*\//g, '$1').replace(/(^|\s)\/\/.*$/gm, '$1');
}
