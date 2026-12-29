import { matchesBinding, resolveHotkeys, TILE_SCROLLBACK, terminalFontSize } from '@fd/shared';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { SerializeAddon } from '@xterm/addon-serialize';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import { type KeyboardEvent, type RefObject, useEffect, useRef, useState } from 'react';
import { noteTerminalKey } from './askQueue';
import { driving } from './assistantDrive';
import type { DaemonClient } from './client';
import { FLIGHT_MIME } from './dock';
import { currentFontSize, EDITOR_FONT } from './editorFont';
import { onPhone } from './phone';
import { useBoard } from './store';
import {
  CTRL_V,
  cellColumns,
  clipboardAction,
  droppedPaths,
  GITHUB_LINK,
  pasteText,
  pathMentions,
} from './terminalKeys';
import { onTileFocusRequest } from './tileFocus';
import { drawWithGpu } from './tileRenderer';

/** How many flights' last screens are kept for remounting tiles. */
const MAX_LAST_SCREENS = 32;
/** Each flight's screen as its tile last showed it, oldest first. */
const lastScreens = new Map<string, string>();

function rememberScreen(flightId: string, screen: string): void {
  lastScreens.delete(flightId);
  lastScreens.set(flightId, screen);
  const oldest = lastScreens.keys().next().value;
  if (lastScreens.size > MAX_LAST_SCREENS && oldest !== undefined) lastScreens.delete(oldest);
}

/**
 * Each flight's terminal as its tile last drew it: a static copy of its elements, styles
 * included, that covers a remounted tile until the new terminal has drawn the daemon's snapshot.
 * Writing to a terminal is not immediate, so without it a remounted tile is empty for a few
 * frames, and again for one when the snapshot replaces the last screen.
 */
const lastDrawn = new Map<string, HTMLElement>();
/** A cover that got no snapshot (the daemon is away) is taken off after this long. */
const COVER_MAX_MS = 1500;

/** A copy of what a terminal shows. Cloning a canvas leaves it empty, so its picture is copied. */
function copyDrawn(element: HTMLElement): HTMLElement {
  const copy = element.cloneNode(true) as HTMLElement;
  const canvases = copy.querySelectorAll('canvas');
  element.querySelectorAll('canvas').forEach((canvas, i) => {
    if (canvas.width && canvas.height) canvases[i]?.getContext('2d')?.drawImage(canvas, 0, 0);
  });
  return copy;
}

function rememberDrawn(flightId: string, drawn: HTMLElement): void {
  lastDrawn.delete(flightId);
  lastDrawn.set(flightId, drawn);
  const oldest = lastDrawn.keys().next().value;
  if (lastDrawn.size > MAX_LAST_SCREENS && oldest !== undefined) lastDrawn.delete(oldest);
}

