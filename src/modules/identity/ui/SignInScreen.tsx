import { useState, type SubmitEvent } from "react";
import { useTranslation } from "react-i18next";
import { LanguageSwitch } from "@/app/layout/LanguageSwitch";
import { Button } from "@/components/ui/Button";
import { AuthFailure, authLogin, authSetupOwner, type AuthFailureCode, type SignedInUser } from "@/core/platform";

const controlClass = "h-8 w-full rounded border border-zinc-300 bg-white px-2 outline-none";

function messageKey(code: AuthFailureCode): "signIn.credentials" | "signIn.inactive" | "signIn.passwordRule" | "signIn.usernameRule" | "signIn.setupExists" | "errors.platformUnavailable" | "errors.notAuthorized" {
  switch (code) {
    case "credentials":
      return "signIn.credentials";
    case "inactive":
      return "signIn.inactive";
    case "password":
      return "signIn.passwordRule";
    case "username":
      return "signIn.usernameRule";
    case "setup":
      return "signIn.setupExists";
    case "forbidden":
      return "errors.notAuthorized";
    case "unavailable":
      return "errors.platformUnavailable";
  }
}

export function SignInScreen({ setup, onSignedIn }: { setup: boolean; onSignedIn: (user: SignedInUser) => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AuthFailureCode | null>(null);

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const work = setup
      ? authSetupOwner(name.trim(), username.trim(), password)
      : authLogin(username.trim(), password);
    work.then(
      (user) => {
        setPassword("");
        setBusy(false);
        onSignedIn(user);
      },
      (cause: unknown) => {
        setPassword("");
        setBusy(false);
        setError(cause instanceof AuthFailure ? cause.code : "unavailable");
      },
    );
  }

  return (
    <div className="grid min-h-full place-items-center bg-zinc-100 px-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded border border-zinc-200 bg-white p-6">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-zinc-900">{setup ? t("signIn.setupTitle") : t("signIn.title")}</h1>
            <p className="mt-0.5 text-zinc-500">{setup ? t("signIn.setupSubtitle") : t("signIn.subtitle")}</p>
          </div>
          <LanguageSwitch />
        </div>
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
        <label className="mb-4 block text-[13px] text-zinc-700">
          {t("signIn.password")}
          <input className={`${controlClass} mt-1`} type="password" value={password} autoComplete={setup ? "new-password" : "current-password"} onChange={(event) => { setPassword(event.target.value); }} />
        </label>
        {error && <p className="mb-3 text-red-700">{t(messageKey(error))}</p>}
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? t("signIn.signingIn") : setup ? t("signIn.create") : t("signIn.submit")}
        </Button>
      </form>
    </div>
  );
}
