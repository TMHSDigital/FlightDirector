import { describe, expect, it } from 'vitest';
import { FEEDBACK_URL_MAX, feedbackBody, feedbackUrl, feedbackWarnings } from './feedback.js';
import { NEW_ISSUE_URL } from './links.js';

const details = 'FlightDirector 1.15.1\nWindows NT 10.0\nView: board';

describe('feedbackUrl (#396)', () => {
  it("fills in GitHub's new-issue form on this repo, and nothing else", () => {
    const url = new URL(
      feedbackUrl({ kind: 'bug', title: ' Tile goes blank ', text: 'After a resize.', details }),
    );
    expect(`${url.origin}${url.pathname}`).toBe(NEW_ISSUE_URL);
    expect(url.searchParams.get('title')).toBe('Tile goes blank');
    expect(url.searchParams.get('body')).toBe(`After a resize.\n\n---\n${details}`);
    expect(url.searchParams.get('labels')).toBe('bug,feedback');
    expect([...url.searchParams.keys()]).toEqual(['title', 'body', 'labels']);
  });

  it('leaves the details out when the user said so', () => {
    expect(feedbackBody({ text: 'An idea.', details: null })).toBe('An idea.');
    const url = new URL(feedbackUrl({ kind: 'idea', title: 'x', text: 'An idea.', details: null }));
    expect(url.searchParams.get('labels')).toBe('enhancement,feedback');
  });

  it('cuts a long text so the link fits, and says so', () => {
    const text = 'é and more text '.repeat(2000);
    const url = feedbackUrl({ kind: 'other', title: 'Long', text, details });
    expect(url.length).toBeLessThanOrEqual(FEEDBACK_URL_MAX);
    const body = new URL(url).searchParams.get('body') ?? '';
    expect(body).toContain('The rest did not fit in the link');
    expect(body.endsWith(details)).toBe(true);
  });
});

describe('feedbackWarnings', () => {
  it('warns of a user folder or an email address, and nothing else', () => {
    expect(feedbackWarnings('It broke in C:\\Users\\Jane Doe\\work')).toHaveLength(1);
    expect(feedbackWarnings('see /home/jane/x and me@example.com')).toHaveLength(2);
    expect(feedbackWarnings('It broke in D:\\Work Repos\\shop, version 1.15.1')).toEqual([]);
  });
});
