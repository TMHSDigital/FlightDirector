// What node-pty loads on win32-x64, relative to its package folder. pnpm package checks that the
// build still holds each one after electron-builder.json's filters, and pnpm verify checks that the
// installed node-pty has them (scripts/release-gates.test.mjs), so a node-pty bump that renames or
// drops one fails before a tag is pushed, not in the Release workflow (#563).
export const NODE_PTY_WIN32_FILES = [
  'lib/index.js',
  'prebuilds/win32-x64/conpty.node',
  'prebuilds/win32-x64/conpty_console_list.node',
  'prebuilds/win32-x64/conpty/conpty.dll',
  'prebuilds/win32-x64/conpty/OpenConsole.exe',
];

// The same for koffi, which main uses for the keyboard check of Connected apps (#691), relative to
// node_modules: its own files, and the package with its win32-x64 binary.
export const KOFFI_WIN32_FILES = [
  'koffi/index.cjs',
  'koffi/src/koffi/index.cjs',
  '@koromix/koffi-win32-x64/win32_x64/koffi.node',
];
