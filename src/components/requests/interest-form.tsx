"use client";

import { type FormEvent, useState, useTransition } from "react";
import {
  type InterestFormState,
  saveInterestAction,
  setVirtualOnlyAction,
  withdrawInterestAction,
} from "@/app/(portal)/requests/interest-actions";
import { Button } from "@/components/ui/button";
import {
  describe,
  FieldShell,
  Notice,
  Textarea,
  TextInput,
} from "@/components/workspace/form-controls";

// The "register your interest" form (2 Dec). Like the other forms it calls its server action from a submit handler.

export interface InterestDefaults {
  contactName: string;
  contactEmail: string;
  organisation: string;
  role: string;
  note: string;
}

export function InterestForm({
  projectId,
  defaults,
  interestId,
  idPrefix = "interest",
}: {
  projectId: string;
  defaults: InterestDefaults;
  /** The investor's active expression of interest in this project, if any. */
  interestId: string | null;
  idPrefix?: string;
}) {
  const [state, setState] = useState<InterestFormState>({});
  const [pending, startTransition] = useTransition();
  const errors = state.fieldErrors ?? {};
  const id = (name: string) => `${idPrefix}-${name}`;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(async () =>
      setState(await saveInterestAction(projectId, data)),
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <FieldShell
          id={id("name")}
          label="Contact name"
          error={errors.contactName}
        >
          <TextInput
            {...describe(id("name"), undefined, errors.contactName)}
            name="contactName"
            defaultValue={defaults.contactName}
            autoComplete="name"
          />
        </FieldShell>
        <FieldShell
          id={id("email")}
          label="Contact email"
          error={errors.contactEmail}
        >
          <TextInput
            {...describe(id("email"), undefined, errors.contactEmail)}
            name="contactEmail"
            type="email"
            defaultValue={defaults.contactEmail}
            autoComplete="email"
          />
        </FieldShell>
        <FieldShell
          id={id("organisation")}
          label="Organisation"
          error={errors.organisation}
        >
          <TextInput
            {...describe(id("organisation"), undefined, errors.organisation)}
            name="organisation"
            defaultValue={defaults.organisation}
            autoComplete="organization"
          />
        </FieldShell>
        <FieldShell id={id("role")} label="Role" error={errors.role}>
          <TextInput
            {...describe(id("role"), undefined, errors.role)}
            name="role"
            defaultValue={defaults.role}
            autoComplete="organization-title"
          />
        </FieldShell>
      </div>
      <FieldShell
        id={id("note")}
        label="Note (optional)"
        hint="For example what you would like to discuss, or when you could meet online."
        error={errors.note}
      >
        <Textarea
          {...describe(
            id("note"),
            "For example what you would like to discuss, or when you could meet online.",
            errors.note,
          )}
          name="note"
          rows={3}
          defaultValue={defaults.note}
        />
      </FieldShell>

      {state.error ? <Notice tone="error">{state.error}</Notice> : null}
      {state.success ? <Notice tone="success">{state.success}</Notice> : null}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending
            ? "Saving…"
            : interestId
              ? "Update my details"
              : "Register my interest"}
        </Button>
        {interestId ? <WithdrawInterestButton interestId={interestId} /> : null}
      </div>
    </form>
  );
}

function WithdrawInterestButton({ interestId }: { interestId: string }) {
  const [state, setState] = useState<InterestFormState>({});
  const [pending, startTransition] = useTransition();
  return (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={pending}
        onClick={() => {
          if (!window.confirm("Withdraw your interest in this project?")) {
            return;
          }
          startTransition(async () =>
            setState(await withdrawInterestAction(interestId)),
          );
        }}
      >
        {pending ? "Withdrawing…" : "Withdraw my interest"}
      </Button>
      {state.error ? <Notice tone="error">{state.error}</Notice> : null}
    </>
  );
}

/** Admins: virtual meetings only (no meeting times at the Summit) or meeting times as usual. */
export function VirtualOnlyForm({
  projectId,
  virtualOnly,
}: {
  projectId: string;
  virtualOnly: boolean;
}) {
  const [state, setState] = useState<InterestFormState>({});
  const [pending, startTransition] = useTransition();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(async () =>
      setState(
        await setVirtualOnlyAction(projectId, data.get("mode") === "virtual"),
      ),
    );
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <fieldset className="flex flex-col gap-2 text-sm">
        <legend className="sr-only">Meetings for this project</legend>
        <label className="flex items-start gap-2">
          <input
            type="radio"
            name="mode"
            value="summit"
            defaultChecked={!virtualOnly}
            className="mt-0.5 size-4 accent-brand-teal"
          />
          <span>
            Meetings at the Summit: investors tick times in the country&apos;s
            blocks (and can also register interest)
          </span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="radio"
            name="mode"
            value="virtual"
            defaultChecked={virtualOnly}
            className="mt-0.5 size-4 accent-brand-teal"
          />
          <span>
            Virtual meetings only: no meeting times; investors register their
            interest
          </span>
        </label>
      </fieldset>
      {state.error ? <Notice tone="error">{state.error}</Notice> : null}
      {state.success ? <Notice tone="success">{state.success}</Notice> : null}
      <div>
        <Button type="submit" variant="outline" disabled={pending}>
          {pending ? "Saving…" : "Save meeting setting"}
        </Button>
      </div>
    </form>
  );
}
