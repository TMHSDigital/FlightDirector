/** Fixed links the app shows (Settings, About). Electron main opens only these and GitHub links. */
const REPO = 'https://github.com/TMHSDigital/FlightDirector';

export const CHANGELOG_URL = `${REPO}/blob/main/CHANGELOG.md`;
export const SECURITY_URL = `${REPO}/blob/main/SECURITY.md`;
export const SUPPORT_URL = `${REPO}/blob/main/SUPPORT.md`;
export const SPONSOR_URL = 'https://github.com/sponsors/TMHSDigital';
/** The one link outside github.com that main opens, matched exactly (checks.ts). */
export const DONATE_URL = 'https://buymeacoffee.com/tmhospitalj';

/** The files in the install folder Settings can open, by the name the page asks for. */
export const LEGAL_FILES = {
  licence: 'LICENSE.md',
  notices: 'THIRD-PARTY-NOTICES.txt',
} as const;
export type LegalFile = keyof typeof LEGAL_FILES;
