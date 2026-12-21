import { AsyncLocalStorage } from 'async_hooks';
import chalk from 'chalk';

export enum LogLevel {
    DEBUG = 0,
    INFO = 1,
    WARN = 2,
    ERROR = 3,
}

export class Logger {
    private static level: LogLevel = LogLevel.INFO;
    /**
     * A level (and where lines go) held only by the work started inside `atLeast` or `into`: two reviews at once (the
     * MCP server) never share it.
     */
    private static scoped = new AsyncLocalStorage<{ level: LogLevel; sink?: string[] }>();

    static setLevel(level: LogLevel) {
        this.level = level;
    }

    /** Runs `work` printing nothing below `level` (and nothing the current level hides), leaving every other caller's level alone. */
    static atLeast<T>(level: LogLevel, work: () => Promise<T>): Promise<T> {
        const sink = this.scoped.getStore()?.sink;
        return this.scoped.run({ level: Math.max(this.current(), level), ...(sink ? { sink } : {}) }, work);
    }

    /**
     * Runs `work` with every line it logs, at any level down to debug, appended to `sink` instead of printed: a log
     * file's lines, for a command whose output is its verdict alone (the push gate).
     */
    static into<T>(sink: string[], work: () => Promise<T>): Promise<T> {
        return this.scoped.run({ level: LogLevel.DEBUG, sink }, work);
    }

    private static current(): LogLevel {
        return this.scoped.getStore()?.level ?? this.level;
    }

    /** A line at a level the current one shows: into the scope's sink when it has one, else to stderr. */
    private static emit(prefix: string, message: string, error?: unknown): void {
        const sink = this.scoped.getStore()?.sink;
        if (sink) {
            sink.push(`${prefix.replace(/\x1b\[[0-9;]*m/g, '')}${message}${error ? `\n${error instanceof Error ? error.stack ?? error.message : String(error)}` : ''}`);
            return;
        }
        console.error(prefix + message);
        if (error) console.error(error);
    }

    static info(message: string) {
        if (this.current() <= LogLevel.INFO) this.emit(chalk.blue('info: '), message);
    }

    /** Warnings already printed: the same warning says the same thing once per run, however many gates or files reach it. */
    private static warned = new Set<string>();
    private static readonly MAX_WARNED = 1000;

    static warn(message: string) {
        if (this.current() <= LogLevel.WARN) {
            if (this.warned.has(message)) return;
            if (this.warned.size < this.MAX_WARNED) this.warned.add(message);
            this.emit(chalk.yellow('warn: '), message);
        }
    }

    /** Lets every warning print again: a long-running server calls this between runs. */
    static forgetWarnings() {
        this.warned.clear();
    }

    static error(message: string, error?: any) {
        if (this.current() <= LogLevel.ERROR) this.emit(chalk.red('error: '), message, error);
    }

    static debug(message: string) {
        if (this.current() <= LogLevel.DEBUG) this.emit(chalk.dim('debug: '), message);
    }
}
