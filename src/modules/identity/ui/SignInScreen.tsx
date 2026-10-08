import { useState, type SubmitEvent } from "react";
import { useTranslation } from "react-i18next";
import { LanguageSwitch } from "@/app/layout/LanguageSwitch";
import { Button } from "@/components/ui/Button";
import { AuthFailure, authLogin, authRecover, authSetupOwner, type AuthFailureCode, type SignedInUser, type WithRecoveryKey } from "@/core/platform";

const controlClass = "h-8 w-full rounded border border-zinc-300 bg-white px-2 outline-none";

export function messageKey(code: AuthFailureCode) {
  switch (code) {
    case "credentials":
      return "signIn.credentials" as const;
    case "inactive":
      return "signIn.inactive" as const;
    case "password":
      return "signIn.passwordRule" as const;
    case "username":
      return "signIn.usernameRule" as const;
    case "setup":
      return "signIn.setupExists" as const;
    case "recovery":
      return "signIn.recoveryWrong" as const;
    case "forbidden":
      return "errors.notAuthorized" as const;
    case "unavailable":
      return "errors.platformUnavailable" as const;
  }
}

/** Shown once after owner setup or recovery. The key is not stored anywhere readable. */
export function RecoveryKeyNotice({ recoveryKey, onDone }: { recoveryKey: string; onDone: () => void }) {
  const { t } = useTranslation();
  const [saved, setSaved] = useState(false);
  return (
    <div className="space-y-3">
      <h2 className="text-base font-semibold text-zinc-900">{t("signIn.recoveryTitle")}</h2>
      <p className="text-[13px] text-zinc-600">{t("signIn.recoveryExplain")}</p>
      <p data-testid="recovery-key" className="select-all rounded border border-zinc-300 bg-zinc-50 p-3 text-center font-mono text-sm tracking-wider text-zinc-900">
        {recoveryKey}
      </p>
      <label className="flex items-center gap-2 text-[13px] text-zinc-700">
        <input
          type="checkbox"
          checked={saved}
          onChange={(event) => {
            setSaved(event.target.checked);
          }}
        />
        {t("signIn.recoverySaved")}
      </label>
      <Button variant="primary" disabled={!saved} onClick={onDone}>
        {t("signIn.continue")}
      </Button>
    </div>
  );
}

type Mode = "signIn" | "recover";

export function SignInScreen({ setup, onSignedIn }: { setup: boolean; onSignedIn: (user: SignedInUser) => void }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>("signIn");
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [recoveryKey, setRecoveryKey] = useState("");
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AuthFailureCode | null>(null);
  const [issued, setIssued] = useState<WithRecoveryKey | null>(null);

  const recovering = !setup && mode === "recover";

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const work: Promise<SignedInUser | WithRecoveryKey> = setup
      ? authSetupOwner(name.trim(), username.trim(), password)
      : recovering
        ? authRecover(username.trim(), recoveryKey, password)
        : authLogin(username.trim(), password, remember);
    work.then(
      (result) => {
        setPassword("");
        setRecoveryKey("");
        setBusy(false);
        if ("recoveryKey" in result) setIssued(result);
        else onSignedIn(result);
      },
      (cause: unknown) => {
        setPassword("");
        setBusy(false);
        setError(cause instanceof AuthFailure ? cause.code : "unavailable");
      },
    );
  }

  const title = setup ? t("signIn.setupTitle") : recovering ? t("signIn.recoverTitle") : t("signIn.title");
  const subtitle = setup ? t("signIn.setupSubtitle") : recovering ? t("signIn.recoverSubtitle") : t("signIn.subtitle");

  return (
    <div className="grid min-h-full place-items-center bg-zinc-100 px-4">
      <div className="w-full max-w-sm rounded border border-zinc-200 bg-white p-6">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-zinc-900">{issued ? t("signIn.recoveryTitle") : title}</h1>
            {!issued && <p className="mt-0.5 text-zinc-500">{subtitle}</p>}
          </div>
          <LanguageSwitch />
        </div>
        {issued ? (
          <RecoveryKeyNotice
            recoveryKey={issued.recoveryKey}
            onDone={() => {
              onSignedIn(issued.user);
            }}
          />
        ) : (
          <form onSubmit={submit}>
            {setup && (
              <label className="mb-3 block text-[13px] text-zinc-700">
                {t("signIn.name")}
                <input className={`${controlClass} mt-1`} value={name} autoComplete="name" onChange={(event) => { setName(event.target.value); }} />
              </label>
            )}
            <label className="mb-3 block text-[13px] text-zinc-700">
              {t("signIn.username")}
              <input className={`${controlClass} mt-1`} value={username} autoComplete="username" onChange={(event) => { setUsername(event.target.value); }} />
            </label>
            {recovering && (
              <label className="mb-3 block text-[13px] text-zinc-700">
                {t("signIn.recoveryKey")}
                <input className={`${controlClass} mt-1 font-mono`} value={recoveryKey} autoComplete="off" onChange={(event) => { setRecoveryKey(event.target.value); }} />
              </label>
            )}
            <label className="mb-3 block text-[13px] text-zinc-700">
              {recovering ? t("signIn.newPassword") : t("signIn.password")}
              <input
                className={`${controlClass} mt-1`}
                type="password"
                value={password}
                autoComplete={setup || recovering ? "new-password" : "current-password"}
                onChange={(event) => { setPassword(event.target.value); }}
              />
            </label>
            {!setup && !recovering && (
              <label className="mb-4 flex items-center gap-2 text-[13px] text-zinc-700">
                <input type="checkbox" checked={remember} onChange={(event) => { setRemember(event.target.checked); }} />
                {t("signIn.remember")}
              </label>
            )}
            {error && <p className="mb-3 text-red-700">{t(messageKey(error))}</p>}
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" variant="primary" disabled={busy}>
                {busy ? t("signIn.signingIn") : setup ? t("signIn.create") : recovering ? t("signIn.recoverSubmit") : t("signIn.submit")}
              </Button>
              {!setup && (
                <button
                  type="button"
                  className="text-[13px] text-zinc-600 underline"
                  onClick={() => {
                    setError(null);
                    setPassword("");
                    setMode(recovering ? "signIn" : "recover");
                  }}
                >
                  {recovering ? t("signIn.backToSignIn") : t("signIn.forgot")}
                </button>
              )}
            </div>
            {recovering && <p className="mt-3 text-[12px] text-zinc-500">{t("signIn.staffForgot")}</p>}
          </form>
        )}
      </div>
    </div>
  );
}
