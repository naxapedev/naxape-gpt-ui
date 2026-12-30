import { useState, type FormEvent } from "react";
import { Building2, Check, Loader2 } from "lucide-react";
import {
  ApiError,
  resendCompanyCode,
  switchCompany,
  verifyCompanyCode,
  type AuthUser,
  type CompanyChoice,
} from "../lib/chatApi";

interface CompanyPickerProps {
  companies: CompanyChoice[];
  /** The company this session is in; it is marked and can't be picked again. */
  currentCompanyId?: string | null;
  /** Used to verify a company that is still pending. */
  email: string;
  onSwitched: (user: AuthUser) => void;
}

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-paper";

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** List of the user's companies. A pending company asks for its emailed code before it opens. */
export default function CompanyPicker({
  companies,
  currentCompanyId,
  email,
  onSwitched,
}: CompanyPickerProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [verifying, setVerifying] = useState<CompanyChoice | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const open = async (company: CompanyChoice) => {
    setBusyId(company.company_id);
    setError("");
    try {
      const user = await switchCompany(company.company_id);
      onSwitched(user); // stay busy: the page is about to change
      return;
    } catch (err) {
      if (err instanceof ApiError && err.code === "verification_required") {
        setCode("");
        setNotice("");
        setVerifying(company);
      } else {
        setError(errorText(err, "Couldn't open this company. Try again."));
      }
    }
    setBusyId(null);
  };

  const submitCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!verifying || busyId) return;
    setBusyId(verifying.company_id);
    setError("");
    try {
      await verifyCompanyCode(email, verifying.company_id, code);
    } catch (err) {
      setError(errorText(err, "That code is invalid or has expired."));
      setBusyId(null);
      return;
    }
    const company = verifying;
    setVerifying(null);
    await open(company);
  };

  const resend = async () => {
    if (!verifying) return;
    setError("");
    setNotice("");
    try {
      setNotice(await resendCompanyCode(email, verifying.company_id));
    } catch (err) {
      setError(errorText(err, "Couldn't resend the code."));
    }
  };

  const errorBox = error && (
    <div
      role="alert"
      className="rounded-xl border border-danger/25 bg-danger-soft px-3.5 py-2.5 text-sm font-medium text-danger"
    >
      {error}
    </div>
  );

  if (verifying) {
    return (
      <form onSubmit={submitCode} className="space-y-4">
        {errorBox}
        <label htmlFor="company-code" className="block text-sm">
          Enter the 6-digit code sent to <b>{email}</b> to open <b>{verifying.name}</b>.
        </label>
        <input
          id="company-code"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          placeholder="123456"
          className="w-full h-11 rounded-xl border border-transparent bg-surface-2 px-3.5 text-center font-mono text-[15px] tracking-widest text-ink placeholder:text-muted outline-none focus:border-accent focus:ring-2 focus:ring-accent/25"
        />
        <button
          type="submit"
          disabled={code.length !== 6 || busyId !== null}
          className={`w-full h-11 flex items-center justify-center gap-2 rounded-full bg-accent text-on-accent text-[15px] font-bold transition-colors hover:bg-accent-hover disabled:opacity-60 ${focusRing}`}
        >
          {busyId && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
          Verify and open
        </button>
        <div className="flex justify-between text-[13px] font-semibold text-accent-ink">
          <button type="button" onClick={() => setVerifying(null)} className={`rounded hover:underline ${focusRing}`}>
            Back to companies
          </button>
          <button type="button" onClick={resend} className={`rounded hover:underline ${focusRing}`}>
            Resend code
          </button>
        </div>
        <p role="status" className="text-[13px] text-muted">
          {notice}
        </p>
      </form>
    );
  }

  return (
    <div className="space-y-3">
      {errorBox}
      <ul className="max-h-[min(22rem,55dvh)] space-y-2 overflow-y-auto p-0.5">
        {companies.map((company) => {
          const isCurrent = company.company_id === currentCompanyId;
          return (
            <li key={company.company_id}>
              <button
                type="button"
                onClick={() => open(company)}
                disabled={busyId !== null || isCurrent || company.status === "unavailable"}
                aria-current={isCurrent ? "true" : undefined}
                className={`w-full flex items-center gap-3 rounded-2xl border border-line bg-surface px-4 py-3 text-left text-sm font-semibold text-ink transition-colors enabled:hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent`}
              >
                <Building2 className="size-4 shrink-0 text-muted" aria-hidden="true" />
                <span className="flex-1 min-w-0 truncate">{company.name || "Company"}</span>
                {busyId === company.company_id ? (
                  <Loader2 className="size-4 shrink-0 animate-spin" aria-label="Opening" />
                ) : isCurrent ? (
                  <span className="flex shrink-0 items-center gap-1 text-xs">
                    <Check className="size-3.5" aria-hidden="true" /> Current
                  </span>
                ) : (
                  company.status !== "active" && (
                    <span className="shrink-0 text-xs text-muted">
                      {company.status === "pending" ? "Verify" : "Unavailable"}
                    </span>
                  )
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
