import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown } from "lucide-react";
import type { ChatbotSummary } from "../lib/chatApi";

interface AssistantPickerProps {
  bots: ChatbotSummary[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  loading?: boolean;
  /** Id of the visible label, for screen readers */
  labelId: string;
}

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-paper";

/**
 * The assistant switcher in the sidebar. Replaces the native <select>, whose open list is drawn
 * by the operating system (white/blue on Windows) and cannot follow the portal's look.
 * Keyboard: Enter/Space/Arrow keys open; arrows, Home/End and the first letter of a name move;
 * Enter/Space choose; Esc or Tab close. Screen readers get a listbox with the current option.
 */
export default function AssistantPicker({
  bots,
  value,
  onChange,
  disabled,
  loading,
  labelId,
}: AssistantPickerProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const listId = useId();

  const selectedIndex = Math.max(0, bots.findIndex((b) => String(b.id) === value));
  const selected = bots.find((b) => String(b.id) === value);
  const isDisabled = disabled || bots.length === 0;
  const buttonText = selected?.name ?? (loading ? "Loading assistants…" : "No assistants available");

  const openList = (index = selectedIndex) => {
    if (isDisabled) return;
    setActiveIndex(index);
    setOpen(true);
  };

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };

  const choose = (index: number) => {
    const bot = bots[index];
    if (bot) onChange(String(bot.id));
    close();
  };

  // Focus the list when it opens; keep the highlighted option in view
  useEffect(() => {
    if (open) listRef.current?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  // Close on a click or tap outside
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  // Disabled while open (e.g. an answer starts streaming): close it
  useEffect(() => {
    if (isDisabled) setOpen(false);
  }, [isDisabled]);

  const onButtonKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
      e.preventDefault();
      openList(e.key === "ArrowUp" ? Math.max(0, selectedIndex - 1) : selectedIndex);
    }
  };

  const onListKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const last = bots.length - 1;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setActiveIndex((i) => Math.min(last, i + 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        setActiveIndex((i) => Math.max(0, i - 1));
        break;
      case "Home":
        e.preventDefault();
        setActiveIndex(0);
        break;
      case "End":
        e.preventDefault();
        setActiveIndex(last);
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        choose(activeIndex);
        break;
      case "Escape":
        e.preventDefault();
        // Keep the app's own Esc handling (stop answer / close drawer) out of this
        e.stopPropagation();
        close();
        break;
      case "Tab":
        close(false);
        break;
      default:
        // Type-ahead: jump to the next name starting with the typed letter
        if (e.key.length === 1 && /\S/.test(e.key)) {
          const k = e.key.toLowerCase();
          for (let step = 1; step <= bots.length; step++) {
            const i = (activeIndex + step) % bots.length;
            if (bots[i].name.toLowerCase().startsWith(k)) {
              setActiveIndex(i);
              break;
            }
          }
        }
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => (open ? close() : openList())}
        onKeyDown={onButtonKey}
        disabled={isDisabled}
        aria-haspopup="listbox"
        title={buttonText}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-labelledby={`${labelId} assistant-picker-value`}
        className={`w-full h-11 flex items-center gap-2.5 rounded-full border bg-surface pl-1.5 pr-3.5 text-left text-sm font-semibold text-ink transition-colors hover:bg-surface-2 disabled:opacity-60 disabled:hover:bg-surface ${
          open ? "border-line-strong bg-surface-2" : "border-line"
        } ${focusRing}`}
      >
        <span
          className="grid place-items-center size-8 shrink-0 rounded-full bg-accent text-on-accent text-xs font-bold"
          aria-hidden="true"
        >
          {selected ? selected.name.charAt(0).toUpperCase() : "·"}
        </span>
        <span id="assistant-picker-value" className="flex-1 min-w-0 truncate">
          {buttonText}
        </span>
        <ChevronDown
          className={`size-4 shrink-0 text-muted transition-transform duration-200 ${open ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          tabIndex={-1}
          aria-labelledby={labelId}
          aria-activedescendant={`${listId}-opt-${activeIndex}`}
          onKeyDown={onListKey}
          className="picker-pop absolute left-0 right-0 top-[calc(100%+6px)] z-30 max-h-[min(18rem,50dvh)] overflow-y-auto rounded-[20px] border border-line bg-[#232329] p-1.5 shadow-[0_18px_40px_-12px_rgba(0,0,0,0.6)] outline-none"
        >
          {bots.map((b, i) => {
            const isSelected = i === selectedIndex && !!selected;
            const isActive = i === activeIndex;
            return (
              <li
                key={b.id}
                id={`${listId}-opt-${i}`}
                data-index={i}
                role="option"
                title={b.description ? `${b.name} — ${b.description}` : b.name}
                aria-selected={isSelected}
                onPointerMove={() => setActiveIndex(i)}
                onClick={() => choose(i)}
                className={`flex items-center gap-2.5 rounded-[14px] px-2.5 py-2 pointer-coarse:py-3 cursor-pointer select-none transition-colors ${
                  isActive ? "bg-surface-2" : ""
                }`}
              >
                <span
                  className={`grid place-items-center size-7 shrink-0 rounded-full text-[11px] font-bold ${
                    isSelected ? "bg-accent text-on-accent" : "bg-surface-2 text-ink"
                  }`}
                  aria-hidden="true"
                >
                  {b.name.charAt(0).toUpperCase()}
                </span>
                <span className="flex-1 min-w-0">
                  <span className={`block truncate text-sm ${isSelected ? "font-bold text-ink" : "font-medium text-ink"}`}>
                    {b.name}
                  </span>
                  {b.description && (
                    <span className="block truncate text-xs text-muted mt-0.5">{b.description}</span>
                  )}
                </span>
                {isSelected && <Check className="size-4 shrink-0 text-accent" aria-hidden="true" />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
