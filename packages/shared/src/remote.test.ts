import { describe, expect, it } from 'vitest';
import {
  defaultRemoteName,
  REMOTE_FLIGHT_RULE,
  RemoteName,
  remoteEligible,
  remoteSessionName,
  Settings,
} from './settings.js';

describe('Remote Control names (#637)', () => {
  it('takes a plain name that cannot be read as a flag', () => {
    expect(RemoteName.safeParse('Home PC (Assistant)').success).toBe(true);
    expect(RemoteName.safeParse('-x').success).toBe(false);
    expect(RemoteName.safeParse('a & b').success).toBe(false);
    expect(RemoteName.safeParse('100%').success).toBe(false);
    expect(RemoteName.safeParse('x'.repeat(61)).success).toBe(false);
    expect(Settings.safeParse({ assistant: { remoteName: 'a"b' } }).success).toBe(false);
  });

  it('names the Assistant from the computer, cleaned', () => {
    expect(defaultRemoteName('DESKTOP-7Q2')).toBe('FlightDirector Assistant (DESKTOP-7Q2)');
    expect(defaultRemoteName('&&')).toBe('FlightDirector Assistant');
    expect(RemoteName.safeParse(defaultRemoteName('a'.repeat(80))).success).toBe(true);
  });

  it('gives the Assistant its name only when its switch is on', () => {
    const at = { role: 'assistant', label: 'Assistant', computer: 'PC' };
    expect(remoteSessionName({}, at)).toBeNull();
    expect(remoteSessionName({ assistant: { remoteControl: true } }, at)).toBe(
      'FlightDirector Assistant (PC)',
    );
    expect(remoteSessionName({ assistant: { remoteControl: true, remoteName: 'Mine' } }, at)).toBe(
      'Mine',
    );
    // Every flight on does not reach the Assistant.
    expect(remoteSessionName({ assistant: { remoteFlights: true } }, at)).toBeNull();
  });

  it('names every other flight with the rule, its own name cut and cleaned', () => {
    const flight = (label: string) => ({ label, computer: 'PC' });
    expect(remoteSessionName({ assistant: { remoteControl: true } }, flight('api'))).toBeNull();
    const on: Settings = { assistant: { remoteFlights: true } };
    expect(remoteSessionName(on, flight('api'))).toBe(`api ${REMOTE_FLIGHT_RULE}`);
    expect(remoteSessionName(on, flight('%PATH% & del'))).toBe(`PATH del ${REMOTE_FLIGHT_RULE}`);
    expect(remoteSessionName(on, flight('!!'))).toBe(`Flight ${REMOTE_FLIGHT_RULE}`);
    expect(remoteSessionName(on, flight('b'.repeat(90)))).toBe(
      `${'b'.repeat(40)} ${REMOTE_FLIGHT_RULE}`,
    );
  });

  it('can connect only with a claude.ai plan through Anthropic, or when not yet known', () => {
    const s = (method: string | null, provider: string | null, known = true) => ({
      known,
      method,
      provider,
    });
    expect(remoteEligible(s('claude.ai', 'firstParty'))).toBe(true);
    expect(remoteEligible(s('api_key', 'firstParty'))).toBe(false);
    expect(remoteEligible(s('claude.ai', 'bedrock'))).toBe(false);
    expect(remoteEligible(s(null, null, false))).toBe(true);
  });
});
