/** Fetches what the team shares, in a process of its own that the session which started it never waits for (team-fetch.ts). */
import { fetchTeamKnowledge } from '@rigour-labs/core/team-fetch';

/** A sync ends by itself well before this, whatever the network does; a process that somehow does not is not left behind. */
const GIVE_UP_MS = 3 * 60_000;

const cwd = process.argv[2];
if (cwd) {
    setTimeout(() => process.exit(1), GIVE_UP_MS).unref();
    await fetchTeamKnowledge(cwd);
}
