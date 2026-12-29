import { errorText, type FileText, imageType } from '@fd/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { currentFontSize, EDITOR_FONT, useEditorFontSize } from './editorFont';
import { type Base, onDiskRead, readFailurePlace, saveHash } from './editorSync';
import type { GitApi } from './GitPanel';
import { ImageView } from './ImageView';
import { lockReason } from './lineEndings';
import { useLiveTick } from './liveTick';
import { type MarkdownHost, MarkdownView } from './MarkdownView';
import { languageFor, monaco } from './monaco';
import { useBoard } from './store';

export interface FileParams {
  flightId: string;
  path: string;
}

/** The editor's text as it would be saved, keeping a leading UTF-8 BOM. */
function textOf(ed: monaco.editor.ICodeEditor): string | undefined {
  return ed.getModel()?.getValue(undefined, true);
}

/** How the bar says a later read of an open file failed; cleared by the next read that works. */
const READ_FAILED = 'Could not read the file again';

/** Why the file cannot be edited, or null. */
function why(file: FileText): string | null {
  if ('binary' in file) return 'Binary file; not shown.';
  if ('tooLarge' in file) return 'File too large to show (over 2 MB).';
  return null;
}

/** Record whether a file tab has unsaved changes, for its tab's dot and close confirm. */
function setUnsaved(panelId: string, unsaved: boolean): void {
  useBoard.setState((s) => {
    const has = s.unsavedFiles.includes(panelId);
    if (has === unsaved) return s;
    return {
      unsavedFiles: unsaved
        ? [...s.unsavedFiles, panelId]
        : s.unsavedFiles.filter((id) => id !== panelId),
    };
  });
}

/** A Markdown file, which the Files view can also show rendered (#644). */
export const isMarkdown = (path: string): boolean => /\.(?:md|markdown)$/i.test(path);

/** How a Markdown file's tab shows it: the editor, the preview beside it, or the preview alone. */
type MarkdownMode = 'edit' | 'split' | 'preview';

/** A file's tab: a picture in the viewer (#644), anything else in the editor. */
export default function FilePanel(props: {
  git: GitApi;
  params: FileParams;
  panelId: string;
  visible: boolean;
}) {
  return imageType(props.params.path) ? (
    <ImageView
      git={props.git}
      flightId={props.params.flightId}
      path={props.params.path}
      visible={props.visible}
    />
  ) : (
    <TextFilePanel {...props} />
  );
}

/**
 * One file in a simple editor (docs/SPEC.md, Files view): Monaco with syntax coloring and Find,
 * saved with Ctrl+S. With no unsaved changes it follows the file as it changes on disk. A save
 * is refused if the file changed since it was opened (usually because Claude edited it), and the
 * user chooses: reload the file from disk, or overwrite it with their version.
 */
