// @vitest-environment jsdom
import type { QuestionCard } from '@fd/shared';
import { describe, expect, it, vi } from 'vitest';
import { focusFirstCard, PermissionCards } from './PermissionCards';
import { QuestionCards, questionAnswer } from './QuestionCards';
import { click, press, render } from './testDom';

const card: QuestionCard = {
  id: 'q1',
  flightId: 'f1',
  member: 'api',
  askedAt: 1,
  questions: [
    {
      question: 'Which database?',
      header: 'Database',
      options: [{ label: 'Postgres' }, { label: 'SQLite' }],
    },
    {
      question: 'Which checks?',
      options: [{ label: 'lint' }, { label: 'test' }],
      multiSelect: true,
    },
  ],
};

describe('question cards (#637)', () => {
  it('builds an answer only once every question has one', () => {
    expect(questionAnswer(card.questions, {})).toBeNull();
    expect(
      questionAnswer(card.questions, {
        'Which database?': { labels: ['SQLite'], other: null },
        'Which checks?': { labels: [], other: '  none  ' },
      }),
    ).toEqual({
      answers: { 'Which database?': { labels: ['SQLite'] }, 'Which checks?': { other: 'none' } },
    });
    expect(
      questionAnswer(card.questions, {
        'Which database?': { labels: ['SQLite'], other: null },
        'Which checks?': { labels: [], other: ' ' },
      }),
    ).toBeNull();
  });

  it('sends the picks of every question with Answer', () => {
    const onAnswer = vi.fn(async () => {});
    const { host } = render(<QuestionCards cards={[card]} onAnswer={onAnswer} />);
    const option = (text: string) =>
      [...host.querySelectorAll('label')]
        .find((l) => l.textContent?.startsWith(text))
        ?.querySelector('input') as HTMLInputElement;
    const answer = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === 'Answer',
    ) as HTMLButtonElement;
    expect(answer.disabled).toBe(true);
    click(option('Postgres'));
    click(option('lint'));
    click(option('test'));
    expect(answer.disabled).toBe(false);
    click(answer);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('q1', {
      answers: {
        'Which database?': { labels: ['Postgres'] },
        'Which checks?': { labels: ['lint', 'test'] },
      },
    });
  });
  it('joins the cards the keyboard reaches: the next card hotkey, Up and Down, and a name (#651)', () => {
    render(
      <>
        <QuestionCards cards={[card]} onAnswer={async () => {}} />
        <PermissionCards
          name="Flights"
          cards={[
            {
              id: 'p1',
              flightId: 'f2',
              member: 'web',
              tool: 'Bash',
              summary: 'npm test',
              askedAt: 2,
            },
          ]}
          onAnswer={async () => {}}
        />
      </>,
    );
    const question = document.querySelector<HTMLElement>('.question-card');
    const permission = document.querySelector<HTMLElement>('.permission-card');
    expect(question?.getAttribute('aria-label')).toBe('api asks you: Which database? (and 1 more)');
    expect(focusFirstCard()).toBe(true);
    expect(document.activeElement).toBe(question);
    press(question as HTMLElement, 'ArrowDown');
    expect(document.activeElement).toBe(permission);
    press(permission as HTMLElement, 'ArrowUp');
    expect(document.activeElement).toBe(question);
  });
});
