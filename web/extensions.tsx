import { confirmDialog } from "./components/confirm-dialog.tsx";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  checkExtensionUpdate,
  fetchTempProfiles,
  installWebStoreExtension,
  removeExtensions,
  updateExtensionsConfig,
  upgradeExtensions,
  uploadExtensions,
  uploadExtensionUpgrade,
  type Extension,
  type ExtensionEnablePolicy,
  type ExtensionPinPolicy,
  type ExtensionScopeMode,
  type ExtensionTempScopeMode,
  type ExtensionUpdateCheckResult,
  type UiProfile,
} from "./api.ts";
import { useTranslation } from "./i18n.tsx";
import { useExitTransition } from "./use-exit-transition.ts";

export interface ExtensionsPageProps {
  extensions: Extension[];
  profiles: UiProfile[];
  groups: string[];
  platforms: ReadonlyArray<{ value: string; label: string }>;
  isCloudMode: boolean;
  isTempWorkspace?: boolean;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
}

/** Parse numeric profile range expressions like "5-8", "5-8,10-12", "3, 5-8". Returns null if not a pure range query. */
function parseProfileNumberRanges(raw: string): Set<number> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/[,，;；\s]+/).filter(Boolean);
  if (!parts.length) return null;
  const result = new Set<number>();
  for (const part of parts) {
    const m = part.match(/^(\d+)(?:\s*[-~～]\s*(\d+))?$/);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] !== undefined ? Number(m[2]) : a;
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return null;
    const start = Math.min(a, b);
    const end = Math.max(a, b);
    if (end - start > 5000) return null;
    for (let n = start; n <= end; n++) result.add(n);
  }
  return result.size > 0 ? result : null;
}

function getProfileNumericNo(p: UiProfile): number | null {
  const custom = (p.customNo ?? "").trim();
  if (/^\d+$/.test(custom)) return Number(custom);
  if (typeof p.serial === "number" && Number.isFinite(p.serial)) return p.serial;
  const name = (p.name ?? "").trim();
  if (/^\d+$/.test(name)) return Number(name);
  const pm = name.match(/^Profile\s+(\d+)$/i);
  if (pm) return Number(pm[1]);
  return null;
}

function compareProfilesNaturally(a: UiProfile, b: UiProfile): number {
  const na = getProfileNumericNo(a);
  const nb = getProfileNumericNo(b);
  if (na !== null && nb !== null && na !== nb) return na - nb;
  if (na !== null && nb === null) return -1;
  if (na === null && nb !== null) return 1;
  return (a.name || a.id).localeCompare(b.name || b.id, undefined, { numeric: true });
}

function useClickDismiss<T extends HTMLElement>(open: boolean, onClose: () => void) {
  const ref = useRef<T | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) closeRef.current();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current();
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);
  return ref;
}

function BrowserExtTabIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M3 9h18" />
      <path d="M10 14h4M12 12v4" />
    </svg>
  );
}

function RefreshGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

function SearchGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

function PlusGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function CloseGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

function PinSolidGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M16 3a1 1 0 0 1 .7.29l4 4a1 1 0 0 1-.48 1.67l-2.34.58-3.09 3.09.59 3.55a1 1 0 0 1-1.69.87l-3.4-3.4-4.58 4.58a1 1 0 0 1-1.42-1.42l4.58-4.58-3.4-3.4a1 1 0 0 1 .87-1.69l3.55.59 3.09-3.09.58-2.34A1 1 0 0 1 16 3Z" />
    </svg>
  );
}

function CircleCheckGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="m8.5 12.2 2.4 2.4 4.8-5" />
    </svg>
  );
}

function DotsVerticalGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="12" cy="5.5" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="12" cy="18.5" r="1.6" />
    </svg>
  );
}

function ChevronDownGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function PuzzleGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z" />
    </svg>
  );
}

function CopyGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V5a2 2 0 0 1 2-2h8" />
    </svg>
  );
}