export function Tile({
  client,
  flightId,
  focused,
}: {
  client: DaemonClient;
  flightId: string;
  focused: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const search = useRef<SearchAddon | null>(null);
  const fitter = useRef<FitAddon | null>(null);
  /** Whether this tile shows the size a tile at the PC set (a phone only). */
  const isFollowing = useRef<() => boolean>(() => false);
  const fontSize = useBoard((s) => terminalFontSize(s.settings));
  const gpu = useBoard((s) => s.settings.gpuTerminals !== false);
  const [finding, setFinding] = useState(false);
  /** The last keys typed here were not sent: the board is not connected (#572). */
  const [unsent, setUnsent] = useState(false);

  useEffect(() => {
    const el = host.current;
    if (!el) return;

    const t = new Terminal({
      fontFamily: EDITOR_FONT,
      fontSize: currentFontSize(),
      scrollback: TILE_SCROLLBACK,
      theme: { background: '#0f1114' },
      // An OSC 8 link in a flight's output goes where every link out goes: Electron main opens
      // only GitHub's, and nothing else. Never xterm's own confirm dialog.
      linkHandler: { activate: (_event, uri) => window.fd.openExternal(uri) },
    });
    const fit = new FitAddon();
    t.loadAddon(fit);
    fitter.current = fit;
    const find = new SearchAddon();
    t.loadAddon(find);
    search.current = find;
    const serializer = new SerializeAddon();
    t.loadAddon(serializer);
    // GitHub links Claude prints (a new PR, an issue) open in the browser. Only those are
    // underlined, since Electron main opens nothing else.
    t.loadAddon(
      new WebLinksAddon((_event, uri) => window.fd.openExternal(uri), { urlRegex: GITHUB_LINK }),
    );
    // A path Claude prints (src/routes/login.ts:42) opens in the file editor at that line, when
    // it is one of the flight's own files (#345). Checked first, so other words are no links.
    const fileLinks = t.registerLinkProvider({
      provideLinks(y, callback) {
        const line = t.buffer.active.getLine(y - 1);
        const text = line?.translateToString(true) ?? '';
        const mentions = pathMentions(text);
        if (mentions.length === 0) {
          callback(undefined);
          return;
        }
        const cols = line ? cellColumns(line) : [];
        const { fileLink, openFileAt } = useBoard.getState();
        void Promise.all(mentions.map((m) => fileLink(flightId, m.path))).then((targets) => {
          const links = mentions.flatMap((m, i) => {
            const target = targets[i];
            if (!target) return [];
            return [
              {
                // A wide character before the path takes two cells but one character.
                range: {
                  start: { x: (cols[m.start] ?? m.start) + 1, y },
                  end: { x: (cols[m.end] ?? m.end) + 1, y },
                },
                text: text.slice(m.start, m.end + 1),
                activate: () => openFileAt(flightId, target, m.line),
              },
            ];
          });
          callback(links.length ? links : undefined);
        });
      },
    });
    t.open(el);
    fit.fit();
    term.current = t;
    // On a phone the line under the tile types into the flight (PhoneNav.tsx): a tap on the
    // terminal scrolls and selects, and does not raise the phone's keyboard over it.
    if (onPhone) t.textarea?.setAttribute('inputmode', 'none');
    // A phone follows the size a tile at the PC gave the flight's terminal (the daemon says
    // when): it shows that many columns, in smaller type and scrolled sideways if need be, and
    // asks for no size of its own until the PC's tile lets go.
    let following = false;
    const follow = (cols: number, rows: number) => {
      following = true;
      el.classList.add('following');
      const base = currentFontSize();
      t.options.fontSize = Math.max(8, Math.min(base, Math.floor(el.clientWidth / (cols * 0.6))));
      t.resize(cols, rows);
    };
    const lead = () => {
      if (!following) return;
      following = false;
      el.classList.remove('following');
      t.options.fontSize = currentFontSize();
      fit.fit();
      client.resize(flightId, t.cols, t.rows);
    };
    isFollowing.current = () => following;
    // Show the tile's last screen at once, so a remounted tile (a layout change, the list view,
    // the board shown from the tray) is never empty while the daemon's snapshot is on its way.
    const last = lastScreens.get(flightId);
    if (last !== undefined) t.write(last);
    // Until that and the snapshot are drawn, the copy of what the tile last drew lies on top.
    const drawn = lastDrawn.get(flightId);
    let cover: HTMLDivElement | null = null;
    if (drawn) {
      cover = document.createElement('div');
      cover.className = 'tile tile-cover';
      cover.inert = true;
      cover.setAttribute('aria-hidden', 'true');
      cover.append(drawn);
      el.after(cover);
    }
    const uncover = () => {
      clearTimeout(coverTimer);
      cover?.remove();
      cover = null;
    };
    const coverTimer = setTimeout(uncover, COVER_MAX_MS);
    // Copy the selection, or paste the clipboard's text, as Windows Terminal does.
    const copySelection = () => {
      void navigator.clipboard.writeText(t.getSelection()).catch(() => {});
      t.clearSelection();
    };
    /** Paste the clipboard's text; with none (an image, say), `orElse` instead. */
    const pasteClipboard = (orElse?: () => void) => {
      void navigator.clipboard.readText().then(
        (text) => (text ? t.paste(pasteText(text)) : orElse?.()),
        () => orElse?.(),
      );
    };
    // Ctrl+C with text selected copies it instead of interrupting Claude; Ctrl+V and Ctrl+Shift+V
    // paste text, and Ctrl+V with no text on the clipboard still reaches Claude.
    t.attachCustomKeyEventHandler((e) => {
      const action = clipboardAction(e, t.hasSelection());
      if (action === 'send') return true;
      e.preventDefault();
      if (action === 'copy') copySelection();
      else if (action === 'paste') pasteClipboard();
      else pasteClipboard(() => client.input(flightId, CTRL_V));
      return false;
    });

    const detach = client.attach(flightId, t.cols, t.rows, (msg) => {
      switch (msg.type) {
        case 'snapshot':
          // A full reset (ESC c) in the same write as the snapshot, so the last screen is
          // replaced in one frame, never cleared to an empty one first.
          // The cover goes two frames after the write is done: the terminal draws on the first.
          t.write(`\u001bc${msg.data}`, () =>
            requestAnimationFrame(() => requestAnimationFrame(uncover)),
          );
          break;
        case 'output':
          t.write(msg.data);
          break;
        case 'size':
          if (msg.follow) follow(msg.cols, msg.rows);
          else lead();
          break;
        case 'exited':
          t.write(`\r\n[flight exited with code ${msg.exit.exitCode}]\r\n`);
          break;
      }
    });

    // Keys typed while the board is not connected go nowhere: the tile says so (#572).
    setUnsent(false);
    const input = t.onData((data) => {
      // The ask window waits for a pause, so a key meant for this flight never lands in it.
      noteTerminalKey();
      setUnsent(!client.input(flightId, data));
    });
    const resize = t.onResize(({ cols, rows }) => {
      if (!following) client.resize(flightId, cols, rows);
    });
    const observer = new ResizeObserver(() => {
      if (!following) fit.fit();
    });
    observer.observe(el);
    // A paste the browser hands xterm (the context menu, say) is cleaned the same way: taken here,
    // before xterm's own handler sees it.
    const onPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData('text/plain');
      if (!text) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      t.paste(pasteText(text));
    };
    el.addEventListener('paste', onPaste, true);
    // Right-click copies the selection, or pastes when there is none, as in Windows Terminal. A
    // long press on a phone is left to the phone. A right-click the Assistant sent never pastes:
    // the clipboard holds what the user copied anywhere on the PC, not only in the app.
    const onContextMenu = (e: MouseEvent) => {
      if ((e as PointerEvent).pointerType === 'touch') return;
      e.preventDefault();
      if (t.hasSelection()) copySelection();
      else if (!driving()) pasteClipboard();
      t.focus();
    };
    el.addEventListener('contextmenu', onContextMenu);
    // Files dropped from Explorer type their quoted paths, as in Windows Terminal (#302). A
    // flight dragged from the list is dockview's to place, so only a drag of files is taken.
    const filesOnly = (e: DragEvent) =>
      !!e.dataTransfer?.types.includes('Files') && !e.dataTransfer.types.includes(FLIGHT_MIME);
    const onDragOver = (e: DragEvent) => {
      if (!filesOnly(e) || !e.dataTransfer) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    };
    const onDrop = (e: DragEvent) => {
      if (!filesOnly(e) || !e.dataTransfer) return;
      e.preventDefault();
      e.stopPropagation();
      const text = droppedPaths([...e.dataTransfer.files].map((f) => window.fd.pathForFile(f)));
      if (!text) return;
      t.paste(pasteText(text));
      t.focus();
    };
    el.addEventListener('dragover', onDragOver);
    el.addEventListener('drop', onDrop);

    return () => {
      el.removeEventListener('paste', onPaste, true);
      el.removeEventListener('contextmenu', onContextMenu);
      el.removeEventListener('dragover', onDragOver);
      el.removeEventListener('drop', onDrop);
      rememberScreen(flightId, serializer.serialize({ scrollback: TILE_SCROLLBACK }));
      uncover();
      if (t.element) rememberDrawn(flightId, copyDrawn(t.element));
      observer.disconnect();
      input.dispose();
      resize.dispose();
      fileLinks.dispose();
      detach();
      term.current = null;
      search.current = null;
      fitter.current = null;
      t.dispose();
    };
  }, [client, flightId]);

  // After the effect above, so its cleanup runs first and can still copy what is drawn.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new terminal for another flight or client
  useEffect(() => {
    const t = term.current;
    if (!t || !gpu) return;
    const refit = () => {
      if (!isFollowing.current()) fitter.current?.fit();
    };
    const stop = drawWithGpu(t, refit);
    return () => {
      stop();
      if (term.current === t) refit();
    };
  }, [gpu, client, flightId]);

  // A new font size refits the tile; the new size reaches the daemon through onResize.
  useEffect(() => {
    const t = term.current;
    if (!t || t.options.fontSize === fontSize || isFollowing.current()) return;
    t.options.fontSize = fontSize;
    fitter.current?.fit();
  }, [fontSize]);

  useEffect(() => {
    if (focused) term.current?.focus();
  }, [focused]);
  // Revealing a flight whose tile is already active asks again (#558); a tile that is not the
  // active one, or is covered, takes focus through `focused` instead.
  const focusedNow = useRef(focused);
  focusedNow.current = focused;
  useEffect(
    () =>
      onTileFocusRequest(flightId, () => {
        if (focusedNow.current) term.current?.focus();
      }),
    [flightId],
  );

  // The find hotkey opens the find bar while this tile has focus. A capture listener sees the key
  // before xterm would send it to the flight.
  const onKeyDownCapture = (e: KeyboardEvent) => {
    const binding = resolveHotkeys(useBoard.getState().settings).findInTile;
    if (!matchesBinding(binding, e.nativeEvent)) return;
    e.preventDefault();
    e.stopPropagation();
    setFinding(true);
  };

  // The switcher's search chose this flight (#331): open Find with its text, once.
  const findRequest = useBoard((s) =>
    s.findRequest?.flightId === flightId ? s.findRequest.query : null,
  );
  const [findFirst, setFindFirst] = useState('');
  useEffect(() => {
    if (findRequest === null) return;
    useBoard.setState({ findRequest: null });
    setFindFirst(findRequest);
    setFinding(false);
    requestAnimationFrame(() => setFinding(true));
  }, [findRequest]);

  const closeFind = () => {
    setFindFirst('');
    setFinding(false);
    term.current?.clearSelection();
    term.current?.focus();
  };

  return (
    <div className="tile-wrap" onKeyDownCapture={onKeyDownCapture}>
      <div ref={host} className="tile" />
      {unsent && (
        <p className="tile-unsent" role="alert">
          Not sent: the board is not connected to FlightDirector. Reconnect, then type it again.
        </p>
      )}
      <SleepNote client={client} flightId={flightId} />
      {finding && <FindBar search={search} onClose={closeFind} first={findFirst} />}
    </div>
  );
}

