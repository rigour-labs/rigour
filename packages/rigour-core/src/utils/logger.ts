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
    /** A level held only by the work started inside `atLeast`: two reviews at once (the MCP server) never share it. */
    private static scoped = new AsyncLocalStorage<LogLevel>();

    static setLevel(level: LogLevel) {
        this.level = level;
    }

    /** Runs `work` printing nothing below `level` (and nothing the current level hides), leaving every other caller's level alone. */
    static atLeast<T>(level: LogLevel, work: () => Promise<T>): Promise<T> {
        return this.scoped.run(Math.max(this.current(), level), work);
    }

    private static current(): LogLevel {
        return this.scoped.getStore() ?? this.level;
    }

    static info(message: string) {
        if (this.current() <= LogLevel.INFO) {
            console.error(chalk.blue('info: ') + message);
        }
    }

    /** Warnings already printed: the same warning says the same thing once per run, however many gates or files reach it. */
    private static warned = new Set<string>();
    private static readonly MAX_WARNED = 1000;

    static warn(message: string) {
        if (this.current() <= LogLevel.WARN) {
            if (this.warned.has(message)) return;
            if (this.warned.size < this.MAX_WARNED) this.warned.add(message);
            console.error(chalk.yellow('warn: ') + message);
        }
    }

    /** Lets every warning print again: a long-running server calls this between runs. */
    static forgetWarnings() {
        this.warned.clear();
    }

    static error(message: string, error?: any) {
        if (this.current() <= LogLevel.ERROR) {
            console.error(chalk.red('error: ') + message);
            if (error) {
                console.error(error);
            }
        }
    }

    static debug(message: string) {
        if (this.current() <= LogLevel.DEBUG) {
            console.error(chalk.dim('debug: ') + message);
        }
    }
}
