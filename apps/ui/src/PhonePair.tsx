import { errorText } from '@fd/shared';
import { useState } from 'react';
import { guessPhoneName, inFours, pairingCode, pairPhone, typedCode } from './phone';

/**
 * What a device that is not paired sees (docs/SPEC.md, Device access): a name for it and the
 * pairing code, which a phone has from the QR in its address and another PC's user types (#689),
 * then Pair, which waits for the user to confirm it at the PC. `removed` says this device was
 * paired before and no longer is.
 */
export function PhonePair({ removed = false }: { removed?: boolean }) {
  const [scanned, setScanned] = useState(() => pairingCode(window.location.hash));
  const [typed, setTyped] = useState('');
  const [name, setName] = useState(() =>
    guessPhoneName(window.navigator.userAgent, window.navigator.maxTouchPoints),
  );
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const code = scanned ?? typedCode(typed);

  // Fields and the button are never switched off while it waits: that would drop the focus.
  const pair = async () => {
    if (!code || waiting || name.trim() === '') return;
    setWaiting(true);
    setError(null);
    try {
      await pairPhone(code, name.trim());
      // The code is spent: take it out of the address, then load the board.
      window.history.replaceState(null, '', window.location.pathname);
      window.location.reload();
    } catch (err) {
      // A code from the address is tried once: the next one can be typed in its place.
      if (scanned) {
        window.history.replaceState(null, '', window.location.pathname);
        setScanned(null);
        setTyped(inFours(scanned));
      }
      setError(errorText(err));
      setWaiting(false);
    }
  };

  return (
    <main className="phone-pair">
      <h1 className="wordmark">FLIGHT DIRECTOR</h1>
      {removed && (
        <p className="phone-pair-note">
          This device is no longer paired. It was removed at the PC, or device access was reset.
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void pair();
        }}
      >
        {!scanned && (
          <>
            <p className="phone-pair-note">
              To pair this device, open Settings, Devices in FlightDirector on your PC and press
              Pair a device. Scan the QR code it shows, or type the code under it here.
            </p>
            <label>
              <span>Pairing code</span>
              <input
                className="phone-code-input"
                value={typed}
                maxLength={400}
                readOnly={waiting}
                autoCapitalize="off"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                aria-describedby="phone-code-help"
                onChange={(e) => setTyped(e.target.value)}
              />
            </label>
            <p id="phone-code-help" className="phone-pair-note" role="status">
              {code || typed.trim() === ''
                ? '32 letters and digits. Spaces do not matter.'
                : 'Not a whole code yet: 32 characters, 0 to 9 and a to f.'}
            </p>
          </>
        )}
        <label>
          <span>Name for this device</span>
          <input
            value={name}
            maxLength={40}
            readOnly={waiting}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <button
          type="submit"
          className="primary"
          disabled={!code || name.trim() === ''}
          aria-disabled={waiting}
        >
          {waiting ? 'Waiting for your PC...' : 'Pair this device'}
        </button>
        <p className="phone-pair-note" role="status">
          {waiting &&
            "On your PC, FlightDirector now shows this device's name and tailnet login. Press Allow there to finish."}
        </p>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}
