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
