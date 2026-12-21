"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import type { FormField, FormTheme } from "@bis/db";
import { labelParts } from "@/lib/forms/linkify";
import { HONEYPOT_FIELD, RENDER_TOKEN_FIELD } from "@/lib/forms/guards";
import type { PublicStrings } from "@/lib/forms/public-strings";
import { IDLE, type SubmitResult } from "./submit-result";

// redirectUrl is operator-configured free text (the form's success redirect
// setting), not something either the standalone page or the iframe embed can
// trust blindly — only ever hand off http(s); anything else (e.g. a
// `javascript:` URL) is dropped rather than executed or forwarded to the
// embed script. Shared so both destinations apply the identical rule instead
// of duplicating the literal comparison.
function isSafeRedirectUrl(url: string): boolean {
  let scheme: string | null = null;
  try {
    scheme = new URL(url, window.location.href).protocol;
  } catch {
    scheme = null;
  }
  return scheme === "http:" || scheme === "https:";
}

export function PublicForm({
  fields,
  theme,
  locale,
  strings,
  renderToken,
  attribution,
  action,
}: {
  fields: FormField[];
  theme: FormTheme;
  locale: "en" | "es";
  strings: PublicStrings;
  renderToken: string;
  attribution: string;
  action: (prev: SubmitResult, formData: FormData) => Promise<SubmitResult>;
}) {
  const [state, formAction, pending] = useActionState(action, IDLE);
  // Survives the post-action form reset — see the note on `Field` below.
  const [values, setValues] = useState<Record<string, string>>({});
  const rootRef = useRef<HTMLDivElement>(null);

  // `app/f/layout.tsx` cannot read `?locale=` (no access to searchParams in a
  // root layout) and the locale can also be overridden per-request by that
  // query param, so the server always emits `<html lang="en">`. This corrects
  // it after hydration for whichever locale actually resolved — screen readers
  // and translation tooling see the honest language, just one tick late. The
  // server-emitted value is the known, accepted gap here, not something this
  // effect can close.
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // Report height to the embedding page. The iframe cannot size itself, so
  // without this the form is either clipped or floats in dead space.
  //
  // Measured to the form's BOTTOM EDGE IN THE DOCUMENT, not to its own height
  // — the booking page's rule, for the booking page's reason. The brand header
  // is a sibling rendered by page.tsx, above this node, so an element-height
  // measurement leaves it out, and embed.js assigns the posted number
  // outright. That under-reported every embedded form by the header's height
  // and clipped its Submit button: 34px short on bis-rgv.com/contact, the
  // button's bottom edge cut off, in production. NOT <main> either: its
  // min-height:100vh is the iframe's own height, and posting that back grows
  // the frame without bound.
  useEffect(() => {
    const node = rootRef.current;
    if (!node || window.parent === window) return;
    const post = () => {
      const bottom = node.getBoundingClientRect().bottom + window.scrollY;
      // Zero means layout has not happened yet, not that the form is empty;
      // posting it would collapse the host's frame to 8px for a tick.
      if (bottom <= 0) return;
      window.parent.postMessage({ type: "bis-form-height", height: bottom + 8 }, "*");
    };
    post();
    const observer = new ResizeObserver(post);
    observer.observe(node);
    // The brand row too: a logo stored without its size (any uploaded before
    // 2026-12-21) reserves no box, so the row grows when the image loads,
    // after this first ran, and pushes the form down with it.
    // Scoped to the form's own parent, where page.tsx renders the header.
    const brand = node.parentElement?.querySelector(".bis-brand");
    if (brand) observer.observe(brand);
    return () => observer.disconnect();
  }, [state.status]);

  // A redirect fired inside a 300px iframe navigates the iframe, not the page.
  useEffect(() => {
    if (state.status !== "success" || !state.redirectUrl) return;
    // Gate both destinations on the same check: don't post a message the
    // embed script will only discard, and don't navigate the standalone page
    // to a scheme it shouldn't. This is also the backstop if a future embed
    // consumer ever forgets to check the scheme on its own side.
    if (!isSafeRedirectUrl(state.redirectUrl)) return;
    if (window.parent !== window) {
      window.parent.postMessage({ type: "bis-form-redirect", url: state.redirectUrl }, "*");
    } else {
      window.location.href = state.redirectUrl;
    }
  }, [state]);

  // Tell the host page a submission just went through, so it can count the
  // conversion in its own analytics. The iframe boundary otherwise makes the
  // lead invisible to the host — which is fine for the lead (it is in the
  // CRM) and not fine for a marketing site whose one number is "leads".
  // `"*"` is acceptable outbound for the same reason the height message
  // uses it: the payload carries nothing, and the host's listener is the
  // side that must be strict about source and origin.
  useEffect(() => {
    if (state.status !== "success" || window.parent === window) return;
    window.parent.postMessage({ type: "bis-form-submitted" }, "*");
  }, [state.status]);

  const errors = state.status === "invalid" ? state.fieldErrors : {};

  return (
    <div
      ref={rootRef}
      className="bis-form"
      style={{
        // The account's tokens — accent, corners, typeface, surfaces — are
        // emitted once on <main> by page.tsx and inherit down here. They are
        // deliberately NOT re-emitted on this element: an inline custom
        // property set here would outrank the `prefers-color-scheme: dark`
        // rule that a `follow` tenant's page carries, and that tenant's form
        // would stay light on a dark device with everything appearing to work.
        //
        // This stays because it is the form's own setting, not the account's:
        // the host page owns the backdrop when the operator says so.
        background: theme.transparentBackground ? "transparent" : undefined,
      } as React.CSSProperties}
    >
      {state.status === "success" ? (
        <p role="status" className="bis-form-success">{state.message}</p>
      ) : (
        <form action={formAction} noValidate>
          <input type="hidden" name="locale" value={locale} />
          <input type="hidden" name="attribution" value={attribution} />
          <input type="hidden" name={RENDER_TOKEN_FIELD} value={renderToken} />
          {/* Off-screen rather than display:none — some bots skip hidden
              inputs but fill anything they can find in the DOM. */}
          <div className="bis-form-hp" aria-hidden>
            <label htmlFor={HONEYPOT_FIELD}>{strings.honeypot}</label>
            <input id={HONEYPOT_FIELD} name={HONEYPOT_FIELD} type="text" tabIndex={-1}
                   autoComplete="off" />
          </div>

          {fields.map((field) => (
            <Field key={field.key} field={field} error={errors[field.key]} strings={strings}
                   value={values[field.key] ?? ""}
                   onValueChange={(v) => setValues((c) => ({ ...c, [field.key]: v }))} />
          ))}

          {state.status === "invalid" && state.formError ? (
            <p role="alert" className="bis-form-error">{state.formError}</p>
          ) : null}

          {state.status === "error" ? (
            <p role="alert" className="bis-form-error">{strings.unavailable}</p>
          ) : null}

          <button type="submit" disabled={pending} className="bis-form-submit">
            {pending ? strings.submitting : strings.submit}
          </button>
        </form>
      )}
    </div>
  );
}

