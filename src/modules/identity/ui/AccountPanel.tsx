import { useEffect, useState, type SubmitEvent } from "react";
import { useTranslation } from "react-i18next";
import { useSession } from "@/app/session-context";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { AuthFailure, authAccount, authChangePassword, authNewRecoveryKey, type AuthFailureCode } from "@/core/platform";
import { messageKey, RecoveryKeyNotice } from "./SignInScreen";

const controlClass = "h-8 w-full rounded border border-zinc-300 bg-white px-2 outline-none";

function codeOf(cause: unknown): AuthFailureCode {
  return cause instanceof AuthFailure ? cause.code : "unavailable";
}

/** The signed-in person's own password, and the owner's recovery key. */
export function AccountPanel() {
  const { t } = useTranslation();
  const { user } = useSession();
  const owner = user.role === "OWNER";
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [keyPassword, setKeyPassword] = useState("");
  const [recoveryKeySet, setRecoveryKeySet] = useState<boolean | null>(null);
  const [issued, setIssued] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<AuthFailureCode | "mismatch" | null>(null);

  useEffect(() => {
    if (!owner) return undefined;
    let live = true;
    authAccount().then(
      (account) => {
        if (live) setRecoveryKeySet(account.recoveryKeySet);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [owner]);

  function changePassword(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(null);
    if (next !== confirm) {
      setError("mismatch");
      return;
    }
    setError(null);
    authChangePassword(current, next).then(
      () => {
        setCurrent("");
        setNext("");
        setConfirm("");
        setNotice(t("account.passwordChanged"));
      },
      (cause: unknown) => {
        setCurrent("");
        setError(codeOf(cause));
      },
    );
  }

  function newRecoveryKey(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(null);
    setError(null);
    authNewRecoveryKey(keyPassword).then(
      (key) => {
        setKeyPassword("");
        setIssued(key);
        setRecoveryKeySet(true);
      },
      (cause: unknown) => {
        setKeyPassword("");
        setError(codeOf(cause));
      },
    );
  }

  return (
    <Panel title={t("account.title")} description={t("account.description")}>
      <div className="grid gap-6 md:grid-cols-2">
        <form onSubmit={changePassword} className="grid gap-3">
          <h3 className="font-medium text-zinc-900">{t("account.changePassword")}</h3>
          <label className="text-[13px] text-zinc-700">
            {t("account.currentPassword")}
            <input className={`${controlClass} mt-1`} type="password" value={current} autoComplete="current-password" onChange={(event) => { setCurrent(event.target.value); }} />
          </label>
          <label className="text-[13px] text-zinc-700">
            {t("signIn.newPassword")}
            <input className={`${controlClass} mt-1`} type="password" value={next} autoComplete="new-password" onChange={(event) => { setNext(event.target.value); }} />
          </label>
          <label className="text-[13px] text-zinc-700">
            {t("account.confirmPassword")}
            <input className={`${controlClass} mt-1`} type="password" value={confirm} autoComplete="new-password" onChange={(event) => { setConfirm(event.target.value); }} />
          </label>
          <p className="text-[12px] text-zinc-500">{t("account.signOutOthers")}</p>
          <div>
            <Button type="submit" variant="primary" disabled={current === "" || next === ""}>
              {t("account.changePassword")}
            </Button>
          </div>
        </form>
        {owner && (
          <div className="grid content-start gap-3">
            <h3 className="font-medium text-zinc-900">{t("account.recoveryTitle")}</h3>
            {issued ? (
              <RecoveryKeyNotice
                recoveryKey={issued}
                onDone={() => {
                  setIssued(null);
                }}
              />
            ) : (
              <form onSubmit={newRecoveryKey} className="grid gap-3">
                <p className={`text-[13px] ${recoveryKeySet === false ? "text-amber-800" : "text-zinc-600"}`}>
                  {recoveryKeySet === false ? t("account.recoveryMissing") : t("account.recoveryExplain")}
                </p>
                <label className="text-[13px] text-zinc-700">
                  {t("account.currentPassword")}
                  <input className={`${controlClass} mt-1`} type="password" value={keyPassword} autoComplete="current-password" onChange={(event) => { setKeyPassword(event.target.value); }} />
                </label>
                <div>
                  <Button type="submit" disabled={keyPassword === ""}>
                    {t("account.newRecoveryKey")}
                  </Button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>
      {notice && <p className="mt-3 text-[13px] text-emerald-700">{notice}</p>}
      {error && <p className="mt-3 text-[13px] text-red-700">{error === "mismatch" ? t("account.mismatch") : t(messageKey(error))}</p>}
    </Panel>
  );
}
