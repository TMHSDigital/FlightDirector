import { type DiffResponse, type DiffSpec, errorText, type FileText } from '@fd/shared';
import { useEffect, useRef, useState } from 'react';
import { currentFontSize, EDITOR_FONT, useEditorFontSize } from './editorFont';
import type { GitApi } from './GitPanel';
import { useLiveTick } from './liveTick';
import { languageFor, monaco } from './monaco';
import { useBoard } from './store';

export interface DiffParams {
  flightId: string;
  spec: DiffSpec;
}

function why(side: FileText): string | null {
  if ('binary' in side) return 'binary file';
  if ('tooLarge' in side) return 'file too large to show';
  return null;
}

/**
 * A read-only Monaco diff of one file. Working tree diffs follow the repo as it changes, while
 * the tab is shown; a hidden tab catches up once it is shown again.
 */
/** Narrower than this (in pixels), a side-by-side diff is drawn inline (Monaco's breakpoint). */
export const SIDE_BY_SIDE_MIN = 900;

export default function DiffPanel({
  git,
  params,
  visible,
  onEdit,
  refreshKey,
  onSelect,
  showViewBar = true,
}: {
  git: GitApi;
  params: DiffParams;
  visible: boolean;
  /** Open this file in the editor; only for a file in the working tree. */
  onEdit?: () => void;
  /**
   * The Inline / Side by side and Hide unchanged toggles on the bar (#445). Off inside Review,
   * where every file would repeat the same two; those diffs follow the saved view all the same.
   */
  showViewBar?: boolean;
  /**
   * What says the diff changed, in place of every repo change: a branch diff (base..HEAD) changes
   * only with HEAD, so Review passes HEAD's commit for it.
   */
  refreshKey?: string;
  /** The changed side's selected lines (or the cursor's line), as they change (#301). */
  onSelect?: (lines: { start: number; end: number; text: string }) => void;
}) {
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const tick = useLiveTick(params.flightId);
  // How diffs show, remembered in layouts.json (#445): side by side, every line, until changed.
  const sideBySide = useBoard((s) => s.layouts.diffSideBySide ?? true);
  const hideUnchanged = useBoard((s) => s.layouts.diffHideUnchanged ?? false);
  const patchLayouts = useBoard((s) => s.patchLayouts);
  // Narrower than SIDE_BY_SIDE_MIN, Monaco shows a side-by-side diff inline: the bar says so (#676).
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = host.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const sizes = new ResizeObserver(() =>
      setNarrow(el.clientWidth > 0 && el.clientWidth < SIDE_BY_SIDE_MIN),
    );
    sizes.observe(el);
    return () => sizes.disconnect();
  }, []);
  const shownSideBySide = sideBySide && !narrow;
  const [diff, setDiff] = useState<DiffResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The diff and repo change it was last fetched for, so it is not fetched again until the next. */
  const fetchedAt = useRef<string | null>(null);
  // Bumped by Try again. A commit's diff is asked for once, so a failed read needs it.
  const [attempt, setAttempt] = useState(0);

  // A commit never changes; staged and working tree diffs refetch when the repo changes. Any diff
  // refetches when what it compares changes, as a branch diff's base does when the base moves.
  const refresh = `${JSON.stringify(params.spec)}|${params.spec.kind === 'commit' ? 0 : (refreshKey ?? tick)}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt only triggers another read
  useEffect(() => {
    if (!visible || fetchedAt.current === refresh) return;
    let cancelled = false;
    git.diff(params.flightId, params.spec).then(
      (d) => {
        if (cancelled) return;
        fetchedAt.current = refresh;
        setDiff(d);
        setError(null);
      },
      (err: unknown) => !cancelled && setError(errorText(err)),
    );
    return () => {
      cancelled = true;
    };
  }, [git, params.flightId, params.spec, refresh, visible, attempt]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const view = useBoard.getState().layouts;
    const ed = monaco.editor.createDiffEditor(el, {
      readOnly: true,
      originalEditable: false,
      automaticLayout: true,
      theme: 'fd-dark',
      renderSideBySide: view.diffSideBySide ?? true,
      // Stated, so the bar's width for it (SIDE_BY_SIDE_MIN) is Monaco's own.
      renderSideBySideInlineBreakpoint: SIDE_BY_SIDE_MIN,
      useInlineViewWhenSpaceIsLimited: true,
      hideUnchangedRegions: { enabled: view.diffHideUnchanged ?? false },
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontFamily: EDITOR_FONT,
      fontSize: currentFontSize(),
    });
    editor.current = ed;
    // The lines selected on the changed side (or the cursor's line), for a review comment (#301).
    const changed = ed.getModifiedEditor();
    const selection = changed.onDidChangeCursorSelection(({ selection: s }) => {
      const model = changed.getModel();
      if (!model || !onSelectRef.current) return;
      const start = s.startLineNumber;
      // A selection that ends at the start of a line does not take that line.
      const end =
        s.endLineNumber > start && s.endColumn === 1 ? s.endLineNumber - 1 : s.endLineNumber;
      const text = model.getValueInRange({
        startLineNumber: start,
        startColumn: 1,
        endLineNumber: end,
        endColumn: model.getLineMaxColumn(end),
      });
      onSelectRef.current({ start, end, text });
    });
    return () => {
      selection.dispose();
      const model = ed.getModel();
      ed.dispose();
      model?.original.dispose();
      model?.modified.dispose();
      editor.current = null;
    };
  }, []);

  // The font size setting applies here as in the tiles, live.
  useEditorFontSize(editor);

  // The diff view toggles apply here as well, live, in every diff showing at once.
  useEffect(() => {
    editor.current?.updateOptions({
      renderSideBySide: sideBySide,
      hideUnchangedRegions: { enabled: hideUnchanged },
    });
  }, [sideBySide, hideUnchanged]);

  useEffect(() => {
    const ed = editor.current;
    if (!ed || !diff || !('text' in diff.original) || !('text' in diff.modified)) return;
    const current = ed.getModel();
    if (current) {
      // Update the models in place, and only a side that changed, so an unchanged diff is not
      // recomputed and the view keeps its scroll position.
      if (current.original.getValue() !== diff.original.text) {
        current.original.setValue(diff.original.text);
      }
      if (current.modified.getValue() !== diff.modified.text) {
        current.modified.setValue(diff.modified.text);
      }
      return;
    }
    const lang = languageFor(params.spec.path);
    ed.setModel({
      original: monaco.editor.createModel(diff.original.text, lang),
      modified: monaco.editor.createModel(diff.modified.text, lang),
    });
  }, [diff, params.spec.path]);

  const note = error ?? (diff ? (why(diff.original) ?? why(diff.modified)) : null);
  return (
    <div className="diff">
      {(onEdit || showViewBar) && (
        <div className="editor-bar">
          {onEdit && (
            <button type="button" onClick={onEdit} title="Open this file in the editor">
              Edit file
            </button>
          )}
          {showViewBar && (
            <>
              <fieldset className="seg">
                <legend className="sr-only">Diff view</legend>
                <button
                  type="button"
                  className={shownSideBySide ? 'on' : ''}
                  aria-pressed={shownSideBySide}
                  title={
                    sideBySide && narrow
                      ? 'Side by side is chosen, but this tile is too narrow for it, so the diff shows inline. A wider tile shows it side by side.'
                      : 'Show the two versions side by side'
                  }
                  onClick={() => patchLayouts({ diffSideBySide: true })}
                >
                  Side by side
                </button>
                <button
                  type="button"
                  className={shownSideBySide ? '' : 'on'}
                  aria-pressed={!shownSideBySide}
                  title="Show the changed lines in one column"
                  onClick={() => patchLayouts({ diffSideBySide: false })}
                >
                  Inline
                </button>
              </fieldset>
              <button
                type="button"
                className={hideUnchanged ? 'on' : ''}
                aria-pressed={hideUnchanged}
                title="Hide the lines that did not change"
                onClick={() => patchLayouts({ diffHideUnchanged: !hideUnchanged })}
              >
                Hide unchanged
              </button>
            </>
          )}
        </div>
      )}
      {note && (
        <p className="git-note">
          {error ? `Could not read the diff: ${error}` : note}
          {error && (
            <>
              {' '}
              <button
                type="button"
                className="link-button"
                title="Read this diff again"
                onClick={() => setAttempt((n) => n + 1)}
              >
                Try again
              </button>
            </>
          )}
        </p>
      )}
      <div ref={host} className="diff-editor" hidden={note !== null} />
    </div>
  );
}
