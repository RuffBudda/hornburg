import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError, readable } from './api';

export function useData<T>(path: string | null) {
  const [result, setResult] = useState<{ path: string; data?: T; error?: string; code?: string }>({ path: '' });
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api.get<T>(path, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setResult({ path, data }); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const denied = error instanceof ApiError && [401, 403, 404, 428].includes(error.status);
        setResult((previous) => ({
          path, data: !denied && previous.path === path ? previous.data : undefined,
          error: readable(error), code: error instanceof ApiError ? error.code : undefined,
        }));
      },
    );
    return () => controller.abort();
  }, [path, revision]);
  return { data: result.path === path ? result.data : undefined, error: result.path === path ? result.error : undefined, code: result.path === path ? result.code : undefined, refresh };
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  const lock = useRef(false);
  async function run(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setFailure(undefined);
    try { await work(); } catch (error) { setFailure(error); }
    finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return {
    busy, error: failure === undefined ? '' : readable(failure),
    code: failure instanceof ApiError ? failure.code : undefined, run,
  };
}

export function Notice({ children, kind = 'info' }: { children: ReactNode; kind?: 'error' | 'info' | 'warning' }) {
  return <div className={'notice notice-' + kind} role={kind === 'error' ? 'alert' : 'status'}>{children}</div>;
}

export function ErrorText({ error }: { error?: string }) {
  return error ? <Notice kind="error">{error}</Notice> : null;
}

export function Loading({ error }: { error?: string }) {
  return error ? <ErrorText error={error} /> : <p className="empty" role="status">Loading…</p>;
}

export function label(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1).replaceAll('_', ' ');
}

export function Pill({ value }: { value: string }) {
  return <span className={'pill pill-' + value}>{label(value)}</span>;
}

export function date(value: string | null | undefined, time = false) {
  return value ? new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium', ...(time ? { timeStyle: 'short' } : {}),
  }).format(new Date(value)) : '—';
}

export function bytes(value: number) {
  if (value < 1024) return value + ' B';
  if (value < 1024 ** 2) return (value / 1024).toFixed(1) + ' KB';
  if (value < 1024 ** 3) return (value / 1024 ** 2).toFixed(1) + ' MB';
  return (value / 1024 ** 3).toFixed(1) + ' GB';
}

export function Modal({ title, close, children, className = '' }: {
  title: string; close: () => void; children: ReactNode; className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const node = dialog.current;
    const previous = document.activeElement;
    node?.showModal();
    return () => {
      node?.close();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);
  return <dialog ref={dialog} className={className} aria-labelledby={id} onCancel={(event) => { event.preventDefault(); close(); }}>
    <div className="dialog-heading">
      <h2 id={id}>{title}</h2>
      <button type="button" className="icon-button" onClick={close} aria-label="Close dialog">×</button>
    </div>
    <div className="dialog-body">{children}</div>
  </dialog>;
}

export function Field({ name, children }: { name: string; children: ReactNode }) {
  return <label className="field"><span>{name}</span>{children}</label>;
}

export function CodeField({ autoFocus = false }: { autoFocus?: boolean }) {
  return <Field name="6-digit code">
    <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required autoFocus={autoFocus} />
  </Field>;
}

export function Actions({ children }: { children: ReactNode }) {
  return <div className="actions">{children}</div>;
}

export function Form({ submit, children, className }: {
  submit: (data: FormData) => void; children: ReactNode; className?: string;
}) {
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submit(new FormData(event.currentTarget));
  }
  return <form className={className ?? 'form'} onSubmit={handleSubmit}>{children}</form>;
}

export const value = (data: FormData, key: string) => String(data.get(key) ?? '');

export function NameDialog({ title, button, initial, max = 200, close, save }: {
  title: string; button: string; initial?: string; max?: number; close: () => void; save: (name: string) => Promise<void>;
}) {
  const action = useAction();
  return <Modal title={title} close={close}>
    <Form submit={(data) => void action.run(async () => { await save(value(data, 'name').trim()); close(); })}>
      <Field name="Name"><input name="name" defaultValue={initial} required maxLength={max} autoFocus /></Field>
      <ErrorText error={action.error} />
      <Actions><button type="button" onClick={close}>Cancel</button><button className="primary" disabled={action.busy}>{button}</button></Actions>
    </Form>
  </Modal>;
}

export function ShareLink({ title, token, close }: { title: string; token: string | null; close: () => void }) {
  const [copied, setCopied] = useState(false);
  const action = useAction();
  const link = token ? new URL('/set-password?token=' + encodeURIComponent(token), location.origin).href : '';
  return <Modal title={title} close={close}>
    {token ? <div className="form">
      <p>Hornburg sends no email. Copy this link and pass it on to the recipient yourself.</p>
      <Field name="One-time link"><input readOnly value={link} onFocus={(event) => event.target.select()} /></Field>
      <ErrorText error={action.error && 'Clipboard access failed. Select the link and copy it manually.'} />
      <Actions><button onClick={close}>Done</button><button className="primary" disabled={action.busy} onClick={() => void action.run(async () => {
        await navigator.clipboard.writeText(link);
        setCopied(true);
      })}>{copied ? 'Copied' : 'Copy link'}</button></Actions>
    </div> : <div className="form">
      <p>This person already has an account and can sign in.</p><Actions><button className="primary" onClick={close}>Done</button></Actions>
    </div>}
  </Modal>;
}

export function Table({ headings, children, name }: { headings: string[]; children: ReactNode; name: string }) {
  return <div className="table-scroll" tabIndex={0} role="region" aria-label={name}>
    <table><thead><tr>{headings.map((heading) => <th key={heading} scope="col">{heading}</th>)}</tr></thead><tbody>{children}</tbody></table>
  </div>;
}

export function CsvButton({ path, filename, children = 'Export CSV' }: { path: string; filename: string; children?: ReactNode }) {
  const action = useAction();
  return <div className="export-control">
    <button type="button" disabled={action.busy} onClick={() => void action.run(() => api.csv(path, filename))}>{children}</button>
    <ErrorText error={action.error} />
  </div>;
}

export interface RowAction {
  text: string;
  run: () => void;
  disabled?: boolean;
}

export function RowMenu({ name, items }: { name: string; items: RowAction[] }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  return <>
    <button type="button" ref={trigger} popoverTarget={id} aria-label={'Actions for ' + name}
      disabled={items.every((item) => item.disabled)}>Actions <span aria-hidden="true">▾</span></button>
    <div id={id} ref={menu} className="action-menu" popover="auto" role="group" aria-label={'Actions for ' + name} onToggle={(event) => {
      if (event.newState !== 'open' || !trigger.current) return;
      const bounds = trigger.current.getBoundingClientRect();
      const panel = event.currentTarget;
      const left = Math.max(8, Math.min(bounds.right - panel.offsetWidth, document.documentElement.clientWidth - panel.offsetWidth - 8));
      const top = bounds.bottom + panel.offsetHeight + 8 <= window.innerHeight
        ? bounds.bottom + 4 : Math.max(8, bounds.top - panel.offsetHeight - 4);
      panel.style.left = left + 'px';
      panel.style.top = top + 'px';
    }}>
      {items.map((item) => <button type="button" key={item.text} disabled={item.disabled} onClick={() => {
        menu.current?.hidePopover();
        trigger.current?.focus();
        item.run();
      }}>{item.text}</button>)}
    </div>
  </>;
}
