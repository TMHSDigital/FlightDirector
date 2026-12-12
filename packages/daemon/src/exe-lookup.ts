// Where Windows looks for a program the daemon starts by bare name (`git`, `gh`, `curl`).
//
// Node's child_process (libuv) tries the child's working folder before PATH unless
// NoDefaultCurrentDirectoryInExePath is set in this process's own environment. The daemon runs
// git and gh with the working folder set to a flight's repo, so without it a git.exe or gh.exe
// in that folder would run instead of the real one. Setting it in a child's environment does
// not help: libuv reads it from the parent, when it looks the program up.

type Env = Record<string, string | undefined>;

/** Make programs started by bare name come from PATH only, never from their working folder. */
export function lookUpProgramsOnPathOnly(env: Env = process.env): void {
  env.NoDefaultCurrentDirectoryInExePath = '1';
}
