// Git and Files views, launch worktrees, and clones.
import type http from 'node:http';
import {
  type BranchList,
  CloneRequest,
  type CloneStatus,
  DiffSpec,
  FIND_QUERY,
  type FileHits,
  type FlightWorktree,
  type GitHubRepoList,
  type IssueList,
  type LaunchWorktree,
  MovedBackRequest,
  type MovedBackStatus,
  type MovedLook,
  MovedLookRequest,
  type MovedNotice,
  MovedOpenRequest,
  type MovedStatus,
  MovedSwitchRequest,
  RemoveWorktreeRequest,
  SaveFileRequest,
  type WorktreeChanges,
} from '@fd/shared';
import { RequestError } from '../errors.js';
import type { FileService } from '../files.js';
import { corsOf, MAX_SAVE_BODY, readJson, sendJson } from '../http-body.js';
import { lookAtPackage } from '../move-open.js';
import { isInside, samePath } from '../path-list.js';
import { GIT_CONCURRENCY, mapLimit } from '../worktrees.js';
import { flightOr404 } from './flights.js';
import type { Call, DaemonServices, FixedRoute, Route } from './types.js';

/**
 * Remove a flight's worktree once it has exited. Without ?force=1, a worktree with uncommitted
 * changes is kept and the answer says how many (docs/SPEC.md, Launches).
 */
export async function handleWorktree(
  { res, services, searchParams }: Call,
  match: RegExpExecArray,
): Promise<void> {
  const id = decodeURIComponent(match[1] as string);
  const info = flightOr404(res, services.registry, id);
  if (!info) return;
  if (!info.worktree) {
    sendJson(res, 404, { error: 'This flight has no worktree.' });
    return;
  }
  if (!info.exit) {
    sendJson(res, 409, { error: 'The flight is still running.' });
    return;
  }
  await removeWorktree(res, services, info.worktree, searchParams.get('force') === '1');
}

/** A clone's progress, or cancelling it (#102). */
export async function handleCloneJob(
  { req, res, services }: Call,
  match: RegExpExecArray,
): Promise<void> {
  const id = decodeURIComponent(match[1] as string);
  const status =
    req.method === 'DELETE' ? await services.clones.cancel(id) : services.clones.status(id);
  if (status) sendJson(res, 200, status satisfies CloneStatus);
  else sendJson(res, 404, { error: 'That clone is no longer there.' });
}

/** Find in files (#347): the query is one fixed string, of FIND_QUERY's length. */
async function findIn(
  files: FileService,
  cwd: string,
  searchParams: URLSearchParams,
): Promise<FileHits> {
  const q = searchParams.get('q') ?? '';
  if (q.length < FIND_QUERY.min || q.length > FIND_QUERY.max) {
    throw new RequestError(`Search for ${FIND_QUERY.min} to ${FIND_QUERY.max} characters.`);
  }
  return files.find(cwd, q, searchParams.get('case') === '1');
}

/**
 * Files view: one folder, one file's text or a picture's bytes, or every file's name, under a flight's root
 * (docs/SPEC.md, Files view).
 */
