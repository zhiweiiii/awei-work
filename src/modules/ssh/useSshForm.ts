import { useCallback, useEffect, useRef, useState } from "react";
import { readCredential } from "@/modules/ssh/api";

/** One submit at a time; nothing touches state once the form is gone. */
export function useFormTask() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const live = useRef(true);
  const gate = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const run = useCallback((task: () => Promise<void>) => {
    if (gate.current) return;
    gate.current = true;
    setBusy(true);
    setError("");
    void task()
      .catch((error: unknown) => {
        if (live.current) setError(String(error));
      })
      .finally(() => {
        gate.current = false;
        if (live.current) setBusy(false);
      });
  }, []);
  return { busy, error, setError, live, run };
}

/** The saved secret for a connection, or nothing to wait for when `id` is null. */
export function useSavedSecret(
  id: string | null,
  onError: (message: string) => void,
) {
  const [secret, setSecret] = useState("");
  const [loaded, setLoaded] = useState(id === null);
  useEffect(() => {
    if (id === null) return;
    let live = true;
    void readCredential(id)
      .then((value) => {
        if (live) setSecret(value ?? "");
      })
      .catch((error: unknown) => {
        if (live) onError(String(error));
      })
      .finally(() => {
        if (live) setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, [id, onError]);
  return { secret, setSecret, loaded };
}
