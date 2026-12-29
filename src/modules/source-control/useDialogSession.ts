import { useCallback, useEffect, useRef } from "react";

/**
 * Identifies one opening of a dialog for one repository. Async work keeps the
 * `isCurrent` it started with, so results landing after a close, a reopen or a
 * repository switch are dropped.
 */
export function useDialogSession(open: boolean, repoRoot: string) {
  const key = `${open}\0${repoRoot}`;
  const ref = useRef({ key });
  if (ref.current.key !== key) ref.current = { key };
  const session = ref.current;
  const aliveRef = useRef(false);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);
  const isCurrent = useCallback(
    () => aliveRef.current && ref.current === session,
    [session],
  );
  return { session, aliveRef, isCurrent };
}