/** Over a tile whose flight is asleep (#641): that it wakes, or why it did not and what to do. */
function SleepNote({ client, flightId }: { client: DaemonClient; flightId: string }) {
  const flight = useBoard((s) => s.flights.find((f) => f.id === flightId));
  if (flight?.status !== 'asleep' || flight.exit) return null;
  if (flight.waking) {
    return (
      <p className="tile-unsent" role="status">
        Waking up with its conversation. What you type goes in once it is ready.
      </p>
    );
  }
  return (
    <p className="tile-unsent tile-asleep" role={flight.wakeFailed ? 'alert' : 'status'}>
      <span>
        {flight.wakeFailed
          ? `Could not wake: ${flight.wakeFailed}.${flight.queued ? ' Your prompt is kept.' : ''} Start again, in its menu in the flight list, puts a new session in its place.`
          : 'Asleep. It wakes with its conversation when you type here.'}
      </span>
      <button type="button" className="small" onClick={() => client.wake(flightId)}>
        Wake
      </button>
    </p>
  );
}

/** Find in a tile's scrollback: next, previous, and match case. The match is selected. */
function FindBar({
  search,
  onClose,
  first = '',
}: {
  search: RefObject<SearchAddon | null>;
  onClose: () => void;
  /** Text to find at once, from the switcher's search (#331). */
  first?: string;
}) {
  const [query, setQuery] = useState(first);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [missed, setMissed] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // Typing searches as you go (incremental keeps the current match while it still matches).
  const find = (forward: boolean, text = query, incremental = false, matchCase = caseSensitive) => {
    const addon = search.current;
    if (!addon || text === '') {
      setMissed(false);
      return;
    }
    const options = { caseSensitive: matchCase, incremental };
    setMissed(!(forward ? addon.findNext(text, options) : addon.findPrevious(text, options)));
  };

  // Opened with text from the switcher: show its newest match at once (searching back from the
  // end); otherwise wait for typing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the bar opens
  useEffect(() => {
    input.current?.focus();
    if (first) find(false, first);
  }, []);

  return (
    <search className="find-bar" aria-label="Find in terminal">
      <input
        ref={input}
        type="text"
        value={query}
        placeholder="Find"
        aria-label="Find"
        aria-invalid={missed}
        spellCheck={false}
        onChange={(e) => {
          setQuery(e.target.value);
          find(true, e.target.value, true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') find(!e.shiftKey);
          else if (e.key === 'Escape') onClose();
        }}
      />
      {missed && <span className="find-missed">No matches</span>}
      <label title="Match case">
        <input
          type="checkbox"
          checked={caseSensitive}
          onChange={(e) => {
            // Search again at once, so "No matches" and the selection follow the box.
            setCaseSensitive(e.target.checked);
            find(true, query, true, e.target.checked);
          }}
        />
        Aa
      </label>
      <button
        type="button"
        className="small"
        title="Previous match (Shift+Enter)"
        onClick={() => find(false)}
      >
        Previous
      </button>
      <button type="button" className="small" title="Next match (Enter)" onClick={() => find(true)}>
        Next
      </button>
      <button type="button" className="small" title="Close (Esc)" onClick={onClose}>
        Close
      </button>
    </search>
  );
}
