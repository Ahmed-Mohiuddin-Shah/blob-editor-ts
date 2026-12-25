import { useCallback, useMemo, useRef, useState } from "react";

const MAX_STEPS = 50;

interface State<T> {
  past: T[];
  present: T | null;
  future: T[];
}

export interface History<T> {
  present: T | null;
  /** Latest value, readable from event handlers before React re-renders. */
  current: () => T | null;
  /**
   * Record an edit. Edits in a row with the same `gesture` (a slider drag, one brush stroke, typing
   * in one field) become a single undo step until `commit` is called.
   */
  update: (next: T, gesture?: string) => void;
  commit: () => void;
  undo: () => void;
  redo: () => void;
  reset: (value: T) => void;
  canUndo: boolean;
  canRedo: boolean;
  /** Everything undo or redo can still reach, for dropping unused assets. */
  reachable: () => T[];
}

export function useHistory<T>(initial: T | null = null): History<T> {
  const ref = useRef<State<T>>({ past: [], present: initial, future: [] });
  const gesture = useRef<string | null>(null);
  const [state, setState] = useState(ref.current);

  const set = useCallback((next: State<T>) => {
    ref.current = next;
    setState(next);
  }, []);

  const actions = useMemo(
    () => ({
      current: () => ref.current.present,
      update: (next: T, key?: string) => {
        const { past, present } = ref.current;
        if (next === present) return;
        const joins = key != null && gesture.current === key;
        gesture.current = key ?? null;
        set({
          past: joins || present == null ? past : [...past, present].slice(-MAX_STEPS),
          present: next,
          future: [],
        });
      },
      commit: () => {
        gesture.current = null;
      },
      undo: () => {
        const { past, present, future } = ref.current;
        gesture.current = null;
        if (!past.length || present == null) return;
        set({ past: past.slice(0, -1), present: past[past.length - 1]!, future: [present, ...future] });
      },
      redo: () => {
        const { past, present, future } = ref.current;
        gesture.current = null;
        if (!future.length || present == null) return;
        set({ past: [...past, present], present: future[0]!, future: future.slice(1) });
      },
      reset: (value: T) => {
        gesture.current = null;
        set({ past: [], present: value, future: [] });
      },
      reachable: () => {
        const { past, present, future } = ref.current;
        return present == null ? past : [...past, present, ...future];
      },
    }),
    [set],
  );

  return useMemo(
    () => ({
      ...actions,
      present: state.present,
      canUndo: state.past.length > 0,
      canRedo: state.future.length > 0,
    }),
    [actions, state],
  );
}