export async function handleFiles(
  { req, res, services, searchParams }: Call,
  match: RegExpExecArray,
): Promise<void> {
  const { registry, files } = services;
  const saving = match[2] === 'file' && req.method === 'PUT';
  const flight = flightOr404(res, registry, decodeURIComponent(match[1] as string));
  if (!flight) return;
  // As for the Git view: its folder is gone, or is a later launch's new worktree at the same path.
  if (flight.worktreeRemoved) {
    sendJson(res, 404, { error: "This flight's worktree was removed." });
    return;
  }
  const { cwd } = flight;
  const rel = searchParams.get('path') ?? '';
  if (saving) {
    // A saved file can be up to 2 MB of text, more than other requests carry.
    const body = await readJson(req, res, SaveFileRequest, MAX_SAVE_BODY);
    if (!body) return;
    const saved = await files.write(cwd, rel, body.text, body.baseHash);
    sendJson(res, 'conflict' in saved ? 409 : 200, saved);
    return;
  }
  if (match[2] === 'image') {
    // A picture's own bytes (#644): never sniffed as another type, never kept by a cache.
    const { type, bytes } = await files.image(cwd, rel);
    if (res.headersSent) return;
    res.writeHead(200, {
      ...corsOf(res),
      'Content-Type': type,
      'Content-Length': bytes.length,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    res.end(bytes);
    return;
  }
  sendJson(
    res,
    200,
    match[2] === 'find'
      ? await findIn(files, cwd, searchParams)
      : match[2] === 'filenames'
        ? await files.names(cwd)
        : match[2] === 'files'
          ? await files.list(cwd, rel)
          : await files.read(cwd, rel, searchParams.get('known') ?? undefined),
  );
}

/**
 * Launch worktrees still on disk (docs/SPEC.md, Launches), including ones left by closed flights,
 * found through the repos the daemon knows: live flights, resume offers, saved launches, and the
 * repos it made launch worktrees in.
 */
export async function launchWorktrees(services: DaemonServices): Promise<LaunchWorktree[]> {
  // A full git status in each, so a few at a time.
  return mapLimit(await listLaunchWorktrees(services), GIT_CONCURRENCY, async (w) => ({
    ...w,
    changes: await services.worktrees.changes(w).catch(() => null),
  }));
}

/** launchWorktrees without the uncommitted change counts, which cost a git status in each one. */
export async function listLaunchWorktrees(
  services: DaemonServices,
): Promise<Omit<LaunchWorktree, 'changes'>[]> {
  const { registry, resume, launches, settings, worktrees, worktreeRepos } = services;
  const live = registry.list();
  const mark = worktreeRepos.mark();
  const remembered = await worktreeRepos.get().catch((e: unknown) => {
    console.error('daemon: could not read worktree repos:', e);
    return null;
  });
  const folders = [
    ...live.flatMap((f) => [f.cwd, ...(f.worktree ? [f.worktree.repo] : [])]),
    ...resume.pending().flatMap((r) => [r.cwd, ...(r.worktree ? [r.worktree.repo] : [])]),
    ...(await launches.get()).launches.flatMap((l) =>
      l.flights.filter((t) => t.worktree).map((t) => t.repoPath),
    ),
    ...(remembered ?? []),
  ];
  // Each repo's own worktree folder (Settings, Repos, #511), else Settings, Worktrees'.
  const { worktreeRoot } = await settings.get();
  const own = await (services.repoDefaults?.list() ?? Promise.resolve([])).catch((e: unknown) => {
    console.error('daemon: could not read repo-defaults.json:', e);
    return [];
  });
  const listed = await worktrees.list(
    folders,
    async (repo) => own.find((r) => samePath(r.repo, repo))?.worktreeRoot ?? worktreeRoot,
  );
  // Forget repos that are gone or have no launch worktrees left. Not when the file could not be
  // read, since a later save must not overwrite it.
  if (remembered) {
    await worktreeRepos
      .prune(
        listed.map((w) => w.repo),
        mark,
      )
      .catch((e: unknown) => console.error('daemon: could not save worktree repos:', e));
  }
  return listed.map((w) => ({
    ...w,
    inUse: live.some((f) => f.exit === null && isInside(f.cwd, w.path)),
  }));
}

/**
 * Remove a worktree from launchWorktrees. Without `force`, one with uncommitted changes is kept
 * and the answer says how many, as for a flight's worktree. The branch is always kept.
 */
export async function removeLaunchWorktree(
  res: http.ServerResponse,
  services: DaemonServices,
  body: RemoveWorktreeRequest,
): Promise<void> {
  // Only the target's changes are counted, in removeWorktree.
  const target = (await listLaunchWorktrees(services)).find(
    (w) => w.repo === body.repo && w.path === body.path,
  );
  if (!target) {
    sendJson(res, 404, { error: `${body.path} is not a worktree a launch made.` });
    return;
  }
  await removeWorktree(res, services, target, body.force ?? false);
}

/**
 * Remove a worktree, for a flight's Remove worktree and for Settings. Refused while a running
 * flight is in it (launching again reuses a worktree, and a plain flight can be started in one).
 * Without `force`, one with uncommitted changes is kept and the answer says how many. Every flight
 * that had it is cleared, since several exited flights can share one. The branch is always kept.
 */
export async function removeWorktree(
  res: http.ServerResponse,
  services: DaemonServices,
  target: Pick<FlightWorktree, 'repo' | 'path'>,
  force: boolean,
): Promise<void> {
  const kept = await takeWorktreeOut(services, target, force);
  if (kept) sendJson(res, 409, kept);
  else sendJson(res, 200, {});
}

/**
 * The removal itself, for the routes and for the Assistant's remove_worktree: null once the
 * worktree is gone, or why it was kept (a flight running in it, or uncommitted changes and how
 * many).
 */
export async function takeWorktreeOut(
  services: Pick<DaemonServices, 'registry' | 'worktrees'>,
  target: Pick<FlightWorktree, 'repo' | 'path'>,
  force: boolean,
): Promise<{ error: string; changes?: number } | null> {
  const { registry, worktrees } = services;
  const within = (p: string | undefined) => p !== undefined && isInside(p, target.path);
  const runningHere = () => {
    const running = registry
      .list()
      .find((f) => f.exit === null && (within(f.cwd) || within(f.worktree?.path)));
    return running
      ? { error: `${running.name ?? 'a running flight'} is running in this worktree` }
      : null;
  };
  const before = runningHere();
  if (before) return before;
  const changes = force ? 0 : await worktrees.changes(target);
  if (changes > 0)
    return { error: 'It has uncommitted changes.', changes } satisfies WorktreeChanges;
  // A flight may have started in it while git status ran (#502).
  const after = runningHere();
  if (after) return after;
  await worktrees.remove(target, force);
  for (const f of registry.list()) {
    if (within(f.worktree?.path)) registry.clearWorktree(f.id);
  }
  return null;
}

/** Git panel: read-only queries in a flight's repo (docs/SPEC.md, Git panel). */
export async function handleGit(
  { req, res, services }: Call,
  match: RegExpExecArray,
): Promise<void> {
  const { registry, git } = services;
  const [, rawId, sub, sha] = match;
  const flight = flightOr404(res, registry, decodeURIComponent(rawId as string));
  if (!flight) return;
  const { cwd } = flight;
  // Its worktree is gone, so any repo found from its folder now (one left behind, inside another
  // repo) is not the flight's.
  if (flight.worktreeRemoved) {
    if (!sub && req.method === 'GET') sendJson(res, 200, null);
    else sendJson(res, 404, { error: "This flight's worktree was removed." });
    return;
  }
  if (!sub && req.method === 'GET') {
    sendJson(res, 200, await git.summary(cwd, flight.worktree?.base));
    return;
  }
  const root = await git.cachedRoot(cwd);
  if (!root) {
    sendJson(res, 404, { error: 'This folder is not in a git repository.' });
    return;
  }
  if (sub === '/diff' && req.method === 'POST') {
    const spec = await readJson(req, res, DiffSpec);
    if (spec) sendJson(res, 200, await git.diff(root, spec));
    return;
  }
  if (sub === '/pr' && req.method === 'GET') {
    sendJson(res, 200, await git.pr(root));
    return;
  }
  if (sha && req.method === 'GET') {
    sendJson(res, 200, await git.commitFiles(root, decodeURIComponent(sha)));
    return;
  }
  sendJson(res, 405, { error: 'method not allowed' });
}

/** A job of moved work coming back, or that it is no longer kept. */
function backAnswer(res: http.ServerResponse, status: MovedBackStatus | null): void {
  if (status) sendJson(res, 200, status satisfies MovedBackStatus);
  else sendJson(res, 404, { error: 'That project is no longer being brought back.' });
}

/** Routes with a flight or clone id in their path. */
export const GIT_ROUTES: Route[] = [
  {
    pattern: /^\/flights\/([^/]+)\/worktree$/,
    takes: (method) => method === 'DELETE',
    handle: handleWorktree,
  },
  {
    pattern: /^\/clone\/([^/]+)$/,
    takes: (method) => method === 'GET' || method === 'DELETE',
    handle: handleCloneJob,
  },
  {
    // A moved project being set up, or stopping it (#688).
    pattern: /^\/moved\/open\/([^/]+)$/,
    takes: (method) => method === 'GET' || method === 'DELETE',
    handle: async ({ req, res, services: { opens } }, match) => {
      const id = decodeURIComponent(match[1] as string);
      const status = req.method === 'DELETE' ? await opens.cancel(id) : opens.status(id);
      if (status) sendJson(res, 200, status satisfies MovedStatus);
      else sendJson(res, 404, { error: 'That project is no longer being set up.' });
    },
  },
  {
    // Moved work being brought back (#690): how far it is, or dropping it with its copy.
    pattern: /^\/moved\/back\/([^/]+)$/,
    takes: (method) => method === 'GET' || method === 'DELETE',
    handle: async ({ req, res, services: { backs } }, match) => {
      const id = decodeURIComponent(match[1] as string);
      backAnswer(res, req.method === 'DELETE' ? await backs.close(id) : backs.status(id));
    },
  },
  {
    // Look at the folder again, or the user's yes to the switch they read.
    pattern: /^\/moved\/back\/([^/]+)\/(again|switch)$/,
    takes: (method) => method === 'POST',
    handle: async ({ req, res, services: { backs } }, match) => {
      const id = decodeURIComponent(match[1] as string);
      if (match[2] === 'again') return backAnswer(res, await backs.again(id));
      const body = await readJson(req, res, MovedSwitchRequest);
      if (body) backAnswer(res, backs.switch(id, body.state));
    },
  },
  {
    pattern: /^\/flights\/([^/]+)\/git(\/diff|\/pr|\/commits\/([^/]+)\/files)?$/,
    takes: () => true,
    handle: handleGit,
  },
  {
    pattern: /^\/flights\/([^/]+)\/(files|file|filenames|find|image)$/,
    takes: (method, match) => method === 'GET' || (method === 'PUT' && match[2] === 'file'),
    handle: handleFiles,
  },
];

/** Fixed paths for git, worktrees, and clones. */
export const GIT_PATHS: Record<string, FixedRoute> = {
  '/git/branches': {
    // A launch worktree's Branch and From suggestions (#246): one read-only for-each-ref.
    GET: async ({ res, services, searchParams }) => {
      const asked = searchParams.get('repo') ?? '';
      sendJson(res, 200, {
        branches: asked ? await services.git.branches(asked) : [],
      } satisfies BranchList);
    },
  },
  '/git/issues': {
    // A launch row's Issue picker (#332): one read-only `gh issue list` at the repo's root.
    GET: async ({ res, services, searchParams }) => {
      const asked = searchParams.get('repo') ?? '';
      const root = asked ? await services.git.root(asked) : null;
      sendJson(res, 200, { issues: root ? await services.issues(root) : [] } satisfies IssueList);
    },
  },
  '/clone': {
    // A clone into a new folder (#102): checked again here, whatever the page checked.
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, CloneRequest);
      if (body === null) return;
      sendJson(res, 202, (await services.clones.start(body)) satisfies CloneStatus);
    },
  },
  // Open a moved project (#688), at the PC only (PHONE_ALLOWED): what a package holds, then its
  // setup in a new folder, only if the package is still the one that was read.
  '/moved/look': {
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, MovedLookRequest);
      if (!body) return;
      const look = await lookAtPackage(body.file);
      const backTo = await services.backs.places(look.manifest.project);
      sendJson(res, 200, { ...look, backTo } satisfies MovedLook);
    },
  },
  '/moved/open': {
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, MovedOpenRequest);
      if (body) sendJson(res, 202, (await services.opens.start(body)) satisfies MovedStatus);
    },
  },
  // Bring it back into the project it came from (#690), at the PC only as well.
  '/moved/back': {
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, MovedBackRequest);
      if (body) sendJson(res, 202, (await services.backs.start(body)) satisfies MovedBackStatus);
    },
  },
  // What the last start did with a switch that was cut off, until the user has seen it.
  '/moved/notice': {
    GET: async ({ res, services }) =>
      sendJson(res, 200, { text: await services.backs.notice() } satisfies MovedNotice),
    DELETE: async ({ res, services }) => {
      await services.backs.noticeSeen();
      sendJson(res, 200, { text: null } satisfies MovedNotice);
    },
  },
  '/github/repos': {
    GET: async ({ res, services }) =>
      sendJson(res, 200, (await services.githubRepos()) satisfies GitHubRepoList),
  },
  '/worktrees': {
    GET: async ({ res, services }) => sendJson(res, 200, await launchWorktrees(services)),
  },
  '/worktrees/remove': {
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, RemoveWorktreeRequest);
      if (!body) return;
      await removeLaunchWorktree(res, services, body);
    },
  },
};
