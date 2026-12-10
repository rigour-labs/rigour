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

    static warn(message: string) {
        if (this.current() <= LogLevel.WARN) {
            console.error(chalk.yellow('warn: ') + message);
        }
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
