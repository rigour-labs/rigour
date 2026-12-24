/**
 * The environment without git's own variables. A hook of git's is told which repository it runs for (GIT_DIR and more),
 * and passes that on to what it starts: a test that makes a repository of its own would then work on the real one.
 */
export const withoutGit = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([name]) => !/^GIT_/i.test(name)));
