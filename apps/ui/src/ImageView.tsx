import { errorText } from '@fd/shared';
import { useEffect, useState } from 'react';
import type { GitApi } from './GitPanel';
import { useLiveTick } from './liveTick';

/** A size in bytes as the viewer's bar says it. */
export function bytesText(n: number): string {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * A picture of a flight's files, read only (#644): fit to the tab or at its own size, with its
 * size in pixels and bytes. Read again when the repo changes while the tab is shown. Shown as an
 * image from its bytes only, so an SVG runs nothing.
 */
export function ImageView({
  git,
  flightId,
  path,
  visible,
}: {
  git: GitApi;
  flightId: string;
  path: string;
  visible: boolean;
}) {
  const tick = useLiveTick(flightId);
  const [picture, setPicture] = useState<{ url: string; bytes: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fit, setFit] = useState(true);
  const [pixels, setPixels] = useState<{ w: number; h: number } | null>(null);
  // A file the page cannot draw (a broken PNG, an SVG it rejects) ends Loading... too (#653).
  const [broken, setBroken] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick only asks for a fresh read
  useEffect(() => {
    if (!visible) return;
    let url: string | null = null;
    let live = true;
    git.readImage(flightId, path).then(
      (blob) => {
        if (!live) return;
        url = URL.createObjectURL(blob);
        setPicture({ url, bytes: blob.size });
        setBroken(false);
        setError(null);
      },
      (err: unknown) => live && setError(errorText(err)),
    );
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [git, flightId, path, visible, tick]);

  if (error) return <p className="git-note error">Could not read this picture: {error}</p>;
  return (
    <div className="diff editor image-view">
      <div className="editor-bar" role="status">
        <span>
          {broken
            ? 'This file could not be shown as a picture'
            : pixels
              ? `${pixels.w} x ${pixels.h} pixels`
              : 'Loading...'}
          {picture ? `, ${bytesText(picture.bytes)}` : ''}
        </span>
        <button
          type="button"
          className={fit ? 'small' : 'small on'}
          aria-pressed={!fit}
          title={
            fit
              ? 'Show the picture at its own size'
              : 'Showing it at its own size; press again to fit it to the tab'
          }
          onClick={() => setFit((f) => !f)}
        >
          {/* One name whatever its state, as a toggle should have (#653). */}
          Actual size
        </button>
      </div>
      <div className={`image-frame${fit ? ' fit' : ''}`}>
        {picture && (
          <img
            src={picture.url}
            alt={path.slice(path.lastIndexOf('/') + 1)}
            onLoad={(e) =>
              setPixels({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
            }
            onError={() => setBroken(true)}
          />
        )}
      </div>
    </div>
  );
}
