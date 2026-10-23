// Form state helpers: values by path ("plants.0.billing.city"), the fields
// a person has left (so errors appear once they move on), and the server's
// own messages per field.

import { useState } from 'react';

export function getAt(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o === null || o === undefined ? undefined : (o as Record<string, unknown>)[k]), obj);
}

export function setAt<T>(obj: T, path: string, value: unknown): T {
  const [head, ...rest] = path.split('.');
  const key = head!;
  if (Array.isArray(obj)) {
    const copy = [...obj];
    copy[Number(key)] = rest.length ? setAt(copy[Number(key)], rest.join('.'), value) : value;
    return copy as T;
  }
  const o = (obj ?? {}) as Record<string, unknown>;
  return { ...o, [key]: rest.length ? setAt(o[key], rest.join('.'), value) : value } as T;
}

export interface FormApi<T> {
  value: T;
  set: (path: string, v: unknown) => void;
  replace: (v: T) => void;
  /** What to show under a field: the server's message, else the form's own once the field was left or Save was pressed. */
  error: (path: string) => string | undefined;
  touch: (path: string) => void;
  setServerErrors: (e: Record<string, string>) => void;
  submitted: boolean;
  setSubmitted: (b: boolean) => void;
}

export function useForm<T>(initial: T, check: (v: T) => Record<string, string>): FormApi<T> & { clientErrors: Record<string, string> } {
  const [value, setValue] = useState<T>(initial);
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [server, setServer] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState(false);
  const clientErrors = check(value);
  return {
    value,
    clientErrors,
    set: (path, v) => {
      setValue((cur) => setAt(cur, path, v));
      setServer((s) => {
        if (!(path in s)) return s;
        const { [path]: _gone, ...rest } = s;
        void _gone;
        return rest;
      });
    },
    replace: setValue,
    error: (path) => server[path] ?? (touched.has(path) || submitted ? clientErrors[path] : undefined),
    touch: (path) => setTouched((t) => (t.has(path) ? t : new Set(t).add(path))),
    setServerErrors: setServer,
    submitted,
    setSubmitted,
  };
}