export function ExtensionsPage({
  extensions,
  profiles,
  groups,
  platforms,
  isCloudMode,
  isTempWorkspace = false,
  onRefresh,
  onNotify,
}: ExtensionsPageProps) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [pageErr, setPageErr] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [togglingIds, setTogglingIds] = useState<Set<string>>(new Set());
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [bulkModifyOpen, setBulkModifyOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);

  // Add extension modal state
  const [addOpen, setAddOpen] = useState(false);
  const [addSourceKind, setAddSourceKind] = useState<"store" | "package">("store");
  const [addStoreUrl, setAddStoreUrl] = useState("");
  const [addFiles, setAddFiles] = useState<File[]>([]);
  const [addDrag, setAddDrag] = useState(false);
  const [addBusy, setAddBusy] = useState(false);
  const [addErr, setAddErr] = useState<string | null>(null);
  const [storeUrlCopied, setStoreUrlCopied] = useState(false);
  const addFileInputRef = useRef<HTMLInputElement>(null);

  // Scope modal state (supports single or batch)
  const [scopeTargets, setScopeTargets] = useState<Extension[] | null>(null);
  const [scopeMode, setScopeMode] = useState<ExtensionScopeMode>("all");
  const [scopeValues, setScopeValues] = useState<string[]>([]);
  const [tempScopeMode, setTempScopeMode] = useState<ExtensionTempScopeMode>("none");
  const [tempScopeValues, setTempScopeValues] = useState<string[]>([]);
  const [tempProfiles, setTempProfiles] = useState<UiProfile[]>([]);
  const [tempProfilesLoading, setTempProfilesLoading] = useState(false);
  const [scopeListTab, setScopeListTab] = useState<"main" | "temp">("main");
  const [inlineTempPickerOpen, setInlineTempPickerOpen] = useState(false);
  const [scopeFilter, setScopeFilter] = useState("");
  const [tempScopeFilter, setTempScopeFilter] = useState("");
  const [rangeHint, setRangeHint] = useState<string | null>(null);
  const [scopeBusy, setScopeBusy] = useState(false);
  const [scopeErr, setScopeErr] = useState<string | null>(null);

  // Settings modal state (supports single or batch)
  const [settingsTargets, setSettingsTargets] = useState<Extension[] | null>(null);
  const [pinPolicy, setPinPolicy] = useState<ExtensionPinPolicy>("none");
  const [enablePolicy, setEnablePolicy] = useState<ExtensionEnablePolicy>("none");
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsErr, setSettingsErr] = useState<string | null>(null);

  // Update modal state
  const [updateTarget, setUpdateTarget] = useState<Extension | null>(null);
  const [updateCheck, setUpdateCheck] = useState<ExtensionUpdateCheckResult | null>(null);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateErr, setUpdateErr] = useState<string | null>(null);
  const [upgradePkgFile, setUpgradePkgFile] = useState<File | null>(null);
  const upgradeFileInputRef = useRef<HTMLInputElement>(null);

  // Icon load errors fallback
  const [brokenIcons, setBrokenIcons] = useState<Set<string>>(new Set());

  const cardMenuRef = useClickDismiss<HTMLDivElement>(openMenuId !== null, () => setOpenMenuId(null));
  const bulkModifyRef = useClickDismiss<HTMLDivElement>(bulkModifyOpen, () => setBulkModifyOpen(false));
  const selectAllRef = useRef<HTMLInputElement | null>(null);

  const addExit = useExitTransition(addOpen ? true : null);
  const scopeExit = useExitTransition(scopeTargets);
  const settingsExit = useExitTransition(settingsTargets);
  const updateExit = useExitTransition(updateTarget);
  const shownScopeTargets = scopeTargets ?? scopeExit.snapshot;
  const shownSettingsTargets = settingsTargets ?? settingsExit.snapshot;
  const shownUpdateTarget = updateTarget ?? updateExit.snapshot;

  // Clear stale selection IDs if extensions were deleted
  useEffect(() => {
    const valid = new Set(extensions.map((e) => e.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [extensions]);

  const filteredExtensions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return extensions;
    return extensions.filter((e) =>
      e.name.toLowerCase().includes(q)
      || (e.description ?? "").toLowerCase().includes(q)
      || (e.provider ?? "").toLowerCase().includes(q),
    );
  }, [extensions, search]);

  const allVisibleSelected =
    filteredExtensions.length > 0 && filteredExtensions.every((e) => selectedIds.has(e.id));
  const someVisibleSelected =
    filteredExtensions.some((e) => selectedIds.has(e.id)) && !allVisibleSelected;

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someVisibleSelected;
  }, [someVisibleSelected]);

  const platformChoices = useMemo(() => {
    const map = new Map<string, { value: string; label: string; count: number }>();
    for (const p of platforms) {
      if (!p.value) continue;
      map.set(p.value, { value: p.value, label: p.label, count: 0 });
    }
    for (const prof of profiles) {
      const val = (prof.platform ?? "").trim();
      if (!val) continue;
      const cur = map.get(val) ?? { value: val, label: val, count: 0 };
      cur.count += 1;
      map.set(val, cur);
    }
    return [...map.values()];
  }, [platforms, profiles]);

  const groupCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const g of groups) counts.set(g, 0);
    for (const p of profiles) {
      counts.set(p.group, (counts.get(p.group) ?? 0) + 1);
    }
    return counts;
  }, [groups, profiles]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setPageErr(null);
    try {
      await onRefresh();
    } catch (e) {
      setPageErr(e instanceof Error ? e.message : String(e));
    } finally {
      setRefreshing(false);
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const e of filteredExtensions) next.delete(e.id);
      } else {
        for (const e of filteredExtensions) next.add(e.id);
      }
      return next;
    });
  };

  const handleToggleEnabled = async (ext: Extension) => {
    const nextEnabled = !(ext.enabled !== false);
    setPageErr(null);
    setTogglingIds((prev) => new Set([...prev, ext.id]));
    try {
      const res = await updateExtensionsConfig([ext.id], { enabled: nextEnabled });
      if (!res?.ok) throw new Error(res?.error || t("Update failed"));
      await onRefresh();
    } catch (e) {
      setPageErr(e instanceof Error ? e.message : String(e));
    } finally {
      setTogglingIds((prev) => {
        const next = new Set(prev);
        next.delete(ext.id);
        return next;
      });
    }
  };

  const openAddModal = () => {
    setAddSourceKind("store");
    setAddStoreUrl("");
    setAddFiles([]);
    setAddErr(null);
    setStoreUrlCopied(false);
    setAddOpen(true);
  };

  const submitAddModal = async () => {
    setAddErr(null);
    if (addSourceKind === "store") {
      const src = addStoreUrl.trim();
      if (!src) {
        setAddErr(t("Paste a Chrome Web Store or addons.mozilla.org link"));
        return;
      }
      setAddBusy(true);
      try {
        const res = await installWebStoreExtension(src);
        if (!res?.ok) throw new Error(res?.error || t("Installation failed"));
        await onRefresh();
        setAddOpen(false);
        onNotify(
          res.alreadyInstalled
            ? t("{name} is already installed", { name: res.installed.name })
            : t("Installed {name}", { name: res.installed.name }),
        );
      } catch (e) {
        setAddErr(e instanceof Error ? e.message : String(e));
      } finally {
        setAddBusy(false);
      }
      return;
    }
    if (!addFiles.length) {
      setAddErr(t("Please select at least one extension package (.zip / .crx / .xpi)"));
      return;
    }
    setAddBusy(true);
    try {
      const res = await uploadExtensions(addFiles);
      if (!res?.ok) throw new Error(res?.error || t("Installation failed"));
      await onRefresh();
      setAddOpen(false);
      onNotify(t("Installed {count} extension(s)", { count: String(res.installed?.length ?? addFiles.length) }));
    } catch (e) {
      setAddErr(e instanceof Error ? e.message : String(e));
    } finally {
      setAddBusy(false);
    }
  };

  const openScopeModal = (targets: Extension[]) => {
    if (!targets.length) return;
    const first = targets[0]!;
    setScopeTargets(targets);
    setScopeMode(targets.length === 1 ? (first.scopeMode ?? "profiles") : "all");
    setScopeValues(targets.length === 1 ? [...(first.scopeValues ?? [])] : []);
    setTempScopeMode(targets.length === 1 ? (first.tempScopeMode ?? "none") : "none");
    setTempScopeValues(targets.length === 1 ? [...(first.tempScopeValues ?? [])] : []);
    setScopeListTab("main");
    setInlineTempPickerOpen(false);
    setScopeFilter("");
    setTempScopeFilter("");
    setRangeHint(null);
    setScopeErr(null);
    setOpenMenuId(null);
    setBulkModifyOpen(false);
    if (!isTempWorkspace) {
      setTempProfilesLoading(true);
      void fetchTempProfiles()
        .then((list) => setTempProfiles(list))
        .catch(() => setTempProfiles([]))
        .finally(() => setTempProfilesLoading(false));
    }
  };

  const saveScopeModal = async () => {
    if (!scopeTargets?.length) return;
    setScopeBusy(true);
    setScopeErr(null);
    try {
      const values = scopeMode === "all" ? [] : scopeValues;
      const patch: Parameters<typeof updateExtensionsConfig>[1] = {
        scopeMode,
        scopeValues: values,
      };
      if (!isTempWorkspace) {
        if (tempScopeMode === "all") {
          patch.tempScopeMode = "all";
          patch.tempScopeValues = [];
        } else if (tempScopeValues.length > 0) {
          patch.tempScopeMode = "profiles";
          patch.tempScopeValues = tempScopeValues;
        } else {
          patch.tempScopeMode = "none";
          patch.tempScopeValues = [];
        }
      }
      const res = await updateExtensionsConfig(
        scopeTargets.map((e) => e.id),
        patch,
      );
      if (!res?.ok) throw new Error(res?.error || t("Update failed"));
      await onRefresh();
      setScopeTargets(null);
      onNotify(t("Updated extension scope"));
    } catch (e) {
      setScopeErr(e instanceof Error ? e.message : String(e));
    } finally {
      setScopeBusy(false);
    }
  };

  const openSettingsModal = (targets: Extension[]) => {
    if (!targets.length) return;
    const first = targets[0]!;
    setSettingsTargets(targets);
    setPinPolicy(targets.length === 1 ? (first.pinPolicy ?? "none") : "none");
    setEnablePolicy(targets.length === 1 ? (first.enablePolicy ?? "none") : "none");
    setSettingsErr(null);
    setOpenMenuId(null);
    setBulkModifyOpen(false);
  };

  const saveSettingsModal = async () => {
    if (!settingsTargets?.length) return;
    setSettingsBusy(true);
    setSettingsErr(null);
    try {
      const res = await updateExtensionsConfig(
        settingsTargets.map((e) => e.id),
        { pinPolicy, enablePolicy },
      );
      if (!res?.ok) throw new Error(res?.error || t("Update failed"));
      await onRefresh();
      setSettingsTargets(null);
      onNotify(t("Saved extension settings"));
    } catch (e) {
      setSettingsErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSettingsBusy(false);
    }
  };

  const openUpdateModal = (ext: Extension) => {
    setUpdateTarget(ext);
    setUpdateCheck(null);
    setUpdateErr(null);
    setUpgradePkgFile(null);
    setOpenMenuId(null);
    if (ext.sourceType !== "upload") {
      setUpdateChecking(true);
      void checkExtensionUpdate(ext.id)
        .then((res) => {
          if (!res.ok) setUpdateErr(res.error || t("Update check failed"));
          else setUpdateCheck(res);
        })
        .catch((e) => setUpdateErr(e instanceof Error ? e.message : String(e)))
        .finally(() => setUpdateChecking(false));
    }
  };

  const commitSingleUpdate = async () => {
    if (!updateTarget) return;
    setUpdateErr(null);
    setUpdateBusy(true);
    try {
      if (updateTarget.sourceType === "upload") {
        if (!upgradePkgFile) {
          setUpdateErr(t("Please select a newer extension package (.zip / .crx / .xpi)"));
          setUpdateBusy(false);
          return;
        }
        const res = await uploadExtensionUpgrade(updateTarget.id, upgradePkgFile);
        if (!res?.ok) throw new Error(res?.error || t("Update failed"));
        await onRefresh();
        setUpdateTarget(null);
        onNotify(t("Updated {name} to {version}", { name: res.upgraded?.name ?? updateTarget.name, version: res.upgraded?.version || t("latest") }));
      } else {
        const res = await upgradeExtensions([updateTarget.id]);
        if (!res?.ok) throw new Error(res?.error || t("Update failed"));
        const item = res.results?.[0];
        if (item?.status === "failed") throw new Error(item.error || t("Update failed"));
        await onRefresh();
        setUpdateTarget(null);
        onNotify(
          item?.status === "up_to_date"
            ? t("{name} is already on the latest version ({version})", { name: updateTarget.name, version: item.version || updateTarget.version || "-" })
            : t("Updated {name} to {version}", { name: updateTarget.name, version: item?.version || t("latest") }),
        );
      }
    } catch (e) {
      setUpdateErr(e instanceof Error ? e.message : String(e));
    } finally {
      setUpdateBusy(false);
    }
  };

  const handleRemoveMany = async (targets: Extension[]) => {
    if (!targets.length) return;
    setOpenMenuId(null);
    const message = targets.length === 1
      ? (isCloudMode
        ? t("Remove extension \"{name}\" from this device? Cloud assignments remain and will show as not installed here.", { name: targets[0]!.name })
        : t("Remove extension \"{name}\"? It will be unassigned from all profiles.", { name: targets[0]!.name }))
      : t("Remove {count} selected extension(s)? They will be unassigned from all profiles.", { count: String(targets.length) });
    if (!(await confirmDialog(message))) return;
    setBulkBusy(true);
    setPageErr(null);
    try {
      const res = await removeExtensions(targets.map((e) => e.id));
      if (!res?.ok) throw new Error(res?.error || t("Remove failed"));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const tItem of targets) next.delete(tItem.id);
        return next;
      });
      await onRefresh();
      onNotify(t("Removed {count} extension(s)", { count: String(targets.length) }));
    } catch (e) {
      setPageErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBulkBusy(false);
    }
  };

  const selectedExtensions = useMemo(
    () => extensions.filter((e) => selectedIds.has(e.id)),
    [extensions, selectedIds],
  );

  const handleBulkToggle = async (enabled: boolean) => {
    if (!selectedExtensions.length) return;
    setBulkBusy(true);
    setPageErr(null);
    try {
      const res = await updateExtensionsConfig(selectedExtensions.map((e) => e.id), { enabled });
      if (!res?.ok) throw new Error(res?.error || t("Update failed"));
      await onRefresh();
      onNotify(enabled ? t("Enabled {count} extension(s)", { count: String(selectedExtensions.length) }) : t("Disabled {count} extension(s)", { count: String(selectedExtensions.length) }));
    } catch (e) {
      setPageErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkUpgrade = async () => {
    if (!selectedExtensions.length) return;
    setBulkBusy(true);
    setPageErr(null);
    try {
      const res = await upgradeExtensions(selectedExtensions.map((e) => e.id));
      if (!res?.ok) throw new Error(res?.error || t("Update failed"));
      await onRefresh();
      const results = res.results ?? [];
      const upgraded = results.filter((r) => r.status === "upgraded").length;
      const upToDate = results.filter((r) => r.status === "up_to_date").length;
      const skippedLocal = results.filter((r) => r.status === "skipped_local").length;
      const failed = results.filter((r) => r.status === "failed").length;
      onNotify(
        t("Batch update complete: {upgraded} updated, {upToDate} up to date, {skippedLocal} local skipped, {failed} failed", {
          upgraded: String(upgraded),
          upToDate: String(upToDate),
          skippedLocal: String(skippedLocal),
          failed: String(failed),
        }),
      );
    } catch (e) {
      setPageErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBulkBusy(false);
    }
  };

  const formatScopeSummary = (ext: Extension): string => {
    const mode = ext.scopeMode ?? "profiles";
    const vals = ext.scopeValues ?? [];
    let base: string;
    switch (mode) {
      case "all":
        base = t("Every profile");
        break;
      case "groups":
        base = t("{count} group(s)", { count: String(vals.length) });
        break;
      case "platforms":
        base = t("{count} platform(s)", { count: String(vals.length) });
        break;
      case "profiles":
      default:
        base = String(ext.matchedCount ?? vals.length);
        break;
    }
    if (!isTempWorkspace) {
      if (ext.tempScopeMode === "all") return `${base} + 全部短期环境`;
      if (ext.tempScopeMode === "profiles" && (ext.tempScopeValues?.length ?? 0) > 0) {
        return `${base} + ${ext.tempScopeValues!.length} 个短期环境`;
      }
    }
    return base;
  };

  const scopeTargetEngine = scopeTargets?.length === 1 ? scopeTargets[0]!.engine : null;

  const sortedMainProfiles = useMemo(() => {
    return profiles
      .filter((p) => !scopeTargetEngine || (p.engine === "firefox" ? "firefox" : "chromium") === scopeTargetEngine)
      .sort(compareProfilesNaturally);
  }, [profiles, scopeTargetEngine]);

  const sortedTempProfiles = useMemo(() => {
    return tempProfiles
      .filter((p) => !scopeTargetEngine || (p.engine === "firefox" ? "firefox" : "chromium") === scopeTargetEngine)
      .sort(compareProfilesNaturally);
  }, [tempProfiles, scopeTargetEngine]);

  const parsedMainRange = useMemo(() => parseProfileNumberRanges(scopeFilter), [scopeFilter]);
  const parsedTempRange = useMemo(() => parseProfileNumberRanges(tempScopeFilter), [tempScopeFilter]);

  const filteredScopeProfiles = useMemo(() => {
    const q = scopeFilter.trim().toLowerCase();
    if (!q) return sortedMainProfiles;
    if (parsedMainRange) {
      return sortedMainProfiles.filter((p) => {
        const no = getProfileNumericNo(p);
        return no !== null && parsedMainRange.has(no);
      });
    }
    return sortedMainProfiles.filter((p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q) || p.group.toLowerCase().includes(q));
  }, [sortedMainProfiles, scopeFilter, parsedMainRange]);

  const filteredTempProfiles = useMemo(() => {
    const q = tempScopeFilter.trim().toLowerCase();
    if (!q) return sortedTempProfiles;
    if (parsedTempRange) {
      return sortedTempProfiles.filter((p) => {
        const no = getProfileNumericNo(p);
        return no !== null && parsedTempRange.has(no);
      });
    }
    return sortedTempProfiles.filter((p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q) || p.group.toLowerCase().includes(q));
  }, [sortedTempProfiles, tempScopeFilter, parsedTempRange]);

  const applyRangeSelect = (target: "main" | "temp") => {
    const isMain = target === "main";
    const parsed = isMain ? parsedMainRange : parsedTempRange;
    if (!parsed) return;
    const matches = isMain ? filteredScopeProfiles : filteredTempProfiles;
    if (matches.length === 0) {
      setRangeHint("未找到对应编号的环境");
      return;
    }
    const matchedIds = matches.map((p) => p.id);
    if (isMain) {
      const next = new Set(scopeValues);
      for (const id of matchedIds) next.add(id);
      setScopeValues([...next]);
      setScopeFilter("");
      setRangeHint(`已追加选中 ${matchedIds.length} 个主环境，当前共选 ${next.size} 个`);
    } else {
      const next = new Set(tempScopeValues);
      for (const id of matchedIds) next.add(id);
      setTempScopeValues([...next]);
      setTempScopeMode("profiles");
      setTempScopeFilter("");
      setRangeHint(`已追加选中 ${matchedIds.length} 个短期环境，当前共选 ${next.size} 个`);
    }
  };

  const toggleScopeValue = (val: string) => {
    setScopeValues((prev) => (prev.includes(val) ? prev.filter((v) => v !== val) : [...prev, val]));
  };

  const toggleTempScopeValue = (val: string) => {
    setTempScopeValues((prev) => {
      const next = prev.includes(val) ? prev.filter((v) => v !== val) : [...prev, val];
      setTempScopeMode(next.length > 0 ? "profiles" : "none");
      return next;
    });
  };

  return (
    <div className="workspace ext-page view-in">
      <header className="ext-topbar">
        <div className="ext-tab-group">
          <div className="ext-tab-pill">
            <BrowserExtTabIcon />
            <span>{t("Browser extensions")}</span>
          </div>
        </div>
        <div className="ext-topbar-right">
          <button
            type="button"
            className={`iconbtn ext-refresh-btn${refreshing ? " spinning" : ""}`}
            aria-label={t("Refresh")}
            title={t("Refresh")}
            disabled={refreshing}
            onClick={() => void handleRefresh()}
          >
            <RefreshGlyph />
          </button>
          <div className="ext-search-box">
            <SearchGlyph />
            <input
              type="text"
              value={search}
              placeholder={t("Search extension name")}
              aria-label={t("Search extension name")}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button
                type="button"
                className="ext-search-clear"
                aria-label={t("Clear search")}
                onClick={() => setSearch("")}
              >
                <CloseGlyph />
              </button>
            )}
          </div>
          <button type="button" className="btn primary ext-add-btn" onClick={openAddModal}>
            <PlusGlyph />
            <span>{t("Add extension")}</span>
          </button>
        </div>
      </header>

      {pageErr && (
        <div className="ext-banner error" role="alert">
          <span>{pageErr}</span>
          <button type="button" className="ext-banner-close" aria-label={t("Dismiss")} onClick={() => setPageErr(null)}>
            <CloseGlyph />
          </button>
        </div>
      )}

      {selectedExtensions.length > 0 && (
        <div className="ext-bulkbar" role="region" aria-label={t("Batch extension actions")}>
          <label className="ext-bulk-checkall">
            <input
              ref={selectAllRef}
              type="checkbox"
              checked={allVisibleSelected}
              onChange={toggleSelectAllVisible}
            />
            <span>{t("Select all")}</span>
          </label>
          <span className="ext-bulk-count">
            {t("{count} selected", { count: selectedExtensions.length })}
          </span>
          <span className="ext-bulk-sep" />
          <button type="button" className="btn" disabled={bulkBusy} onClick={() => void handleBulkToggle(true)}>
            {t("Batch enable")}
          </button>
          <button type="button" className="btn" disabled={bulkBusy} onClick={() => void handleBulkToggle(false)}>
            {t("Batch disable")}
          </button>
          <button type="button" className="btn" disabled={bulkBusy} onClick={() => void handleBulkUpgrade()}>
            {t("Batch update")}
          </button>
          <div className="menuwrap" ref={bulkModifyRef}>
            <button
              type="button"
              className={`btn${bulkModifyOpen ? " active" : ""}`}
              disabled={bulkBusy}
              aria-expanded={bulkModifyOpen}
              onClick={() => setBulkModifyOpen((o) => !o)}
            >
              <span>{t("Batch modify")}</span>
              <ChevronDownGlyph />
            </button>
            {bulkModifyOpen && (
              <div className="popover below-left ext-bulk-menu" role="menu">
                <button type="button" className="pop-item" role="menuitem" onClick={() => openScopeModal(selectedExtensions)}>
                  {t("Configure scope")}
                </button>
                <button type="button" className="pop-item" role="menuitem" onClick={() => openSettingsModal(selectedExtensions)}>
                  {t("Extension settings")}
                </button>
              </div>
            )}
          </div>
          <span className="ext-bulk-sep" />
          <button type="button" className="btn danger" disabled={bulkBusy} onClick={() => void handleRemoveMany(selectedExtensions)}>
            {t("Batch remove")}
          </button>
        </div>
      )}

      {filteredExtensions.length === 0 ? (
        <div className="ext-empty">
          <span className="ext-empty-icon"><PuzzleGlyph /></span>
          <h3>{extensions.length === 0 ? t("No extensions yet") : t("No matching extensions")}</h3>
          <p>
            {extensions.length === 0
              ? t("Add extensions from the Chrome Web Store or local packages. Enabled extensions will automatically install when profiles launch.")
              : t("Try clearing or adjusting your search query.")}
          </p>
          {extensions.length === 0 && (
            <button type="button" className="btn primary" onClick={openAddModal}>
              <PlusGlyph />
              <span>{t("Add extension")}</span>
            </button>
          )}
        </div>
      ) : (
        <div className={`ext-grid${selectedIds.size > 0 ? " has-selection" : ""}`}>
          {filteredExtensions.map((ext) => {
            const isSelected = selectedIds.has(ext.id);
            const isEnabled = ext.enabled !== false;
            const isToggling = togglingIds.has(ext.id);
            const showIconImg = !!ext.iconUrl && !brokenIcons.has(ext.id);
            const isMenuOpen = openMenuId === ext.id;
            return (
              <article key={ext.id} className={`ext-card${isSelected ? " selected" : ""}`}>
                <label className="ext-card-chk-wrap" aria-label={t("Select extension {name}", { name: ext.name })}>
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => toggleSelectOne(ext.id)}
                  />
                </label>

                <div className="ext-card-head">
                  <div className="ext-card-icon">
                    {showIconImg ? (
                      <img
                        src={ext.iconUrl}
                        alt=""
                        onError={() => setBrokenIcons((prev) => new Set([...prev, ext.id]))}
                      />
                    ) : (
                      <PuzzleGlyph />
                    )}
                  </div>
                  <div className="ext-card-title-wrap">
                    <div className="ext-card-name-row">
                      <span className="ext-card-name" title={ext.name}>{ext.name}</span>
                      {ext.version && <span className="ext-card-ver">v{ext.version}</span>}
                    </div>
                    <div className="ext-card-provider">
                      {t("Provider:")} {ext.provider || (ext.engine === "firefox" ? "Firefox Add-ons" : "Chrome Web Store")}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={isEnabled}
                    aria-label={t("Toggle extension {name}", { name: ext.name })}
                    className={`ext-switch${isEnabled ? " on" : ""}`}
                    disabled={isToggling}
                    onClick={() => void handleToggleEnabled(ext)}
                  >
                    <span className="ext-switch-thumb" />
                  </button>
                </div>

                <p className="ext-card-desc" title={ext.description || ""}>
                  {ext.description?.trim() || t("No description")}
                </p>

                <div className="ext-card-foot">
                  <span className="ext-card-scope">
                    {t("Install scope:")} <b>{formatScopeSummary(ext)}</b>
                  </span>
                  <div className="ext-card-actions">
                    {ext.pinPolicy === "pin" && (
                      <button
                        type="button"
                        className="ext-status-badge"
                        aria-label={t("This extension is set to pin to toolbar")}
                        onClick={() => openSettingsModal([ext])}
                      >
                        <PinSolidGlyph />
                        <span className="ext-status-tip" role="tooltip">
                          {t("This extension is set to pin to toolbar")}
                        </span>
                      </button>
                    )}
                    {ext.enablePolicy === "auto_enable" && (
                      <button
                        type="button"
                        className="ext-status-badge"
                        aria-label={t("This extension is set to auto-enable")}
                        onClick={() => openSettingsModal([ext])}
                      >
                        <CircleCheckGlyph />
                        <span className="ext-status-tip" role="tooltip">
                          {t("This extension is set to auto-enable")}
                        </span>
                      </button>
                    )}
                    <div className="menuwrap" ref={isMenuOpen ? cardMenuRef : undefined}>
                      <button
                        type="button"
                        className={`ext-more-btn${isMenuOpen ? " active" : ""}`}
                        aria-label={t("Extension actions")}
                        aria-expanded={isMenuOpen}
                        onClick={() => setOpenMenuId(isMenuOpen ? null : ext.id)}
                      >
                        <DotsVerticalGlyph />
                      </button>
                      {isMenuOpen && (
                        <div className="popover below-right ext-card-menu" role="menu">
                          <button type="button" className="pop-item" role="menuitem" onClick={() => openScopeModal([ext])}>
                            {t("Configure scope")}
                          </button>
                          <button type="button" className="pop-item" role="menuitem" onClick={() => openSettingsModal([ext])}>
                            {t("Extension settings")}
                          </button>
                          <button type="button" className="pop-item" role="menuitem" onClick={() => openUpdateModal(ext)}>
                            {t("Update")}
                          </button>
                          <button type="button" className="pop-item danger" role="menuitem" onClick={() => void handleRemoveMany([ext])}>
                            {t("Remove")}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Modal 1: Add Extension (Screenshot 6) */}
      {addExit.shouldRender && (
        <div className={addExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"} onClick={() => { if (!addBusy) setAddOpen(false); }}>
          <div className="modal ext-modal" role="dialog" aria-modal="true" aria-labelledby="ext-add-title" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head" id="ext-add-title">
              <span>{t("Add extension")}</span>
              <button type="button" className="modal-close" aria-label={t("Close")} disabled={addBusy} onClick={() => setAddOpen(false)}>
                <CloseGlyph />
              </button>
            </div>
            <div className="modal-body">
              <p className="ext-modal-lead">{t("After adding, browser profiles will automatically install this extension on launch.")}</p>
              {addErr && <div className="modal-err" role="alert">{addErr}</div>}

              <div>
                <span className="ext-field-label"><span className="ext-req">*</span>{t("Extension source")}</span>
                <div className="ext-radio-inline">
                  <label className="ext-radio-opt">
                    <input
                      type="radio"
                      name="ext-add-source"
                      checked={addSourceKind === "store"}
                      onChange={() => { setAddSourceKind("store"); setAddErr(null); }}
                    />
                    <span>{t("Chrome Web Store")}</span>
                  </label>
                  <label className="ext-radio-opt">
                    <input
                      type="radio"
                      name="ext-add-source"
                      checked={addSourceKind === "package"}
                      onChange={() => { setAddSourceKind("package"); setAddErr(null); }}
                    />
                    <span>{t("Install package")}</span>
                  </label>
                </div>
              </div>

              {addSourceKind === "store" ? (
                <>
                  <div>
                    <label className="ext-field-label" htmlFor="ext-store-url-input">
                      <span className="ext-req">*</span>{t("Extension URL")}
                    </label>
                    <input
                      id="ext-store-url-input"
                      className="input"
                      autoFocus
                      placeholder={t("Enter Chrome Web Store extension URL")}
                      value={addStoreUrl}
                      disabled={addBusy}
                      onChange={(e) => setAddStoreUrl(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void submitAddModal(); } }}
                    />
                  </div>
                  <div className="ext-guide-card">
                    <div className="ext-guide-title">{t("How to get URL?")}</div>
                    <div className="ext-guide-step">
                      <span>1.</span>
                      <a className="ext-guide-link" href="https://chromewebstore.google.com/" target="_blank" rel="noreferrer">
                        {t("Visit Chrome Web Store")}
                      </a>
                      <button
                        type="button"
                        className="ext-guide-copy"
                        title={t("Copy URL")}
                        onClick={() => {
                          void navigator.clipboard?.writeText("https://chromewebstore.google.com/");
                          setStoreUrlCopied(true);
                          setTimeout(() => setStoreUrlCopied(false), 1800);
                        }}
                      >
                        <CopyGlyph />
                        {storeUrlCopied && <span>{t("Copied")}</span>}
                      </button>
                    </div>
                    <div className="ext-guide-step">
                      <span>2.</span>
                      <span>{t("Copy extension detail page URL")}</span>
                    </div>
                    <div className="ext-guide-mock" aria-hidden="true">
                      <div className="ext-mock-tabbar">
                        <span className="ext-mock-dot" style={{ background: "#f87171" }} />
                        <span className="ext-mock-dot" style={{ background: "#fbbf24" }} />
                        <span className="ext-mock-dot" style={{ background: "#34d399" }} />
                        <span className="ext-mock-tab">Chrome Web Store</span>
                      </div>
                      <div className="ext-mock-urlbar">
                        <span>https://chromewebstore.google.c...</span>
                      </div>
                      <div className="ext-mock-keys">
                        <kbd>Ctrl / ⌘</kbd>
                        <span>+</span>
                        <kbd>C</kbd>
                      </div>
                    </div>
                  </div>
                </>
              ) : (
                <div>
                  <span className="ext-field-label"><span className="ext-req">*</span>{t("Extension package (.zip / .crx / .xpi)")}</span>
                  <div
                    className={`ext-dropzone${addDrag ? " drag" : ""}`}
                    onClick={() => addFileInputRef.current?.click()}
                    onDragOver={(e) => { e.preventDefault(); setAddDrag(true); }}
                    onDragLeave={() => setAddDrag(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setAddDrag(false);
                      const files = Array.from(e.dataTransfer.files);
                      if (files.length) setAddFiles(files);
                    }}
                  >
                    <PlusGlyph />
                    <div>{t("Click or drag extension package here (.zip, .crx, .xpi)")}</div>
                  </div>
                  <input
                    ref={addFileInputRef}
                    type="file"
                    multiple
                    accept=".zip,.crx,.xpi,application/zip,application/x-chrome-extension,application/x-xpinstall"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const files = e.target.files ? Array.from(e.target.files) : [];
                      if (files.length) setAddFiles(files);
                      e.target.value = "";
                    }}
                  />
                  {addFiles.length > 0 && (
                    <div className="ext-dropzone-files">
                      {addFiles.map((f, idx) => (
                        <div key={`${f.name}-${idx}`} className="ext-dropzone-file">
                          <span>{f.name}</span>
                          <button
                            type="button"
                            className="ext-banner-close"
                            aria-label={t("Remove")}
                            onClick={() => setAddFiles((prev) => prev.filter((_, i) => i !== idx))}
                          >
                            <CloseGlyph />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn" disabled={addBusy} onClick={() => setAddOpen(false)}>{t("Cancel")}</button>
              <button type="button" className="btn primary" disabled={addBusy} onClick={() => void submitAddModal()}>
                {addBusy ? t("Installing…") : t("Confirm")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 2: Configure Scope (Screenshot 4) */}
      {scopeExit.shouldRender && shownScopeTargets && (
        <div className={scopeExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"} onClick={() => { if (!scopeBusy) setScopeTargets(null); }}>
          <div className="modal ext-modal" role="dialog" aria-modal="true" aria-labelledby="ext-scope-title" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head" id="ext-scope-title">
              <span>{t("Configure scope")}{shownScopeTargets.length > 1 ? ` (${shownScopeTargets.length})` : ""}</span>
              <button type="button" className="modal-close" aria-label={t("Close")} disabled={scopeBusy} onClick={() => setScopeTargets(null)}>
                <CloseGlyph />
              </button>
            </div>
            <div className="modal-body">
              {scopeErr && <div className="modal-err" role="alert">{scopeErr}</div>}
              <div>
                <span className="ext-field-label">{t("Install scope")}</span>
                <div className="ext-radio-col">
                  {(
                    [
                      ["all", t("Every profile")],
                      ["groups", t("By group")],
                      ["platforms", t("By platform")],
                      ["profiles", t("Specific profiles")],
                    ] as Array<[ExtensionScopeMode, string]>
                  ).map(([mode, label]) => (
                    <label key={mode} className="ext-radio-opt">
                      <input
                        type="radio"
                        name="ext-scope-mode"
                        checked={scopeMode === mode}
                        onChange={() => {
                          setScopeMode(mode);
                          setScopeValues([]);
                          setScopeFilter("");
                          setRangeHint(null);
                          if (mode === "profiles") setInlineTempPickerOpen(false);
                        }}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </div>

              {!isTempWorkspace && (
                <div className="ext-temp-row">
                  <label className="ext-temp-check">
                    <input
                      type="checkbox"
                      checked={tempScopeMode === "all"}
                      onChange={(e) => {
                        setTempScopeMode(e.target.checked ? "all" : (tempScopeValues.length > 0 ? "profiles" : "none"));
                        setRangeHint(null);
                      }}
                    />
                    <span>同时应用到全部短期环境</span>
                  </label>
                  {tempScopeMode !== "all" && scopeMode !== "profiles" && (
                    <button
                      type="button"
                      className="ext-temp-pick-btn"
                      onClick={() => {
                        setInlineTempPickerOpen((prev) => !prev);
                        setRangeHint(null);
                      }}
                    >
                      {inlineTempPickerOpen ? "收起短期环境" : `指定短期环境 (${tempScopeValues.length})`}
                    </button>
                  )}
                </div>
              )}

              {scopeMode !== "all" && (
                <div className="ext-scope-picker">
                  {scopeMode === "profiles" && !isTempWorkspace && (
                    <div className="ext-scope-tabs" role="tablist" aria-label="环境空间">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={scopeListTab === "main"}
                        className={`ext-scope-tab${scopeListTab === "main" ? " active" : ""}`}
                        onClick={() => { setScopeListTab("main"); setRangeHint(null); }}
                      >
                        主环境 ({scopeValues.length})
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={scopeListTab === "temp"}
                        className={`ext-scope-tab${scopeListTab === "temp" ? " active" : ""}`}
                        onClick={() => { setScopeListTab("temp"); setRangeHint(null); }}
                      >
                        短期环境 ({tempScopeMode === "all" ? "全部" : tempScopeValues.length})
                      </button>
                    </div>
                  )}

                  {scopeMode === "profiles" && scopeListTab === "temp" && !isTempWorkspace ? (
                    <>
                      <div className="ext-scope-search">
                        <input
                          type="text"
                          placeholder="搜索名称，或输入编号范围如 5-8、5-8,10-12 按回车批量选中"
                          value={tempScopeFilter}
                          onChange={(e) => { setTempScopeFilter(e.target.value); setRangeHint(null); }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && parsedTempRange) {
                              e.preventDefault();
                              applyRangeSelect("temp");
                            }
                          }}
                        />
                        {parsedTempRange && (
                          <span className="ext-scope-search-hint">回车选中 {filteredTempProfiles.length} 个</span>
                        )}
                      </div>
                      {rangeHint && <div className="ext-scope-range-feedback">{rangeHint}</div>}
                      <div className="ext-scope-list">
                        {tempScopeMode === "all" ? (
                          <div className="ext-scope-empty-tip">已勾选「同时应用到全部短期环境」，取消勾选后可单独挑选短期环境。</div>
                        ) : tempProfilesLoading ? (
                          <div className="ext-scope-empty-tip">正在加载短期环境列表…</div>
                        ) : filteredTempProfiles.length === 0 ? (
                          <div className="ext-scope-empty-tip">暂无匹配的短期环境</div>
                        ) : (
                          filteredTempProfiles.map((p) => {
                            const no = getProfileNumericNo(p);
                            return (
                              <label key={p.id} className="ext-scope-item">
                                <input type="checkbox" checked={tempScopeValues.includes(p.id)} onChange={() => toggleTempScopeValue(p.id)} />
                                {no !== null && <span className="ext-scope-no-tag">#{no}</span>}
                                <span>{p.name || p.id}</span>
                                <small>{p.group || "短期"}</small>
                              </label>
                            );
                          })
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="ext-scope-search">
                        <input
                          type="text"
                          placeholder={
                            scopeMode === "profiles"
                              ? "搜索名称，或输入编号范围如 5-8、5-8,10-12 按回车批量选中"
                              : t("Search…")
                          }
                          value={scopeFilter}
                          onChange={(e) => { setScopeFilter(e.target.value); setRangeHint(null); }}
                          onKeyDown={(e) => {
                            if (scopeMode === "profiles" && e.key === "Enter" && parsedMainRange) {
                              e.preventDefault();
                              applyRangeSelect("main");
                            }
                          }}
                        />
                        {scopeMode === "profiles" && parsedMainRange && (
                          <span className="ext-scope-search-hint">回车选中 {filteredScopeProfiles.length} 个</span>
                        )}
                      </div>
                      {scopeMode === "profiles" && rangeHint && <div className="ext-scope-range-feedback">{rangeHint}</div>}
                      <div className="ext-scope-list">
                        {scopeMode === "groups" && (
                          groups.filter((g) => !scopeFilter.trim() || g.toLowerCase().includes(scopeFilter.trim().toLowerCase())).map((g) => (
                            <label key={g} className="ext-scope-item">
                              <input type="checkbox" checked={scopeValues.includes(g)} onChange={() => toggleScopeValue(g)} />
                              <span>{g}</span>
                              <small>{groupCounts.get(g) ?? 0}</small>
                            </label>
                          ))
                        )}
                        {scopeMode === "platforms" && (
                          platformChoices
                            .filter((p) => !scopeFilter.trim() || p.label.toLowerCase().includes(scopeFilter.trim().toLowerCase()) || p.value.toLowerCase().includes(scopeFilter.trim().toLowerCase()))
                            .map((p) => (
                              <label key={p.value} className="ext-scope-item">
                                <input type="checkbox" checked={scopeValues.includes(p.value)} onChange={() => toggleScopeValue(p.value)} />
                                <span>{p.label}</span>
                                <small>{p.count}</small>
                              </label>
                            ))
                        )}
                        {scopeMode === "profiles" && (
                          filteredScopeProfiles.length === 0 ? (
                            <div className="ext-scope-empty-tip">暂无匹配的环境</div>
                          ) : (
                            filteredScopeProfiles.map((p) => {
                              const no = getProfileNumericNo(p);
                              return (
                                <label key={p.id} className="ext-scope-item">
                                  <input type="checkbox" checked={scopeValues.includes(p.id)} onChange={() => toggleScopeValue(p.id)} />
                                  {no !== null && <span className="ext-scope-no-tag">#{no}</span>}
                                  <span>{p.name || p.id}</span>
                                  <small>{p.group}</small>
                                </label>
                              );
                            })
                          )
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}

              {!isTempWorkspace && tempScopeMode !== "all" && scopeMode !== "profiles" && inlineTempPickerOpen && (
                <div className="ext-scope-picker">
                  <div className="ext-scope-search">
                    <input
                      type="text"
                      placeholder="短期环境：搜索名称或输入编号范围 5-8,10-12 按回车选中"
                      value={tempScopeFilter}
                      onChange={(e) => { setTempScopeFilter(e.target.value); setRangeHint(null); }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && parsedTempRange) {
                          e.preventDefault();
                          applyRangeSelect("temp");
                        }
                      }}
                    />
                    {parsedTempRange && (
                      <span className="ext-scope-search-hint">回车选中 {filteredTempProfiles.length} 个</span>
                    )}
                  </div>
                  {rangeHint && <div className="ext-scope-range-feedback">{rangeHint}</div>}
                  <div className="ext-scope-list">
                    {tempProfilesLoading ? (
                      <div className="ext-scope-empty-tip">正在加载短期环境列表…</div>
                    ) : filteredTempProfiles.length === 0 ? (
                      <div className="ext-scope-empty-tip">暂无匹配的短期环境</div>
                    ) : (
                      filteredTempProfiles.map((p) => {
                        const no = getProfileNumericNo(p);
                        return (
                          <label key={p.id} className="ext-scope-item">
                            <input type="checkbox" checked={tempScopeValues.includes(p.id)} onChange={() => toggleTempScopeValue(p.id)} />
                            {no !== null && <span className="ext-scope-no-tag">#{no}</span>}
                            <span>{p.name || p.id}</span>
                            <small>{p.group || "短期"}</small>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn" disabled={scopeBusy} onClick={() => setScopeTargets(null)}>{t("Cancel")}</button>
              <button type="button" className="btn primary" disabled={scopeBusy} onClick={() => void saveScopeModal()}>
                {scopeBusy ? t("Saving…") : t("Confirm")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 3: Extension Settings (Screenshot 5) */}
      {settingsExit.shouldRender && shownSettingsTargets && (
        <div className={settingsExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"} onClick={() => { if (!settingsBusy) setSettingsTargets(null); }}>
          <div className="modal ext-modal" role="dialog" aria-modal="true" aria-labelledby="ext-settings-title" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head" id="ext-settings-title">
              <span>{t("Extension settings")}{shownSettingsTargets.length > 1 ? ` (${shownSettingsTargets.length})` : ""}</span>
              <button type="button" className="modal-close" aria-label={t("Close")} disabled={settingsBusy} onClick={() => setSettingsTargets(null)}>
                <CloseGlyph />
              </button>
            </div>
            <div className="modal-body">
              {settingsErr && <div className="modal-err" role="alert">{settingsErr}</div>}
              <div>
                <span className="ext-field-label">{t("Pin mode")}</span>
                <div className="ext-radio-col">
                  {(
                    [
                      ["none", t("Do not control, configure per profile")],
                      ["pin", t("Pin to toolbar")],
                      ["unpin", t("Unpin from toolbar")],
                    ] as Array<[ExtensionPinPolicy, string]>
                  ).map(([val, label]) => (
                    <label key={val} className="ext-radio-opt">
                      <input type="radio" name="ext-pin-policy" checked={pinPolicy === val} onChange={() => setPinPolicy(val)} />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <span className="ext-field-label">{t("Enable / Disable")}</span>
                <div className="ext-radio-col">
                  {(
                    [
                      ["none", t("Do not control, configure per profile")],
                      ["auto_enable", t("Auto-enable")],
                      ["auto_disable", t("Auto-disable")],
                    ] as Array<[ExtensionEnablePolicy, string]>
                  ).map(([val, label]) => (
                    <label key={val} className="ext-radio-opt">
                      <input type="radio" name="ext-enable-policy" checked={enablePolicy === val} onChange={() => setEnablePolicy(val)} />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn" disabled={settingsBusy} onClick={() => setSettingsTargets(null)}>{t("Cancel")}</button>
              <button type="button" className="btn primary" disabled={settingsBusy} onClick={() => void saveSettingsModal()}>
                {settingsBusy ? t("Saving…") : t("Confirm")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 4: Update Extension (Screenshot 3 + local package overwrite) */}
      {updateExit.shouldRender && shownUpdateTarget && (
        <div className={updateExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"} onClick={() => { if (!updateBusy) setUpdateTarget(null); }}>
          <div className="modal ext-modal" role="dialog" aria-modal="true" aria-labelledby="ext-update-title" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head" id="ext-update-title">
              <span>{t("Update extension")}</span>
              <button type="button" className="modal-close" aria-label={t("Close")} disabled={updateBusy} onClick={() => setUpdateTarget(null)}>
                <CloseGlyph />
              </button>
            </div>
            <div className="modal-body">
              {updateErr && <div className="modal-err" role="alert">{updateErr}</div>}
              {shownUpdateTarget.sourceType === "upload" ? (
                <div className="ext-upgrade-meta">
                  <div className="ext-upgrade-ver-row">
                    <span>{t("Current version:")}</span>
                    <strong>{shownUpdateTarget.version || "-"}</strong>
                  </div>
                  <p className="ext-modal-lead">{t("Upload a newer extension package to overwrite in place. Existing scope and settings will be preserved.")}</p>
                  <div className="ext-dropzone" onClick={() => upgradeFileInputRef.current?.click()}>
                    <PlusGlyph />
                    <div>{upgradePkgFile ? upgradePkgFile.name : t("Select new package (.zip / .crx / .xpi)")}</div>
                  </div>
                  <input
                    ref={upgradeFileInputRef}
                    type="file"
                    accept={shownUpdateTarget.engine === "firefox" ? ".xpi,application/x-xpinstall" : ".zip,.crx,application/zip,application/x-chrome-extension"}
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const file = e.target.files?.[0] ?? null;
                      setUpgradePkgFile(file);
                      setUpdateErr(null);
                      e.target.value = "";
                    }}
                  />
                </div>
              ) : (
                <div className="ext-upgrade-meta">
                  <p className="ext-modal-lead">{t("After updating, browser profiles will automatically update to the latest version of this extension on launch.")}</p>
                  <div className="ext-upgrade-ver-row">
                    <span>{t("Current version:")}</span>
                    <strong>{updateCheck?.currentVersion || shownUpdateTarget.version || "-"}</strong>
                  </div>
                  <div className="ext-upgrade-ver-row">
                    <span>{t("Target version:")}</span>
                    <strong>
                      {updateChecking
                        ? t("Checking…")
                        : updateCheck?.latestVersion
                          ? (updateCheck.hasUpdate ? updateCheck.latestVersion : `${updateCheck.latestVersion} (${t("Already latest")})`)
                          : "-"}
                    </strong>
                  </div>
                </div>
              )}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn" disabled={updateBusy} onClick={() => setUpdateTarget(null)}>{t("Cancel")}</button>
              <button
                type="button"
                className="btn primary"
                disabled={updateBusy || updateChecking || (shownUpdateTarget.sourceType === "upload" && !upgradePkgFile)}
                onClick={() => void commitSingleUpdate()}
              >
                {updateBusy ? t("Updating…") : t("Confirm")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
