// pnpm update-app's dependency check (#320): `pnpm audit` advisories, less the ones accepted
// here after checking they cannot be reached. Each entry says why; CONTRIBUTING.md lists them too.
// An entry covers only the dependency paths it was checked on (#355): `paths` are prefixes of
// pnpm's `findings[].paths`, and the advisory is accepted only when every path it is found on
// starts with one of them. The same advisory on any other path is reported again.
export const ACCEPTED_ADVISORIES = {
  // DOMPurify inside monaco-editor: both need SAFE_FOR_TEMPLATES, which Monaco never sets.
  'GHSA-hrxw-jjj6-2g2j': {
    paths: ['apps__ui>monaco-editor>'],
    reason: 'DOMPurify in monaco-editor, SAFE_FOR_TEMPLATES unused',
  },
  'GHSA-qm7q-q8h9-jg8q': {
    paths: ['apps__ui>monaco-editor>'],
    reason: 'DOMPurify in monaco-editor, SAFE_FOR_TEMPLATES unused',
  },
  // glob under electron-builder: build time only, on the repo's own paths.
  'GHSA-c6wh-w8c3-cv3g': {
    paths: ['.>electron-builder>'],
    reason: 'glob in electron-builder, build only',
  },
  // semver's range parsing under electron-builder (app-builder-lib pins ~7.7): build time only,
  // on the ranges in the repo's own manifests; nothing the app ships or reads at run time.
  'GHSA-rfgr-cjwv-66j6': {
    paths: ['.>electron-builder>'],
    reason: 'semver in electron-builder, build only',
  },
};

/** Every dependency path pnpm reports for one advisory. */
function advisoryPaths(advisory) {
  return (Array.isArray(advisory.findings) ? advisory.findings : []).flatMap((f) =>
    Array.isArray(f?.paths) ? f.paths.map(String) : [],
  );
}

/**
 * The advisories in `pnpm audit --json` output that are not accepted, as
 * `{ id, severity, module, title, paths }`, where `paths` are the dependency paths not covered
 * by an accepted entry. Throws when the output is not an audit report.
 */
export function unacceptedAdvisories(json, accepted = ACCEPTED_ADVISORIES) {
  const report = JSON.parse(json);
  if (!report || typeof report.advisories !== 'object' || report.advisories === null) {
    throw new Error('not a pnpm audit report');
  }
  const open = [];
  for (const a of Object.values(report.advisories)) {
    const entry = Object.hasOwn(accepted, a.github_advisory_id)
      ? accepted[a.github_advisory_id]
      : null;
    const prefixes = entry && Array.isArray(entry.paths) ? entry.paths : [];
    const paths = advisoryPaths(a);
    // No paths to check means nothing shows the advisory sits only where it was accepted.
    const uncovered = paths.filter((p) => !prefixes.some((prefix) => p.startsWith(prefix)));
    if (prefixes.length > 0 && paths.length > 0 && uncovered.length === 0) continue;
    open.push({
      id: a.github_advisory_id,
      severity: a.severity,
      module: a.module_name,
      title: a.title,
      paths: entry ? uncovered : paths,
    });
  }
  return open;
}
