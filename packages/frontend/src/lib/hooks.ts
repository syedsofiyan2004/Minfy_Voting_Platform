import { useEffect, useRef } from 'react';

/** Gives each screen a distinct document title (WCAG 2.4.2) and restores it on unmount. */
export function useDocumentTitle(title: string | null | undefined): void {
  useEffect(() => {
    if (!title) return;
    const previous = document.title;
    document.title = `${title} · EventVote`;
    return () => {
      document.title = previous;
    };
  }, [title]);
}

/** Warns before a tab close/refresh while there are unsaved edits. */
export function useUnsavedChangesGuard(dirty: boolean): void {
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, []);
}
