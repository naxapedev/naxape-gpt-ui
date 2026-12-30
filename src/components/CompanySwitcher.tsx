import { useEffect, useRef, useState } from "react";
import { Building2, ChevronsUpDown, X } from "lucide-react";
import CompanyPicker from "./CompanyPicker";
import { fetchCompanies, type AuthUser, type CompanyList } from "../lib/chatApi";

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-paper";

/** Reload without ?chatbotId=, which belongs to the previous company. Nothing of that company stays in memory. */
export function openCompanyFresh(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete("chatbotId");
  window.location.replace(url.toString());
}

/** The company this session is in; a button that opens the company list when there is more than one. */
export default function CompanySwitcher({ user, disabled }: { user: AuthUser; disabled?: boolean }) {
  const [list, setList] = useState<CompanyList | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const load = () => {
    fetchCompanies()
      .then(setList)
      .catch(() => undefined); // the name alone is still shown
  };
  useEffect(load, [user.company_id]);

  if (!user.company_name) return null;
  const companies = list?.companies ?? [];
  const row = "w-full h-11 flex items-center gap-2.5 rounded-full px-3.5 text-left text-sm font-semibold text-ink";

  if (companies.length < 2) {
    return (
      <div className={row} title={user.company_name}>
        <Building2 className="size-4 shrink-0 text-muted" aria-hidden="true" />
        <span className="flex-1 min-w-0 truncate">{user.company_name}</span>
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          load(); // a company may have been added or suspended meanwhile
          dialogRef.current?.showModal();
        }}
        aria-haspopup="dialog"
        aria-label={`Switch company (current: ${user.company_name})`}
        title="Switch company"
        className={`${row} border border-line bg-surface transition-colors hover:bg-surface-2 disabled:opacity-60 ${focusRing}`}
      >
        <Building2 className="size-4 shrink-0 text-muted" aria-hidden="true" />
        <span className="flex-1 min-w-0 truncate">{user.company_name}</span>
        <ChevronsUpDown className="size-4 shrink-0 text-muted" aria-hidden="true" />
      </button>
      <dialog
        ref={dialogRef}
        aria-labelledby="company-dialog-title"
        onKeyDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          if (e.target === e.currentTarget) e.currentTarget.close(); // click on the backdrop
        }}
        className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-[24px] border border-line bg-panel p-0 text-ink backdrop:bg-black/50"
      >
        <div className="p-6">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h2 id="company-dialog-title" className="text-lg font-bold tracking-[-0.02em]">
                Switch company
              </h2>
              <p className="mt-0.5 text-sm text-muted">Choose the company you want to work in.</p>
            </div>
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              aria-label="Close"
              className={`grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-ink ${focusRing}`}
            >
              <X className="size-4" />
            </button>
          </div>
          <CompanyPicker
            companies={companies}
            currentCompanyId={list?.current_company_id}
            email={user.email}
            onSwitched={openCompanyFresh}
          />
        </div>
      </dialog>
    </>
  );
}
