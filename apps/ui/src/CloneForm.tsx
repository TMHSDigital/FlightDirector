import {
  type CloneStatus,
  errorText,
  type GitHubRepo,
  parentFolder,
  repoNameFromUrl,
  validCloneUrl,
  validFolderName,
} from '@fd/shared';
import { useEffect, useRef, useState } from 'react';
import type { LaunchApi } from './daemon';
import { fuzzyScore } from './fuzzy';

/** How often the form asks the daemon how far a clone has got. */
const POLL_MS = 400;

/**
 * Clone a repository into a new folder (docs/SPEC.md, Launches; #102), inside the Launch dialog:
 * a URL (or one of the user's GitHub repositories, when gh is signed in), the folder it goes into,
 * and its name. The daemon runs the clone; the form shows its progress, and a finished clone
 * becomes a row of the launch, ready to start.
 */
export function CloneForm({
  launches,
  recent,
  onCloned,
  onClose,
}: {
  launches: LaunchApi;
  /** Recent folders, newest first: the first one's parent is where a clone goes by default. */
  recent: readonly string[];
  onCloned: (folder: string) => void;
  onClose: () => void;
}) {
  const [url, setUrl] = useState('');
  const [folder, setFolder] = useState('');
  const [folderEdited, setFolderEdited] = useState(false);
  const [parent, setParent] = useState(recent[0] ? parentFolder(recent[0]) : '');
  const [repos, setRepos] = useState<GitHubRepo[] | null>(null);
  const [reposNote, setReposNote] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [job, setJob] = useState<CloneStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** From the click until the daemon answers, so a double click cannot start a second clone. */
  const [asking, setAsking] = useState(false);
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => {
    first.current?.focus();
    launches.githubRepos().then(
      (list) => {
        setRepos(list.repos);
        setReposNote(list.error);
      },
      () => setReposNote('Could not list your GitHub repositories. Paste a URL instead.'),
    );
  }, [launches]);

  // Follow a running clone until it ends; a finished one becomes a launch row.
  const jobId = job?.state === 'cloning' ? job.id : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: onCloned only runs once, at the end
  useEffect(() => {
    if (!jobId) return;
    let stop = false;
    const tick = async () => {
      if (stop) return;
      try {
        const now = await launches.cloneStatus(jobId);
        if (stop) return;
        setJob(now);
        if (now.state === 'done') onCloned(now.path);
        else if (now.state === 'failed') setError(now.error ?? 'The clone failed.');
        if (now.state === 'cloning') setTimeout(tick, POLL_MS);
      } catch (err) {
        setError(errorText(err));
      }
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [jobId, launches]);

  const chooseUrl = (next: string) => {
    setUrl(next);
    setError(null);
    if (!folderEdited) setFolder(repoNameFromUrl(next));
  };
  const pickParent = async () => {
    const picked = await window.fd.pickFolder();
    if (typeof picked === 'string') setParent(picked);
  };
  const urlOk = validCloneUrl(url.trim());
  const folderOk = validFolderName(folder);
  const cloning = job?.state === 'cloning';
  const target = parent && folder ? `${parent.replace(/[\\/]+$/, '')}\\${folder}` : '';

  const start = async () => {
    if (asking) return;
    setAsking(true);
    setError(null);
    try {
      setJob(await launches.clone({ url: url.trim(), parent, folder }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setAsking(false);
    }
  };
  const stop = async () => {
    if (job) setJob(await launches.cancelClone(job.id).catch(() => job));
  };

  const shown = (repos ?? [])
    .map((r) => ({ r, score: query.trim() ? fuzzyScore(query.trim(), r.name) : 0 }))
    .filter((x) => x.score !== null)
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .slice(0, 8)
    .map((x) => x.r);

  return (
    <section className="clone-form" aria-label="Clone a repository">
      <div className="clone-head">
        <strong>Clone a repository</strong>
        <span className="muted">
          It is cloned into a new folder, then added below, ready to launch.
        </span>
      </div>
      <label className="launch-field">
        <span>Repository URL</span>
        <input
          ref={first}
          value={url}
          disabled={cloning}
          placeholder="https://github.com/owner/repo.git or git@github.com:owner/repo.git"
          onChange={(e) => chooseUrl(e.target.value)}
        />
      </label>
      {url.trim() !== '' && !urlOk && (
        <p className="error">
          Use an https or ssh address, such as one from the host's Clone button.
        </p>
      )}
      {repos && repos.length > 0 && (
        <div className="clone-repos">
          <input
            aria-label="Search your GitHub repositories"
            placeholder="Or search your GitHub repositories"
            value={query}
            disabled={cloning}
            onChange={(e) => setQuery(e.target.value)}
          />
          <ul>
            {shown.map((r) => (
              <li key={r.name}>
                <button
                  type="button"
                  className={`clone-repo ${url === r.url ? 'on' : ''}`}
                  disabled={cloning}
                  title={r.description ?? r.url}
                  onClick={() => chooseUrl(r.url)}
                >
                  <span className="name">{r.name}</span>
                  {r.private && <span className="tag">private</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {reposNote && <p className="muted">{reposNote}</p>}
      <div className="clone-where">
        <div className="launch-field">
          <span>Into</span>
          <div className="clone-into">
            <span className="launch-path" title={parent}>
              {parent || 'Choose a folder'}
            </span>
            <button type="button" disabled={cloning} onClick={() => void pickParent()}>
              Choose folder...
            </button>
          </div>
        </div>
        <label className="launch-field clone-name">
          <span>Folder name</span>
          <input
            value={folder}
            disabled={cloning}
            onChange={(e) => {
              setFolder(e.target.value);
              setFolderEdited(true);
            }}
          />
        </label>
      </div>
      {folder !== '' && !folderOk && (
        <p className="error">That is not a folder name Windows allows.</p>
      )}
      {cloning && (
        <div className="clone-progress" role="status">
          <progress max={100} value={job.percent ?? undefined} />
          <span>
            {job.phase ?? 'Starting'}
            {job.percent !== null ? ` ${job.percent}%` : '...'}
          </span>
        </div>
      )}
      {error && <p className="error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="quiet" disabled={cloning} onClick={onClose}>
          Cancel
        </button>
        {cloning ? (
          <button
            type="button"
            onClick={() => void stop()}
            title="Stop the clone and remove its folder"
          >
            Stop
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={!urlOk || !folderOk || !parent || asking}
            title={target ? `Clone into ${target}` : 'Fill in the URL and the folder first'}
            onClick={() => void start()}
          >
            Clone
          </button>
        )}
      </div>
    </section>
  );
}
