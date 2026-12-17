import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../i18n.tsx";
import { Icon, KNOWN_PLATFORMS, PlatformPill } from "./app-icons.tsx";

const PAGE_SIZES = [25, 50, 100, 200, 500];
const MIN_PAGE_SIZE = 1;
const MAX_PAGE_SIZE = 5000;

export function PageSizePicker({ value, onChange }: { value: number; onChange: (size: number) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => (PAGE_SIZES.includes(value) ? "" : String(value)));
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(PAGE_SIZES.includes(value) ? "" : String(value));
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, value]);

  const parsedDraft = Number(draft);
  const canApplyCustom = draft.trim().length > 0 && Number.isInteger(parsedDraft) && parsedDraft >= MIN_PAGE_SIZE;

  const commitCustom = () => {
    if (!canApplyCustom) return;
    const clamped = Math.min(MAX_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, Math.trunc(parsedDraft)));
    onChange(clamped);
    setOpen(false);
  };

  return (
    <div className="page-size-picker" ref={wrapRef}>
      <button
        type="button"
        className="select page-size-trigger"
        aria-label={t("Rows per page")}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {t("{size} / page", { size: value })}
      </button>
      {open && (
        <div className="page-size-menu" role="listbox" aria-label={t("Rows per page")}>
          {PAGE_SIZES.map((size) => (
            <button
              key={size}
              type="button"
              role="option"
              aria-selected={value === size}
              className={`page-size-opt${value === size ? " active" : ""}`}
              onClick={() => { onChange(size); setOpen(false); }}
            >
              <span>{t("{size} / page", { size })}</span>
              {value === size && <Icon name="check" className="sm" />}
            </button>
          ))}
          <div className="page-size-divider" />
          <form
            className="page-size-custom"
            onSubmit={(e) => { e.preventDefault(); commitCustom(); }}
          >
            <input
              type="text"
              inputMode="numeric"
              className="page-size-input"
              aria-label={t("Custom")}
              placeholder={t("Custom")}
              value={draft}
              maxLength={4}
              onChange={(e) => setDraft(e.target.value.replace(/\D/g, "").slice(0, 4))}
            />
            <span className="page-size-unit">{t("/ page")}</span>
            <button type="submit" className="page-size-go" disabled={!canApplyCustom}>
              {t("OK")}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

/**
 * Group selector used in every dialog: a styled <select> of existing groups
 * plus "➕ New group…", which flips to an inline text field so you can create a
 * group on the fly. Consistent with the other modal selects (no native datalist).
 */
export function GroupPicker({ value, onChange, groups, allowCreate = true }: { value: string; onChange: (v: string) => void; groups: string[]; allowCreate?: boolean }) {
  const { t } = useTranslation();
  const [creating, setCreating] = useState(false);
  if (creating) {
    return (
      <div className="grouppick">
        <input autoFocus placeholder={t("New group name")} value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="btn gp-back tip" data-tip={t("Pick an existing group")} title={t("Pick an existing group")} onClick={() => { setCreating(false); onChange(""); }}><Icon name="chevronLeft" /></button>
      </div>
    );
  }
  return (
    <select
      value={groups.includes(value) ? value : ""}
      onChange={(e) => {
        if (e.target.value === "__new__") { setCreating(true); onChange(""); }
        else onChange(e.target.value);
      }}
    >
      <option value="">{t("(ungrouped)")}</option>
      {groups.map((g) => <option key={g} value={g}>{g}</option>)}
      {allowCreate && <option value="__new__">{t("➕ New group…")}</option>}
    </select>
  );
}

export function PlatformPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  const known = KNOWN_PLATFORMS.some((p) => p.value === value);
  const [creating, setCreating] = useState(false);
  if (creating || (!!value && !known)) {
    return (
      <div className="grouppick">
        <input autoFocus placeholder={t("new platform (e.g. linkedin.com)")} value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="btn gp-back tip" data-tip={t("Pick a known platform")} title={t("Pick a known platform")} onClick={() => { setCreating(false); onChange(""); }}><Icon name="chevronLeft" /></button>
      </div>
    );
  }
  return (
    <select value={value} onChange={(e) => { if (e.target.value === "__new__") { setCreating(true); onChange(""); } else onChange(e.target.value); }}>
      {KNOWN_PLATFORMS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
      <option value="__new__">{t("➕ New platform…")}</option>
    </select>
  );
}

/**
 * Portal-anchored combobox used directly inside roster cells (`标签` and `分组`).
 * Renders its option menu in `document.body` so table overflow clipping and
 * `content-visibility: auto` never cut off the dropdown.
 */
export function RosterComboEditor({
  placeholder,
  options,
  selectedValues,
  multi,
  allowCreate = true,
  allowClear = false,
  clearLabel,
  onSelectExisting,
  onCreateNew,
  onClear,
  onClose,
}: {
  placeholder: string;
  options: string[];
  selectedValues: string[];
  multi: boolean;
  allowCreate?: boolean;
  allowClear?: boolean;
  clearLabel?: string;
  onSelectExisting: (value: string) => Promise<void> | void;
  onCreateNew: (value: string) => Promise<void> | void;
  onClear?: () => Promise<void> | void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [coords, setCoords] = useState<{ left: number; top: number; width: number; maxHeight: number; above: boolean } | null>(null);

  const trimmed = query.trim();
  const needle = trimmed.toLowerCase();
  const filteredOptions = useMemo(
    () => (needle ? options.filter((item) => item.toLowerCase().includes(needle)) : options),
    [options, needle],
  );
  const exactExisting = useMemo(
    () => (trimmed ? options.find((item) => item.toLowerCase() === needle) ?? null : null),
    [options, trimmed, needle],
  );
  const canShowCreate = allowCreate && !!trimmed && !exactExisting;

  const updateCoords = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const width = Math.max(rect.width, 190);
    const left = Math.max(pad, Math.min(rect.left, window.innerWidth - width - pad));
    const spaceBelow = window.innerHeight - rect.bottom - pad;
    const spaceAbove = rect.top - pad;
    const above = spaceBelow < 180 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(240, above ? spaceAbove - 4 : spaceBelow - 4));
    const top = above ? rect.top - 4 : rect.bottom + 4;
    setCoords({ left, top, width, maxHeight, above });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updateCoords();
  }, [open, filteredOptions.length, canShowCreate, updateCoords]);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      onClose();
    };
    const onScrollOrResize = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      if (open) updateCoords();
    };
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [open, onClose, updateCoords]);

  const handleChooseExisting = async (value: string) => {
    if (saving) return;
    setSaving(true);
    try {
      await onSelectExisting(value);
      if (multi) {
        setQuery("");
        inputRef.current?.focus();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleCreate = async (value: string) => {
    if (saving || !value) return;
    setSaving(true);
    try {
      await onCreateNew(value);
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    if (saving || !onClear) return;
    setSaving(true);
    try {
      await onClear();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div ref={rootRef} className="roster-combo" onClick={(e) => e.stopPropagation()}>
      <input
        ref={inputRef}
        className="roster-combo-input"
        autoFocus
        disabled={saving}
        value={query}
        placeholder={placeholder}
        onChange={(e) => {
          setQuery(e.target.value);
          if (!open) setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            if (open) setOpen(false);
            else onClose();
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (exactExisting) void handleChooseExisting(exactExisting);
            else if (canShowCreate) void handleCreate(trimmed);
            else if (filteredOptions.length === 1 && !multi) void handleChooseExisting(filteredOptions[0]!);
          }
        }}
      />
      <button
        type="button"
        className={`roster-combo-toggle${open ? " open" : ""}`}
        aria-label={t("Toggle options")}
        aria-expanded={open}
        disabled={saving}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((prev) => !prev);
          inputRef.current?.focus();
        }}
      >
        <Icon name="chevronDown" className="sm" />
      </button>
      {open && coords && createPortal(
        <div
          ref={menuRef}
          className={`roster-combo-menu${coords.above ? " above" : ""}`}
          style={{
            left: coords.left,
            top: coords.top,
            minWidth: coords.width,
            maxHeight: coords.maxHeight,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {allowClear && !trimmed && onClear && (
            <button
              type="button"
              className={`roster-combo-opt muted-opt${selectedValues.length === 0 ? " active" : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void handleClear()}
            >
              <span className="roster-combo-opt-label">{clearLabel ?? t("(ungrouped)")}</span>
              {selectedValues.length === 0 && <Icon name="check" className="sm" />}
            </button>
          )}
          {filteredOptions.map((item) => {
            const active = selectedValues.includes(item);
            return (
              <button
                key={item}
                type="button"
                className={`roster-combo-opt${active ? " active" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void handleChooseExisting(item)}
              >
                <span className="roster-combo-opt-label">{item}</span>
                {active && <Icon name="check" className="sm" />}
              </button>
            );
          })}
          {filteredOptions.length === 0 && !canShowCreate && (
            <div className="roster-combo-empty">{t("No saved items")}</div>
          )}
          {canShowCreate && (
            <button
              type="button"
              className="roster-combo-create"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void handleCreate(trimmed)}
            >
              + {t('Add "{name}"', { name: trimmed })}
            </button>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}

/**
 * Compact portal-anchored platform picker opened from the `平台` column's hover pencil.
 */
export function PlatformQuickPopover({
  anchorRect,
  currentPlatform,
  onSelect,
  onClose,
}: {
  anchorRect: { left: number; top: number; bottom: number; width: number };
  currentPlatform: string;
  onSelect: (value: string) => Promise<void> | void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState("");
  const [saving, setSaving] = useState(false);

  const trimmed = filter.trim();
  const needle = trimmed.toLowerCase();
  const knownChoices = useMemo(
    () => KNOWN_PLATFORMS.filter((item) => item.value !== ""),
    [],
  );
  const filtered = useMemo(
    () => (needle ? knownChoices.filter((item) => item.label.toLowerCase().includes(needle) || item.value.toLowerCase().includes(needle)) : knownChoices),
    [knownChoices, needle],
  );
  const exactKnown = useMemo(
    () => (trimmed ? knownChoices.find((item) => item.value.toLowerCase() === needle || item.label.toLowerCase() === needle) ?? null : null),
    [knownChoices, trimmed, needle],
  );

  const pad = 10;
  const menuWidth = 228;
  const left = Math.max(pad, Math.min(anchorRect.left, window.innerWidth - menuWidth - pad));
  const spaceBelow = window.innerHeight - anchorRect.bottom - pad;
  const spaceAbove = anchorRect.top - pad;
  const above = spaceBelow < 240 && spaceAbove > spaceBelow;
  const top = above ? Math.max(pad, anchorRect.top - 4) : anchorRect.bottom + 4;

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const pick = async (value: string) => {
    if (saving) return;
    setSaving(true);
    try {
      await onSelect(value);
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div
      ref={menuRef}
      className={`platform-quick-pop${above ? " above" : ""}`}
      style={{ left, top, width: menuWidth }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="platform-quick-search">
        <input
          autoFocus
          disabled={saving}
          value={filter}
          placeholder={t("Search or enter platform…")}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && trimmed) {
              e.preventDefault();
              void pick(exactKnown ? exactKnown.value : trimmed);
            }
          }}
        />
      </div>
      <div className="platform-quick-list">
        {!needle && (
          <button
            type="button"
            className={`roster-combo-opt muted-opt${!currentPlatform ? " active" : ""}`}
            onClick={() => void pick("")}
          >
            <span className="roster-combo-opt-label">{t("(none)")}</span>
            {!currentPlatform && <Icon name="check" className="sm" />}
          </button>
        )}
        {filtered.map((item) => {
          const active = currentPlatform === item.value;
          return (
            <button
              key={item.value}
              type="button"
              className={`roster-combo-opt${active ? " active" : ""}`}
              onClick={() => void pick(item.value)}
            >
              <span className="roster-combo-opt-label">
                <PlatformPill platform={item.value} />
              </span>
              {active && <Icon name="check" className="sm" />}
            </button>
          );
        })}
        {trimmed && !exactKnown && (
          <button
            type="button"
            className="roster-combo-create"
            onClick={() => void pick(trimmed)}
          >
            + {t('Add "{name}"', { name: trimmed })}
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}