function TextFilePanel({
  git,
  params,
  panelId,
  visible,
}: {
  git: GitApi;
  params: FileParams;
  panelId: string;
  /** Whether the tab is shown; a hidden tab reads the file once it is shown again. */
  visible: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const base = useRef<Base | null>(null);
  const tick = useLiveTick(params.flightId);
  /** The repo change the file was last read for, so it is not read again until the next one. */
  const readAt = useRef<number | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  /** The file changed on disk while there were unsaved changes, or a save was refused for it. */
  const [conflict, setConflict] = useState<'changed' | 'refused' | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  // One save at a time: a second Ctrl+S during one would send the old base hash and be refused as
  // a change on disk. It runs once the first is done, against the hash that save returned.
  const [saving, setSaving] = useState(false);
  const savingNow = useRef(false);
  const saveAgain = useRef(false);
  /** Why the file is read-only (a save would change bytes the user did not edit), or null. */
  const [locked, setLocked] = useState<string | null>(null);
  // A Markdown file can also be read rendered (#644): the text the preview shows is the editor's,
  // unsaved edits included, a moment after typing stops.
  const markdown = isMarkdown(params.path);
  const [mode, setMode] = useState<MarkdownMode>('edit');
  const [shown, setShown] = useState('');
  const mdHost = useMemo<MarkdownHost>(
    () => ({
      path: params.path,
      openFile: (path) => useBoard.getState().openFileAt(params.flightId, path),
      readImage: (path) => git.readImage(params.flightId, path),
      colorize: (code, lang) => monaco.editor.colorize(code, languageFor(`x.${lang}`), {}),
    }),
    [git, params.flightId, params.path],
  );

  /** Make the editor read-only while the file on disk is not UTF-8 or mixes line endings. */
  const checkEndings = useCallback((text: string, notUtf8?: boolean) => {
    const reason = lockReason(text, notUtf8);
    editor.current?.updateOptions({ readOnly: reason !== null });
    setLocked(reason);
  }, []);

  const markDirty = useCallback(
    (value: boolean) => {
      setDirty(value);
      setUnsaved(panelId, value);
    },
    [panelId],
  );

  /** Put the disk's version in the editor and make it the new base. Keeps the scroll position. */
  const showFromDisk = useCallback(
    (text: string, hash: string, notUtf8?: boolean) => {
      const ed = editor.current;
      if (!ed) return;
      const model = ed.getModel();
      if (model && textOf(ed) !== text) {
        const view = ed.saveViewState();
        model.setValue(text);
        if (view) ed.restoreViewState(view);
      }
      base.current = { text: textOf(ed) ?? text, hash };
      checkEndings(text, notUtf8);
      markDirty(false);
      setConflict(null);
    },
    [markDirty, checkEndings],
  );

  // A line asked for by Find in files (#347): shown once the file is in, now or when it loads.
  const goneTo = useRef(0);
  const goToAsked = useCallback(() => {
    const asked = useBoard.getState().fileGoTo;
    const ed = editor.current;
    if (!asked || asked.seq === goneTo.current || !ed?.getModel()) return;
    if (asked.flightId !== params.flightId || asked.path !== params.path) return;
    goneTo.current = asked.seq;
    // Asked once: opening this file again later starts at the top, not at this line (#429).
    useBoard.setState((s) => (s.fileGoTo?.seq === asked.seq ? { fileGoTo: null } : {}));
    ed.setPosition({ lineNumber: asked.line, column: 1 });
    ed.revealLineInCenter(asked.line);
    ed.focus();
  }, [params.flightId, params.path]);
  useEffect(() => useBoard.subscribe(goToAsked), [goToAsked]);

  // Read the file on open and whenever the daemon says the repo changed, while the tab is shown.
  // The daemon answers "unchanged" instead of the text when the file still has the base's hash.
  useEffect(() => {
    if (!visible || readAt.current === tick) return;
    let cancelled = false;
    git.readFile(params.flightId, params.path, base.current?.hash).then(
      (file) => {
        if (cancelled) return;
        readAt.current = tick;
        setStatus((s) => (s?.startsWith(READ_FAILED) ? null : s));
        if ('unchanged' in file) {
          setNote(null);
          // Back to the file the editor started from (an undo, a checkout): a save against it
          // goes through now, so a conflict shown before is over (#499).
          setConflict(null);
          return;
        }
        const reason = why(file);
        if (reason && readFailurePlace(base.current) === 'bar') {
          setStatus(`${READ_FAILED}: ${reason}`);
          return;
        }
        setNote(reason);
        if (reason || !('text' in file)) return;
        const hash = file.hash ?? '';
        const ed = editor.current;
        if (!ed) return;
        // The first read sets the document; later ones compare against it (base text is as the
        // editor holds it, see textOf). Changed on disk: follow it, unless the user has changes
        // of their own to keep.
        const action = onDiskRead(base.current, textOf(ed), hash);
        if (action === 'init') {
          ed.setModel(monaco.editor.createModel(file.text, languageFor(params.path)));
          base.current = { text: textOf(ed) ?? file.text, hash };
          checkEndings(file.text, file.notUtf8);
          goToAsked();
        } else if (action === 'follow') showFromDisk(file.text, hash, file.notUtf8);
        else if (action === 'conflict') {
          setStatus(null);
          setConflict('changed');
        }
      },
      (err: unknown) => {
        if (cancelled) return;
        const message = errorText(err);
        if (readFailurePlace(base.current) === 'bar') setStatus(`${READ_FAILED}: ${message}`);
        else setNote(message);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [git, params.flightId, params.path, tick, visible, showFromDisk, checkEndings, goToAsked]);

  const save = useCallback(
    async (overwrite = false) => {
      const ed = editor.current;
      const text = ed ? textOf(ed) : undefined;
      if (text === undefined || !base.current || locked) return;
      if (savingNow.current) {
        if (!overwrite) saveAgain.current = true;
        return;
      }
      savingNow.current = true;
      setSaving(true);
      setStatus('Saving...');
      try {
        const from = base.current;
        // Overwrite deliberately: save against the file as it is on disk now.
        const now = overwrite ? await git.readFile(params.flightId, params.path) : null;
        const baseHash = saveHash(from, overwrite, now);
        const result = await git.saveFile(params.flightId, params.path, text, baseHash);
        if ('conflict' in result) {
          setConflict('refused');
          setStatus(null);
          return;
        }
        base.current = { text, hash: result.hash };
        // Typing during the save leaves edits the save did not include.
        const after = editor.current ? textOf(editor.current) : undefined;
        markDirty(after !== undefined && after !== text);
        setConflict(null);
        setStatus('Saved');
        setTimeout(() => setStatus((s) => (s === 'Saved' ? null : s)), 1500);
      } catch (err) {
        setStatus(`Could not save: ${errorText(err)}`);
      } finally {
        savingNow.current = false;
        setSaving(false);
      }
      if (saveAgain.current) {
        saveAgain.current = false;
        void saveRef.current();
      }
    },
    [git, params.flightId, params.path, markDirty, locked],
  );

  const reload = useCallback(async () => {
    setStatus(null);
    try {
      const file = await git.readFile(params.flightId, params.path);
      if ('text' in file) showFromDisk(file.text, file.hash ?? '', file.notUtf8);
      else if (!('unchanged' in file)) setStatus(`Could not reload. ${why(file) ?? ''}`.trim());
    } catch (err) {
      setStatus(`Could not reload: ${errorText(err)}`);
    }
  }, [git, params.flightId, params.path, showFromDisk]);

  // The latest save, for the editor's Ctrl+S command, which is registered once.
  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ed = monaco.editor.create(el, {
      // No placeholder document: the file's own model is set once it has been read.
      model: null,
      automaticLayout: true,
      theme: 'fd-dark',
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontFamily: EDITOR_FONT,
      fontSize: currentFontSize(),
    });
    editor.current = ed;
    // Ctrl+S saves. It is bound inside the editor only, so terminals never see it taken.
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void saveRef.current());
    let previewWait: ReturnType<typeof setTimeout> | undefined;
    const toPreview = () => {
      clearTimeout(previewWait);
      previewWait = setTimeout(() => setShown(textOf(ed) ?? ''), 150);
    };
    const models = ed.onDidChangeModel(toPreview);
    const changes = ed.onDidChangeModelContent(() => {
      const value = textOf(ed);
      markDirty(value !== undefined && value !== base.current?.text);
      toPreview();
    });
    return () => {
      clearTimeout(previewWait);
      models.dispose();
      changes.dispose();
      ed.getModel()?.dispose();
      ed.dispose();
      editor.current = null;
      setUnsaved(panelId, false);
    };
  }, [panelId, markDirty]);

  // The font size setting applies here as in the tiles, live.
  useEditorFontSize(editor);

  return (
    <div className="diff editor">
      {note && <p className="git-note">{note}</p>}
      {!note && locked && (
        <div className="editor-bar" role="status">
          <span>{locked}</span>
        </div>
      )}
      {!note && (conflict || dirty || status) && (
        <div className={`editor-bar ${conflict ? 'conflict' : ''}`} role="status">
          {conflict ? (
            <>
              <span>
                {/* A reload or overwrite that failed says so here, where its buttons are. */}
                {status ??
                  (conflict === 'refused'
                    ? 'Not saved: this file changed on disk since you opened it.'
                    : 'This file changed on disk, and you have unsaved changes.')}
              </span>
              <button
                type="button"
                title="Drop your edits and show the file as it is on disk now"
                onClick={() => void reload()}
              >
                Reload from disk
              </button>
              <button
                type="button"
                title="Save your version over the one on disk, replacing the change made there"
                disabled={saving}
                onClick={() => void save(true)}
              >
                Overwrite with mine
              </button>
            </>
          ) : (
            <>
              <span>{status ?? 'Unsaved changes'}</span>
              {dirty && (
                <button
                  type="button"
                  disabled={saving}
                  title="Save the file (Ctrl+S)"
                  aria-keyshortcuts="Control+S"
                  onClick={() => void save()}
                >
                  Save
                </button>
              )}
            </>
          )}
        </div>
      )}
      {markdown && !note && (
        <div className="editor-bar">
          <fieldset className="seg small markdown-modes">
            <legend className="sr-only">Show the file as</legend>
            {(
              [
                ['edit', 'Edit', 'Only the text, to edit'],
                ['split', 'Split', 'The text on the left, rendered on the right'],
                ['preview', 'Preview', 'Only the rendered file'],
              ] as const
            ).map(([m, label, tip]) => (
              <button
                key={m}
                type="button"
                className={mode === m ? 'on' : ''}
                title={tip}
                aria-pressed={mode === m}
                onClick={() => setMode(m)}
              >
                {label}
              </button>
            ))}
          </fieldset>
        </div>
      )}
      <div className={`file-body markdown-${markdown ? mode : 'edit'}`} hidden={note !== null}>
        <div ref={host} className="diff-editor" />
        {markdown && mode !== 'edit' && (
          <div className="markdown-pane">
            <MarkdownView text={shown} host={mdHost} />
          </div>
        )}
      </div>
    </div>
  );
}
