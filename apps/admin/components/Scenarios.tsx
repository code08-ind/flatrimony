'use client';
import { useState } from 'react';
import type { z } from 'zod';
import {
  ENUMS,
  ScenarioQuestionCreate,
  type AdminScenarioList,
  type AdminScenarioQuestion,
} from '@flatrimony/shared';
import { act, Loaded, ReasonForm, useLoad } from './ui';

type Question = AdminScenarioQuestion;
type Fields = Omit<Question, 'answers'>;

const BLANK: Fields = {
  id: '',
  attribute: 'cleaning',
  promptEn: '',
  promptHi: '',
  options: [
    { id: '', labelEn: '', labelHi: '', value: 1 },
    { id: '', labelEn: '', labelHi: '', value: 0 },
  ],
  sortOrder: 10,
  isActive: true,
};

/**
 * Scenario questions (FR-ADM-07, FR-BIO-06; admins): the "what would you do" questions members
 * answer, in English and Hindi, each option placed on the habit's scale (0–1) for matching.
 * Every change needs a reason (audited). An option members chose cannot be removed: turn the
 * question off instead.
 */
export function ScenarioQuestions() {
  const { state, reload } = useLoad<z.infer<typeof AdminScenarioList>>('/scenario-questions');
  const [adding, setAdding] = useState(false);
  return (
    <section className="card" aria-labelledby="scenarios-title" data-testid="scenarios">
      <h2 id="scenarios-title">Scenario questions</h2>
      <p className="muted small">
        The questions members answer on their Flat Biodata. Each option sits on the habit&apos;s
        scale from 0 to 1, which matching compares. The apps pick up changes within five minutes.
      </p>
      <Loaded state={state}>
        {(d) =>
          d.data.length ? (
            <ul className="stack">
              {d.data.map((q) => (
                <ScenarioRow key={q.id} q={q} done={reload} />
              ))}
            </ul>
          ) : (
            <p className="muted small">None yet.</p>
          )
        }
      </Loaded>
      {adding ? (
        <ScenarioForm
          initial={BLANK}
          create
          onCancel={() => setAdding(false)}
          done={() => {
            setAdding(false);
            reload();
          }}
        />
      ) : (
        <button
          type="button"
          className="secondary"
          onClick={() => setAdding(true)}
          data-testid="scenario-add"
        >
          Add a question
        </button>
      )}
    </section>
  );
}

function ScenarioRow({ q, done }: { q: Question; done: () => void }) {
  const [editing, setEditing] = useState(false);
  return (
    <li className="stack" data-testid={`scenario-${q.id}`}>
      <p>
        <strong>{q.promptEn}</strong> {!q.isActive && <span className="tag">off</span>}
        <br />
        <span className="muted small">
          {q.promptHi} · <code>{q.id}</code> · {q.attribute} · {q.answers} answered
        </span>
      </p>
      <ul className="plain small">
        {q.options.map((o) => (
          <li key={o.id}>
            {o.labelEn} / {o.labelHi} <span className="muted">· {o.value}</span>
          </li>
        ))}
      </ul>
      {editing ? (
        <ScenarioForm
          initial={q}
          onCancel={() => setEditing(false)}
          done={() => {
            setEditing(false);
            done();
          }}
        />
      ) : (
        <button type="button" className="secondary" onClick={() => setEditing(true)}>
          Edit
        </button>
      )}
    </li>
  );
}