/**
 * CONTROLLED, and that is load-bearing rather than style.
 *
 * React resets a form once its action settles — `useActionState`'s dispatch is
 * still an action-prop function, so this form resets too — and `noValidate`
 * above means SERVER validation is the only gate, so "invalid" is the normal
 * path, not an edge case. Uncontrolled fields therefore wiped everything the
 * visitor had typed at the exact moment the page told them to fix one field.
 * That is a lead lost, on the one surface in this product a stranger uses
 * once and does not retry.
 *
 * Controlled inputs are immune: React keeps `defaultValue` in lockstep with
 * the controlled value on every render, so the reset restores what is already
 * there. It also costs no progressive enhancement — without JS the page never
 * hydrates and the browser submits the fields natively as before.
 */
function Field({
  field, error, strings, value, onValueChange,
}: {
  field: FormField; error?: string; strings: PublicStrings;
  value: string; onValueChange: (value: string) => void;
}) {
  const id = `f_${field.key}`;
  const described = error ? `${id}_err` : undefined;

  if (field.kind === "consent") {
    return (
      <div className="bis-form-row bis-form-consent">
        {/* A checkbox submits its `value` only when checked, so consent rides
            on `checked` and keeps "on" as the submitted value it always had. */}
        <input id={id} name={field.key} type="checkbox" aria-describedby={described}
               checked={value === "on"}
               onChange={(e) => onValueChange(e.target.checked ? "on" : "")} />
        {/* The label is rendered in PARTS so a bare https URL inside it
            becomes a real link. An SMS opt-in disclosure has to reach the
            sender's privacy policy — TCR requires it and A2P campaign vetting
            reads this very form as the evidence — and this form runs in an
            iframe on the client's site, so the host page's own footer link is
            not on screen next to the checkbox. Nothing is rewritten: the
            label is stored verbatim as the consent record, and labelParts
            only decides what is a link on screen (lib/forms/linkify.ts). */}
        <label htmlFor={id}>
          {labelParts(field.label).map((part, i) => (
            part.kind === "link"
              ? (
                <a key={i} href={part.value} target="_blank" rel="noreferrer noopener"
                   className="bis-form-link">{part.value}</a>
              )
              : <span key={i}>{part.value}</span>
          ))}
        </label>
        {error ? <p id={described} role="alert" className="bis-form-error">{error}</p> : null}
      </div>
    );
  }

  const isMessage = field.kind === "message";
  return (
    <div className="bis-form-row">
      <label htmlFor={id}>
        {field.label}
        {field.required ? null : <span className="bis-form-optional"> ({strings.optional})</span>}
      </label>
      {isMessage ? (
        <textarea id={id} name={field.key} rows={4} placeholder={field.placeholder}
                  aria-describedby={described} aria-invalid={error ? true : undefined}
                  value={value} onChange={(e) => onValueChange(e.target.value)} />
      ) : (
        <input id={id} name={field.key}
               type={field.kind === "core.email" ? "email" : field.kind === "core.phone" ? "tel" : "text"}
               placeholder={field.placeholder} aria-describedby={described}
               aria-invalid={error ? true : undefined}
               value={value} onChange={(e) => onValueChange(e.target.value)} />
      )}
      {error ? <p id={described} role="alert" className="bis-form-error">{error}</p> : null}
    </div>
  );
}
