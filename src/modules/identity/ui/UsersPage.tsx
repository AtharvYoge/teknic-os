import { useEffect, useState, type SubmitEvent } from "react";
import { useTranslation } from "react-i18next";
import { useSession } from "@/app/session-context";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { AuthFailure, authCreateUser, authListUsers, authResetPassword, authSetActive, type AuthFailureCode, type ListedUser } from "@/core/platform";
import { AccountPanel } from "./AccountPanel";

const controlClass = "h-8 w-full rounded border border-zinc-300 bg-white px-2 outline-none";

function messageKey(code: AuthFailureCode): "signIn.credentials" | "signIn.inactive" | "signIn.passwordRule" | "signIn.usernameRule" | "signIn.setupExists" | "signIn.ownerOnly" | "signIn.recoveryWrong" | "errors.platformUnavailable" {
  switch (code) {
    case "recovery":
      return "signIn.recoveryWrong";
    case "password":
      return "signIn.passwordRule";
    case "username":
      return "signIn.usernameRule";
    case "setup":
      return "signIn.setupExists";
    case "forbidden":
      return "signIn.ownerOnly";
    case "inactive":
      return "signIn.inactive";
    case "credentials":
      return "signIn.credentials";
    case "unavailable":
      return "errors.platformUnavailable";
  }
}

export function UsersPage() {
  const { t } = useTranslation();
  const { user } = useSession();
  const [users, setUsers] = useState<ListedUser[]>([]);
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AuthFailureCode | null>(null);
  const [resetFor, setResetFor] = useState<string | null>(null);
  const [resetValue, setResetValue] = useState("");
  const [resetNotice, setResetNotice] = useState<string | null>(null);

  useEffect(() => {
    if (user.role !== "OWNER") return;
    let cancelled = false;
    authListUsers().then(
      (listed) => {
        if (!cancelled) setUsers(listed);
      },
      (cause: unknown) => {
        if (!cancelled) setError(cause instanceof AuthFailure ? cause.code : "unavailable");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [user.role]);

  if (user.role !== "OWNER") {
    return (
      <div className="space-y-4">
        <PageHeader title={t("signIn.usersTitle")} subtitle={t("signIn.usersSubtitle")} />
        <AccountPanel />
        <p className="text-zinc-600">{t("signIn.ownerOnly")}</p>
      </div>
    );
  }

  function add(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    authCreateUser(name.trim(), username.trim(), password).then(
      (created) => {
        setUsers((current) => [...current, created].sort((left, right) => left.username.localeCompare(right.username)));
        setName("");
        setUsername("");
        setPassword("");
        setBusy(false);
      },
      (cause: unknown) => {
        setPassword("");
        setBusy(false);
        setError(cause instanceof AuthFailure ? cause.code : "unavailable");
      },
    );
  }

  function deactivate(id: string) {
    setError(null);
    authSetActive(id, false).then(
      (updated) => {
        setUsers((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      },
      (cause: unknown) => {
        setError(cause instanceof AuthFailure ? cause.code : "unavailable");
      },
    );
  }

  function resetPassword(id: string) {
    setError(null);
    setResetNotice(null);
    authResetPassword(id, resetValue).then(
      () => {
        setResetFor(null);
        setResetValue("");
        setResetNotice(t("account.passwordReset"));
      },
      (cause: unknown) => {
        setResetValue("");
        setError(cause instanceof AuthFailure ? cause.code : "unavailable");
      },
    );
  }

  return (
    <div className="space-y-4">
      <PageHeader title={t("signIn.usersTitle")} subtitle={t("signIn.usersSubtitle")} />
      <AccountPanel />
      {error && <p className="mb-3 text-red-700">{t(messageKey(error))}</p>}
      {resetNotice && <p className="mb-3 text-emerald-700">{resetNotice}</p>}
      <Panel title={t("nav.users")}>
        <ul className="divide-y divide-zinc-200">
          {users.map((item) => (
            <li key={item.id} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-zinc-900">{item.displayName}</div>
                <div className="text-zinc-500">{item.username}</div>
              </div>
              <span>{t(`signIn.roles.${item.role}`)}</span>
              <span>{item.active ? t("signIn.active") : t("signIn.inactiveAccount")}</span>
              {item.role === "STAFF" && item.active && resetFor !== item.id && (
                <Button type="button" onClick={() => { setResetFor(item.id); setResetValue(""); }}>
                  {t("account.resetPassword")}
                </Button>
              )}
              {resetFor === item.id && (
                <span className="flex items-center gap-2">
                  <input
                    aria-label={t("signIn.newPassword")}
                    className={`${controlClass} w-40`}
                    type="password"
                    value={resetValue}
                    autoComplete="new-password"
                    onChange={(event) => { setResetValue(event.target.value); }}
                  />
                  <Button type="button" variant="primary" disabled={resetValue === ""} onClick={() => { resetPassword(item.id); }}>
                    {t("account.setPassword")}
                  </Button>
                  <Button type="button" onClick={() => { setResetFor(null); }}>
                    {t("account.cancel")}
                  </Button>
                </span>
              )}
              {item.role === "STAFF" && item.active && (
                <Button type="button" onClick={() => { deactivate(item.id); }}>
                  {t("signIn.deactivate")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Panel>
      <form onSubmit={add} className="mt-4 grid max-w-md gap-3">
        <label className="text-[13px] text-zinc-700">
          {t("signIn.name")}
          <input className={`${controlClass} mt-1`} value={name} onChange={(event) => { setName(event.target.value); }} />
        </label>
        <label className="text-[13px] text-zinc-700">
          {t("signIn.username")}
          <input className={`${controlClass} mt-1`} value={username} autoComplete="off" onChange={(event) => { setUsername(event.target.value); }} />
        </label>
        <label className="text-[13px] text-zinc-700">
          {t("signIn.password")}
          <input className={`${controlClass} mt-1`} type="password" value={password} autoComplete="new-password" onChange={(event) => { setPassword(event.target.value); }} />
        </label>
        <div>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? t("signIn.adding") : t("signIn.addStaff")}
          </Button>
        </div>
      </form>
    </div>
  );
}