function ScenarioForm({
  initial,
  create = false,
  onCancel,
  done,
}: {
  initial: Fields;
  create?: boolean;
  onCancel: () => void;
  done: () => void;
}) {
  const [f, setF] = useState<Fields>({
    id: initial.id,
    attribute: initial.attribute,
    promptEn: initial.promptEn,
    promptHi: initial.promptHi,
    options: initial.options.map((o) => ({ ...o })),
    sortOrder: initial.sortOrder,
    isActive: initial.isActive,
  });
  const set = <K extends keyof Fields>(k: K, v: Fields[K]) => setF((x) => ({ ...x, [k]: v }));
  const setOption = (i: number, patch: Partial<Fields['options'][number]>) =>
    set(
      'options',
      f.options.map((o, j) => (j === i ? { ...o, ...patch } : o)),
    );
  const prefix = create ? 'scenario-new' : `scenario-edit-${initial.id}`;

  return (
    <ReasonForm
      label={create ? 'Add question' : 'Save changes'}
      testId={prefix}
      submit={async (reason) => {
        const body = { ...f, reason };
        const checked = ScenarioQuestionCreate.safeParse(body);
        if (!checked.success) {
          const issue = checked.error.issues[0]!;
          return `Check ${issue.path.join(' ')}: ${issue.message}`;
        }
        const { id, ...rest } = checked.data;
        const err = create
          ? await act('/scenario-questions', checked.data)
          : await act(`/scenario-questions/${id}`, rest, 'PUT');
        if (!err) done();
        return err;
      }}
    >
      {create && (
        <label>
          Id (lower case and _, never changes)
          <input
            value={f.id}
            onChange={(e) => set('id', e.target.value.trim())}
            data-testid={`${prefix}-id`}
          />
        </label>
      )}
      <label>
        Habit it measures
        <select
          value={f.attribute}
          onChange={(e) => set('attribute', e.target.value as Fields['attribute'])}
        >
          {ENUMS.lifestyle_attribute.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
      </label>
      <label>
        Question (English)
        <input
          value={f.promptEn}
          maxLength={200}
          onChange={(e) => set('promptEn', e.target.value)}
          data-testid={`${prefix}-prompt-en`}
        />
      </label>
      <label>
        Question (Hindi)
        <input
          value={f.promptHi}
          maxLength={200}
          lang="hi"
          onChange={(e) => set('promptHi', e.target.value)}
          data-testid={`${prefix}-prompt-hi`}
        />
      </label>
      <fieldset className="stack">
        <legend>Options (2 to 5; scale 0 to 1)</legend>
        {f.options.map((o, i) => (
          <div key={i} className="option-row" data-testid={`${prefix}-option-${i}`}>
            <input
              aria-label={`Option ${i + 1} id`}
              placeholder="id"
              value={o.id}
              onChange={(e) => setOption(i, { id: e.target.value.trim() })}
            />
            <input
              aria-label={`Option ${i + 1} in English`}
              placeholder="English"
              value={o.labelEn}
              onChange={(e) => setOption(i, { labelEn: e.target.value })}
            />
            <input
              aria-label={`Option ${i + 1} in Hindi`}
              placeholder="Hindi"
              lang="hi"
              value={o.labelHi}
              onChange={(e) => setOption(i, { labelHi: e.target.value })}
            />
            <input
              aria-label={`Option ${i + 1} on the scale`}
              type="number"
              min={0}
              max={1}
              step={0.01}
              value={o.value}
              onChange={(e) => setOption(i, { value: Number(e.target.value) })}
            />
            {f.options.length > 2 && (
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  set(
                    'options',
                    f.options.filter((_, j) => j !== i),
                  )
                }
              >
                Remove
              </button>
            )}
          </div>
        ))}
        {f.options.length < 5 && (
          <button
            type="button"
            className="secondary"
            onClick={() =>
              set('options', [...f.options, { id: '', labelEn: '', labelHi: '', value: 0.5 }])
            }
          >
            Add an option
          </button>
        )}
      </fieldset>
      <label>
        Order (lower first)
        <input
          type="number"
          min={0}
          max={100}
          value={f.sortOrder}
          onChange={(e) => set('sortOrder', Number(e.target.value))}
        />
      </label>
      <label className="check-row">
        <input
          type="checkbox"
          checked={f.isActive}
          onChange={(e) => set('isActive', e.target.checked)}
        />
        Members see it
      </label>
      <button type="button" className="secondary" onClick={onCancel}>
        Cancel
      </button>
    </ReasonForm>
  );
}
