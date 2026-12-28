'use client';

import Link from 'next/link';
import { useId, useRef, useState, type FormEvent } from 'react';
import { parseRich } from '@flatrimony/client';
import { Icon } from './icons';
import {
  parseWaitlistContact,
  WAITLIST_BUDGETS,
  WAITLIST_PERSONAS,
  type WaitlistBudget,
  type WaitlistPersona,
} from '@flatrimony/shared';

export interface WaitlistCopy {
  persona: string;
  personas: Record<WaitlistPersona, string>;
  area: string;
  areaChoose: string;
  areaOther: string;
  budget: string;
  budgetChoose: string;
  budgets: Record<WaitlistBudget, string>;
  contact: string;
  contactPlaceholder: string;
  contactInvalid: string;
  personaRequired: string;
  submit: string;
  sending: string;
  notice: string;
  successBody: string;
  rateLimited: string;
  failed: string;
  website: string;
  optional: string;
}

const OTHER = 'other';

/**
 * The waitlist form (W01; T0.4). Posts through the web server (/api/v1/waitlist), so the API
 * counts the visitor's own IP. The answer is the same for a new or a repeated contact.
 */
export function WaitlistForm({
  locale,
  areas,
  copy,
}: {
  locale: 'en' | 'hi';
  /** Grouped by city, in the order to show them. */
  areas: { city: string; areas: { slug: string; name: string }[] }[];
  copy: WaitlistCopy;
}) {
  const id = useId();
  const [persona, setPersona] = useState<WaitlistPersona | null>(null);
  const [area, setArea] = useState('');
  const [budget, setBudget] = useState('');
  const [contact, setContact] = useState('');
  const [errors, setErrors] = useState<{ persona?: string; contact?: string; form?: string }>({});
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle');
  const website = useRef<HTMLInputElement>(null);
  const done = useRef<HTMLParagraphElement>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const next: typeof errors = {};
    if (!persona) next.persona = copy.personaRequired;
    // The API still takes a mobile number; this form asks for an email only, for now.
    if (parseWaitlistContact(contact)?.kind !== 'email') next.contact = copy.contactInvalid;
    setErrors(next);
    if (next.persona || next.contact) {
      document.getElementById(next.persona ? `${id}-persona-0` : `${id}-contact`)?.focus();
      return;
    }
    setState('sending');
    try {
      const res = await fetch('/api/v1/waitlist', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          contact,
          persona,
          areaSlug: area && area !== OTHER ? area : null,
          budget: budget || null,
          locale,
          ...(website.current?.value ? { website: website.current.value } : {}),
        }),
      });
      if (res.status === 202) {
        setState('done');
        requestAnimationFrame(() => done.current?.focus());
        return;
      }
      if (res.status === 422) setErrors({ contact: copy.contactInvalid });
      else setErrors({ form: res.status === 429 ? copy.rateLimited : copy.failed });
    } catch {
      setErrors({ form: copy.failed });
    }
    setState('idle');
  }

  if (state === 'done')
    return (
      <div className="waitlist-done" data-testid="waitlist-done">
        <Icon name="checkCircle" size={20} />
        <p ref={done} tabIndex={-1} role="status">
          {copy.successBody}
        </p>
      </div>
    );

  return (
    <form className="waitlist-form" onSubmit={(e) => void submit(e)} noValidate>
      <fieldset className="waitlist-personas">
        <legend>{copy.persona}</legend>
        <div className="chips">
          {WAITLIST_PERSONAS.map((p, i) => (
            <label key={p} className={`chip${persona === p ? ' chip-on' : ''}`}>
              <input
                id={`${id}-persona-${i}`}
                type="radio"
                name="persona"
                value={p}
                checked={persona === p}
                required
                aria-invalid={errors.persona ? true : undefined}
                aria-describedby={errors.persona ? `${id}-persona-error` : undefined}
                onChange={() => {
                  setPersona(p);
                  setErrors((e) => ({ ...e, persona: undefined }));
                }}
              />
              {copy.personas[p]}
            </label>
          ))}
        </div>
        {errors.persona ? (
          <p id={`${id}-persona-error`} className="field-error" role="alert">
            {errors.persona}
          </p>
        ) : null}
      </fieldset>

      <div className="field">
        <label htmlFor={`${id}-area`}>
          {copy.area} <span className="optional">{copy.optional}</span>
        </label>
        <select id={`${id}-area`} value={area} onChange={(e) => setArea(e.target.value)}>
          <option value="">{copy.areaChoose}</option>
          {areas.map((group) => (
            <optgroup key={group.city} label={group.city}>
              {group.areas.map((a) => (
                <option key={a.slug} value={a.slug}>
                  {a.name}
                </option>
              ))}
            </optgroup>
          ))}
          <option value={OTHER}>{copy.areaOther}</option>
        </select>
      </div>

      <div className="field">
        <label htmlFor={`${id}-budget`}>
          {copy.budget} <span className="optional">{copy.optional}</span>
        </label>
        <select id={`${id}-budget`} value={budget} onChange={(e) => setBudget(e.target.value)}>
          <option value="">{copy.budgetChoose}</option>
          {WAITLIST_BUDGETS.map((b) => (
            <option key={b} value={b}>
              {copy.budgets[b]}
            </option>
          ))}
        </select>
      </div>

      <div className="field">
        <label htmlFor={`${id}-contact`}>{copy.contact}</label>
        <input
          id={`${id}-contact`}
          type="text"
          inputMode="text"
          autoComplete="email"
          required
          placeholder={copy.contactPlaceholder}
          value={contact}
          maxLength={254}
          onChange={(e) => setContact(e.target.value)}
          aria-invalid={errors.contact ? true : undefined}
          aria-describedby={errors.contact ? `${id}-contact-error` : undefined}
        />
        {errors.contact ? (
          <p id={`${id}-contact-error`} className="field-error" role="alert">
            {errors.contact}
          </p>
        ) : null}
      </div>

      {/* People never see this field; bots fill it in and their entries are dropped. */}
      <div className="waitlist-trap" aria-hidden="true">
        <label>
          {copy.website}
          {/* A meaningless name and ignore hints, so autofill and password managers leave it. */}
          <input
            ref={website}
            type="text"
            name="hp_x1"
            tabIndex={-1}
            autoComplete="off"
            data-1p-ignore=""
            data-lpignore="true"
            data-form-type="other"
          />
        </label>
      </div>

      {errors.form ? (
        <p className="field-error" role="alert">
          {errors.form}
        </p>
      ) : null}

      <button
        type="submit"
        className="waitlist-submit"
        disabled={state === 'sending'}
        data-testid="waitlist-submit"
      >
        <span>{state === 'sending' ? copy.sending : copy.submit}</span>
        <Icon name="arrowRight" size={18} />
      </button>
      <p className="waitlist-notice">
        <Icon name="shieldCheck" size={16} />
        <span>
          {parseRich(copy.notice, ['privacy']).map((part, i) =>
            part.tag === 'privacy' ? (
              <Link key={i} href={`/${locale}/privacy`}>
                {part.text}
              </Link>
            ) : (
              <span key={i}>{part.text}</span>
            ),
          )}
        </span>
      </p>
    </form>
  );
}
