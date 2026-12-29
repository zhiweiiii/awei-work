import { useFormTask, useSavedSecret } from "@/modules/ssh/useSshForm";
import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  connect,
  disconnect,
  saveLogin,
  type ConnectResult,
} from "@/modules/ssh/api";
import { updateSsh, type SshProfile } from "@/modules/ssh/store";

export function AuthDialog({
  profile,
  onCancel,
  onConnected,
  autoConnect = false,
}: {
  profile: SshProfile;
  onCancel: () => void;
  onConnected: (id: number) => void;
  autoConnect?: boolean;
}) {
  const [remember, setRemember] = useState(profile.remember);
  const { busy, error, setError, live, run } = useFormTask();
  const { secret, setSecret, loaded } = useSavedSecret(
    profile.remember ? profile.id : null,
    setError,
  );
  const [challenge, setChallenge] = useState<
    Extract<ConnectResult, { status: "hostKey" }>["key"] | null
  >(null);
  const attempted = useRef(false);
  const submit = (fingerprint?: string) => {
    if (!loaded) return;
    run(async () => {
      const result = await connect(profile, secret, fingerprint);
      if (!live.current) {
        if (result.status === "connected") await disconnect(result.id);
        return;
      }
      if (result.status === "hostKey") {
        setChallenge(result.key);
        return;
      }
      try {
        await saveLogin(profile.id, remember ? secret : null, () =>
          updateSsh((config) => ({
            ...config,
            profiles: config.profiles.map((item) =>
              item.id === profile.id ? { ...item, remember } : item,
            ),
          })),
        );
      } catch (error) {
        await disconnect(result.id);
        throw error;
      }
      if (!live.current) {
        await disconnect(result.id);
        return;
      }
      setSecret("");
      onConnected(result.id);
    });
  };
  const submitRef = useRef(submit);
  submitRef.current = submit;
  const usesKey = profile.auth !== "password";
  const canAutoConnect =
    autoConnect && (usesKey || (profile.remember && !!secret));
  useEffect(() => {
    if (
      loaded &&
      canAutoConnect &&
      !attempted.current &&
      !error &&
      !challenge
    ) {
      attempted.current = true;
      submitRef.current();
    }
  }, [loaded, canAutoConnect, error, challenge]);
  const silent =
    autoConnect &&
    !error &&
    !challenge &&
    (!loaded || busy || (canAutoConnect && !attempted.current));
  return (
    <Dialog
      open={!silent}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent
        className="gap-4"
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <DialogTitle>连接 {profile.name}</DialogTitle>
        <DialogDescription>
          {profile.username}@{profile.host}:{profile.port}
        </DialogDescription>
        <form
          className="grid gap-3 text-xs"
          onSubmit={(event) => {
            event.preventDefault();
            submit(challenge?.fingerprint);
          }}
        >
          {challenge ? (
            <div className="grid gap-2 rounded-lg border border-border p-3">
              <p className={challenge.previous ? "text-destructive" : ""}>
                {challenge.previous
                  ? "服务器指纹已改变，请核实后再连接。"
                  : "首次连接，请核对服务器指纹。"}
              </p>
              <code className="break-all select-text">
                {challenge.fingerprint}
              </code>
              {challenge.previous && (
                <p className="break-all text-muted-foreground">
                  之前：{challenge.previous}
                </p>
              )}
            </div>
          ) : (
            <>
              <label className="ssh-field">
                {usesKey ? "私钥口令（可留空）" : "密码"}
                <input
                  type="password"
                  autoComplete="off"
                  disabled={!loaded || busy}
                  maxLength={2000}
                  value={secret}
                  onChange={(event) => setSecret(event.target.value)}
                />
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={remember}
                  disabled={busy}
                  onChange={(event) => setRemember(event.target.checked)}
                />
                记住{usesKey ? "私钥口令" : "密码"}
              </label>
            </>
          )}
          {error && (
            <p role="alert" className="break-words text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" className="ssh-button" onClick={onCancel}>
              取消
            </button>
            <button
              type="submit"
              className="ssh-button bg-primary text-primary-foreground"
              disabled={busy || !loaded}
            >
              {busy ? "连接中…" : challenge ? "信任此指纹并连接" : "连接"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
