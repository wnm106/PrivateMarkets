'use client';

import { useState } from 'react';
import type { ChatQuestion } from '@/lib/markdown';

/** The picked labels as the one message sent back, in the order they were offered. */
export function multiChoiceAnswer(choices: readonly string[], picked: ReadonlySet<string>): string {
  return choices.filter((choice) => picked.has(choice)).join(', ');
}

interface CardAnswer {
  picked: Set<string>;
  typed: string;
}

function hasChoices(question: ChatQuestion): question is ChatQuestion & { choices: string[] } {
  return !!question.choices && question.choices.length >= 2;
}

/** One card's answer as text: the picked labels, then anything typed. Empty when unanswered. */
function cardAnswerText(question: ChatQuestion, answer: CardAnswer | undefined): string {
  if (!answer) return '';
  const picked = hasChoices(question) ? multiChoiceAnswer(question.choices, answer.picked) : '';
  return [picked, answer.typed.trim()].filter(Boolean).join(', ');
}

/** Every answered card as one message, one line per question. */
export function cardsMessage(questions: readonly ChatQuestion[], answers: readonly (CardAnswer | undefined)[]): string {
  return questions
    .map((question, index) => {
      const text = cardAnswerText(question, answers[index]);
      return text ? `${question.prompt} ${text}` : '';
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * The questions the assistant asked, shown under its reply.
 * - One pick-one question: a row of chips, and a click sends that label.
 * - One pick-any question (multiple): checkboxes and a Send button.
 * - One question with no choices: the prompt, answered in the message box.
 * - Two or more questions: a card for each, answered together with one Send.
 */
export function ChatQuestionChoices({
  questions,
  disabled,
  onAnswer,
}: {
  questions: ChatQuestion[];
  disabled: boolean;
  onAnswer: (text: string) => void;
}) {
  if (questions.length === 0) return null;
  if (questions.length > 1) return <QuestionCards questions={questions} disabled={disabled} onAnswer={onAnswer} />;
  return <SingleQuestion question={questions[0]} disabled={disabled} onAnswer={onAnswer} />;
}

function SingleQuestion({ question, disabled, onAnswer }: { question: ChatQuestion; disabled: boolean; onAnswer: (text: string) => void }) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const choices = hasChoices(question) ? question.choices : null;

  return (
    <div className={`chat-slot-question${choices ? '' : ' chat-slot-question-open'}`}>
      <p className="chat-slot-question-prompt">
        {question.prompt}
        {choices && question.multiple && <span className="chat-slot-question-hint"> Pick all that apply.</span>}
      </p>
      {choices && !question.multiple && (
        <div className="chat-choice-chips" role="group" aria-label={question.prompt}>
          {choices.map((choice) => (
            <button key={choice} type="button" className="chat-choice-chip" disabled={disabled} onClick={() => onAnswer(choice)}>
              {choice}
            </button>
          ))}
        </div>
      )}
      {choices && question.multiple && (
        <form
          className="chat-choice-multi"
          onSubmit={(event) => {
            event.preventDefault();
            if (disabled || picked.size === 0) return;
            onAnswer(multiChoiceAnswer(choices, picked));
          }}
        >
          <ChoiceChecks question={question} choices={choices} picked={picked} disabled={disabled} onChange={setPicked} />
          <div className="chat-choice-multi-foot">
            <button type="submit" className="btn btn-primary btn-sm" disabled={disabled || picked.size === 0}>
              {picked.size > 1 ? `Send ${picked.size} answers` : 'Send answer'}
            </button>
            <span className="chat-choice-multi-note">
              {picked.size === 0 ? 'Tick one or more, or type your own answer below.' : multiChoiceAnswer(choices, picked)}
            </span>
          </div>
        </form>
      )}
    </div>
  );
}

function ChoiceChecks({
  question,
  choices,
  picked,
  disabled,
  onChange,
}: {
  question: ChatQuestion;
  choices: string[];
  picked: Set<string>;
  disabled: boolean;
  onChange: (next: Set<string>) => void;
}) {
  return (
    <div className="chat-choice-checks" role="group" aria-label={question.prompt}>
      {choices.map((choice) => (
        <label key={choice} className={`chat-choice-check${picked.has(choice) ? ' is-picked' : ''}`}>
          <input
            type="checkbox"
            checked={picked.has(choice)}
            disabled={disabled}
            onChange={() => {
              const next = new Set(picked);
              if (next.has(choice)) next.delete(choice);
              else next.add(choice);
              onChange(next);
            }}
          />
          <span>{choice}</span>
        </label>
      ))}
    </div>
  );
}

function QuestionCards({ questions, disabled, onAnswer }: { questions: ChatQuestion[]; disabled: boolean; onAnswer: (text: string) => void }) {
  const [answers, setAnswers] = useState<CardAnswer[]>(() => questions.map(() => ({ picked: new Set<string>(), typed: '' })));
  const set = (index: number, change: Partial<CardAnswer>) =>
    setAnswers((prev) => prev.map((answer, i) => (i === index ? { ...answer, ...change } : answer)));
  const answered = questions.filter((question, index) => cardAnswerText(question, answers[index])).length;

  return (
    <form
      className="chat-question-cards"
      aria-label="Questions to answer"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || answered === 0) return;
        onAnswer(cardsMessage(questions, answers));
      }}
    >
      {questions.map((question, index) => {
        const answer = answers[index];
        const choices = hasChoices(question) ? question.choices : null;
        const done = !!cardAnswerText(question, answer);
        return (
          <fieldset key={question.prompt} className={`chat-question-card${done ? ' is-answered' : ''}`} disabled={disabled}>
            <legend className="chat-question-card-head">
              <span className="chat-question-card-num" aria-hidden="true">{index + 1}</span>
              <span className="chat-question-card-prompt">{question.prompt}</span>
              {choices && question.multiple && <span className="chat-slot-question-hint">Pick all that apply.</span>}
            </legend>
            {choices && question.multiple && (
              <ChoiceChecks question={question} choices={choices} picked={answer.picked} disabled={disabled} onChange={(picked) => set(index, { picked })} />
            )}
            {choices && !question.multiple && (
              <div className="chat-choice-chips" role="radiogroup" aria-label={question.prompt}>
                {choices.map((choice) => {
                  const on = answer.picked.has(choice);
                  return (
                    <button
                      key={choice}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      className={`chat-choice-chip${on ? ' is-picked' : ''}`}
                      onClick={() => set(index, { picked: on ? new Set() : new Set([choice]), typed: on ? answer.typed : '' })}
                    >
                      {choice}
                    </button>
                  );
                })}
              </div>
            )}
            <input
              type="text"
              className="chat-question-card-input"
              value={answer.typed}
              placeholder={choices ? (question.multiple ? 'Add another answer' : 'Or type your own answer') : 'Type your answer'}
              aria-label={`${question.prompt}${choices ? ' (your own answer)' : ''}`}
              maxLength={400}
              onChange={(event) =>
                set(index, choices && !question.multiple && event.target.value ? { typed: event.target.value, picked: new Set() } : { typed: event.target.value })
              }
            />
          </fieldset>
        );
      })}
      <div className="chat-choice-multi-foot">
        <button type="submit" className="btn btn-primary btn-sm" disabled={disabled || answered === 0}>
          Send answers
        </button>
        <span className="chat-choice-multi-note">
          {answered === questions.length
            ? `All ${questions.length} answered.`
            : `${answered} of ${questions.length} answered. You can send what you have.`}
        </span>
      </div>
    </form>
  );
}
