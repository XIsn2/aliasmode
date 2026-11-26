import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "./i18n.tsx";
import {
  applySyncLayout,
  applySyncTabs,
  fetchSyncStatus,
  pauseSync,
  resumeSync,
  sendSyncBatchInput,
  serialLoader,
  setSyncFloatingBar,
  startSync,
  stopSync,
  updateSyncConfig,
  type SyncAutoTileMode,
  type SyncBatchInputMode,
  type SyncConfig,
  type SyncDelayRule,
  type SyncLayoutMode,
  type SyncRunningProfile,
  type SyncSortRule,
  type SyncStatus,
  type SyncTabAction,
} from "./api.ts";

export const SYNC_POLL_MS = 2000;

export function formatSyncSerialBadge(displayNo: string, serial: number): string {
  const raw = (displayNo ?? "").trim() || String(serial || 0);
  if (/^\d+$/.test(raw)) return `#${raw.padStart(2, "0")}`;
  return raw.startsWith("#") ? raw : `#${raw}`;
}

export function sortSyncRunningProfiles(
  profiles: SyncRunningProfile[],
  sortRule: SyncSortRule,
): SyncRunningProfile[] {
  const dir = sortRule === "SerialDesc" ? -1 : 1;
  return [...profiles].sort((a, b) => {
    if (a.syncEligible !== b.syncEligible) return a.syncEligible ? -1 : 1;
    const aNum = Number(a.displayNo) || a.serial || 0;
    const bNum = Number(b.displayNo) || b.serial || 0;
    if (aNum !== bNum) return (aNum - bNum) * dir;
    return a.name.localeCompare(b.name);
  });
}

export function resolveInitialSyncSelection(
  eligibleIds: string[],
  preferredIds?: string[],
): { masterId: string | null; slaveIds: string[] } {
  const eligibleSet = new Set(eligibleIds);
  if (preferredIds && preferredIds.length > 0) {
    const matched: string[] = [];
    const seen = new Set<string>();
    for (const id of preferredIds) {
      if (eligibleSet.has(id) && !seen.has(id)) {
        seen.add(id);
        matched.push(id);
      }
    }
    if (matched.length > 0) {
      return { masterId: matched[0]!, slaveIds: matched.slice(1) };
    }
  }
  if (eligibleIds.length > 0) {
    return { masterId: eligibleIds[0]!, slaveIds: eligibleIds.slice(1) };
  }
  return { masterId: null, slaveIds: [] };
}

export function parsePastedBatchLines(raw: string): {
  rows: Array<{ field1: string; field2: string }>;
  hasTab: boolean;
} {
  const lines = raw.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  let hasTab = false;
  const rows = lines.map((line) => {
    const tabIdx = line.indexOf("\t");
    if (tabIdx >= 0) {
      hasTab = true;
      return {
        field1: line.slice(0, tabIdx),
        field2: line.slice(tabIdx + 1),
      };
    }
    return { field1: line, field2: "" };
  });
  return { rows, hasTab };
}

export function buildBatchInputEntryText(field1: string, field2: string, dualField: boolean): string {
  if (dualField && field2.length > 0) return `${field1}\t${field2}`;
  return field1;
}

interface BatchRowDraft {
  field1: string;
  field2: string;
}

export interface SynchronizerViewProps {
  initialSelectedIds?: string[];
  selectionSeedKey?: number;
  onGoToProfiles: () => void;
  onSyncStateChange?: (status: "stopped" | "running" | "paused", activeSlaveCount: number) => void;
}

export function SynchronizerView({
  initialSelectedIds,
  selectionSeedKey = 0,
  onGoToProfiles,
  onSyncStateChange,
}: SynchronizerViewProps) {
  const { t } = useTranslation();

  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [pollError, setPollError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Local selection state while stopped (or seeded from Profiles multi-select toolbar)
  const [masterId, setMasterId] = useState<string | null>(null);
  const [selectedSlaveIds, setSelectedSlaveIds] = useState<Set<string>>(new Set());
  const appliedSeedRef = useRef<number>(-1);
  const hadEligibleRef = useRef(false);

  // Layout custom grid controls
  const [customGridOpen, setCustomGridOpen] = useState(false);
  const [customRows, setCustomRows] = useState("0");
  const [customCols, setCustomCols] = useState("3");
  const [customStartX, setCustomStartX] = useState("0");
  const [customStartY, setCustomStartY] = useState("0");
  const [customGapX, setCustomGapX] = useState("0");
  const [customGapY, setCustomGapY] = useState("0");

  // Multi-tab URL drawers
  const [sameUrlOpen, setSameUrlOpen] = useState(false);
  const [sameUrlValue, setSameUrlValue] = useState("https://");
  const [diffUrlsOpen, setDiffUrlsOpen] = useState(false);
  const [diffUrlsText, setDiffUrlsText] = useState("");

  // Batch input state
  const [batchMode, setBatchMode] = useState<SyncBatchInputMode>("Same");
  const [sameText, setSameText] = useState("");
  const [dualFieldTab, setDualFieldTab] = useState(false);
  const [batchRows, setBatchRows] = useState<Record<string, BatchRowDraft>>({});
  const [randomMin, setRandomMin] = useState("0.001");
  const [randomMax, setRandomMax] = useState("0.009");
  const [randomDecimals, setRandomDecimals] = useState("3");
  const [clearFirst, setClearFirst] = useState(true);
  const [pressEnter, setPressEnter] = useState(false);

  // Delay numeric drafts (so typing decimal values doesn't jump mid-keystroke)
  const [clickMinDraft, setClickMinDraft] = useState("0.05");
  const [clickMaxDraft, setClickMaxDraft] = useState("0.30");
  const [typeMinDraft, setTypeMinDraft] = useState("0.02");
  const [typeMaxDraft, setTypeMaxDraft] = useState("0.10");
  const editingDelayFieldRef = useRef<string | null>(null);

  const onSyncStateChangeRef = useRef(onSyncStateChange);
  onSyncStateChangeRef.current = onSyncStateChange;

  const flashNotice = useCallback((msg: string) => {
    setActionNotice(msg);
    window.setTimeout(() => {
      setActionNotice((cur) => (cur === msg ? null : cur));
    }, 3200);
  }, []);

  const applySyncSnapshot = useCallback(
    (next: SyncStatus) => {
      setSync(next);
      setPollError(null);
      onSyncStateChangeRef.current?.(next.status, next.activeSlaveCount);

      if (editingDelayFieldRef.current !== "clickMin") {
        setClickMinDraft(String(next.config.clickDelayMinSec));
      }
      if (editingDelayFieldRef.current !== "clickMax") {
        setClickMaxDraft(String(next.config.clickDelayMaxSec));
      }
      if (editingDelayFieldRef.current !== "typeMin") {
        setTypeMinDraft(String(next.config.typeDelayMinSec));
      }
      if (editingDelayFieldRef.current !== "typeMax") {
        setTypeMaxDraft(String(next.config.typeDelayMaxSec));
      }

      const ordered = sortSyncRunningProfiles(next.runningProfiles, next.config.sortRule);
      const eligibleIds = ordered.filter((p) => p.syncEligible).map((p) => p.id);
      const eligibleSet = new Set(eligibleIds);

      // If sync is actively running or paused, mirror the authoritative active session
      if (next.status === "running" || next.status === "paused") {
        const activeMaster = next.masterProfileId && eligibleSet.has(next.masterProfileId)
          ? next.masterProfileId
          : eligibleIds[0] ?? null;
        const activeSlaves = new Set(
          next.slaveProfileIds.filter((id) => id !== activeMaster && eligibleSet.has(id)),
        );
        setMasterId(activeMaster);
        setSelectedSlaveIds(activeSlaves);
        hadEligibleRef.current = eligibleIds.length > 0;
        if (appliedSeedRef.current !== selectionSeedKey) {
          appliedSeedRef.current = selectionSeedKey;
        }
        return;
      }

      // If user arrived with a fresh selection from Profiles toolbar, apply it once eligible profiles load
      if (appliedSeedRef.current !== selectionSeedKey) {
        appliedSeedRef.current = selectionSeedKey;
        const seeded = resolveInitialSyncSelection(eligibleIds, initialSelectedIds);
        setMasterId(seeded.masterId);
        setSelectedSlaveIds(new Set(seeded.slaveIds));
        hadEligibleRef.current = eligibleIds.length > 0;
        return;
      }

      if (eligibleIds.length === 0) {
        hadEligibleRef.current = false;
        setMasterId(null);
        setSelectedSlaveIds(new Set());
        return;
      }

      // First time eligible profiles appear (e.g., initial mount or user just opened browsers)
      if (!hadEligibleRef.current) {
        hadEligibleRef.current = true;
        const seeded = resolveInitialSyncSelection(eligibleIds, initialSelectedIds);
        setMasterId(seeded.masterId);
        setSelectedSlaveIds(new Set(seeded.slaveIds));
        return;
      }

      // Reconcile local stopped selection against still-open eligible profiles
      setMasterId((prevMaster) => {
        const validMaster = prevMaster && eligibleSet.has(prevMaster) ? prevMaster : eligibleIds[0] ?? null;
        setSelectedSlaveIds((prevSlaves) => {
          const pruned = new Set<string>();
          for (const id of prevSlaves) {
            if (eligibleSet.has(id) && id !== validMaster) pruned.add(id);
          }
          return pruned;
        });
        return validMaster;
      });
    },
    [initialSelectedIds, selectionSeedKey],
  );

  // Re-apply toolbar seed immediately if selectionSeedKey bumps while already mounted
  useEffect(() => {
    if (!sync || sync.status !== "stopped") return;
    if (appliedSeedRef.current === selectionSeedKey) return;
    appliedSeedRef.current = selectionSeedKey;
    const ordered = sortSyncRunningProfiles(sync.runningProfiles, sync.config.sortRule);
    const eligibleIds = ordered.filter((p) => p.syncEligible).map((p) => p.id);
    const seeded = resolveInitialSyncSelection(eligibleIds, initialSelectedIds);
    setMasterId(seeded.masterId);
    setSelectedSlaveIds(new Set(seeded.slaveIds));
  }, [initialSelectedIds, selectionSeedKey, sync]);

  const fetchLatest = useCallback(async () => {
    try {
      const next = await fetchSyncStatus();
      applySyncSnapshot(next);
    } catch (err) {
      setPollError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [applySyncSnapshot]);

  const fetchLatestRef = useRef(fetchLatest);
  fetchLatestRef.current = fetchLatest;
  const loaderRef = useRef(serialLoader(() => fetchLatestRef.current()));

  useEffect(() => {
    void loaderRef.current.load();
    const timer = window.setInterval(() => {
      loaderRef.current.poll();
    }, SYNC_POLL_MS);
    return () => window.clearInterval(timer);
  }, []);

  const runSyncAction = async (key: string, fn: () => Promise<SyncStatus>, doneNotice?: string) => {
    if (busyAction) return;
    setBusyAction(key);
    setActionError(null);
    try {
      const next = await fn();
      applySyncSnapshot(next);
      if (doneNotice) flashNotice(doneNotice);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
      void loaderRef.current.load();
    } finally {
      setBusyAction(null);
    }
  };

  const sortRule: SyncSortRule = sync?.config.sortRule ?? "SerialAsc";
  const orderedProfiles = useMemo(
    () => sortSyncRunningProfiles(sync?.runningProfiles ?? [], sortRule),
    [sync?.runningProfiles, sortRule],
  );
  const eligibleProfiles = useMemo(
    () => orderedProfiles.filter((p) => p.syncEligible),
    [orderedProfiles],
  );
  const eligibleIds = useMemo(() => eligibleProfiles.map((p) => p.id), [eligibleProfiles]);
  const eligibleSet = useMemo(() => new Set(eligibleIds), [eligibleIds]);

  const effectiveMasterId = masterId && eligibleSet.has(masterId) ? masterId : null;
  const effectiveSlaveIds = useMemo(() => {
    const set = new Set<string>();
    for (const id of selectedSlaveIds) {
      if (id !== effectiveMasterId && eligibleSet.has(id)) set.add(id);
    }
    return set;
  }, [effectiveMasterId, eligibleSet, selectedSlaveIds]);

  // Selected target profiles (Master first, followed by selected Slaves in sort order)
  const selectedTargetProfiles = useMemo(() => {
    const result: SyncRunningProfile[] = [];
    if (effectiveMasterId) {
      const m = eligibleProfiles.find((p) => p.id === effectiveMasterId);
      if (m) result.push(m);
    }
    for (const p of eligibleProfiles) {
      if (p.id !== effectiveMasterId && effectiveSlaveIds.has(p.id)) {
        result.push(p);
      }
    }
    return result;
  }, [effectiveMasterId, effectiveSlaveIds, eligibleProfiles]);

  const targetProfileIds = useMemo(
    () => selectedTargetProfiles.map((p) => p.id),
    [selectedTargetProfiles],
  );

  const orderedSlaveIds = useMemo(
    () => eligibleProfiles.filter((p) => effectiveSlaveIds.has(p.id)).map((p) => p.id),
    [effectiveSlaveIds, eligibleProfiles],
  );

  const syncReady = sync !== null && sync.supported && sync.binaryReady;
  const status = sync?.status ?? "stopped";
  const canStartSync =
    syncReady &&
    status === "stopped" &&
    effectiveMasterId !== null &&
    orderedSlaveIds.length >= 1;
  const canActOnSelected = syncReady && selectedTargetProfiles.length >= 1;
  const allEligibleSelected =
    eligibleProfiles.length > 0 &&
    effectiveMasterId !== null &&
    effectiveSlaveIds.size === Math.max(0, eligibleProfiles.length - 1);

  const handleSelectAllEligible = (checked: boolean) => {
    if (eligibleProfiles.length === 0) return;
    if (checked) {
      const m = effectiveMasterId ?? eligibleProfiles[0]!.id;
      setMasterId(m);
      setSelectedSlaveIds(new Set(eligibleIds.filter((id) => id !== m)));
    } else {
      setSelectedSlaveIds(new Set());
      if (eligibleProfiles.length === 1) setMasterId(null);
    }
  };

  const handleSetMaster = async (newMasterId: string) => {
    if (!eligibleSet.has(newMasterId)) return;
    const nextSlaves = new Set(effectiveSlaveIds);
    nextSlaves.delete(newMasterId);
    if (effectiveMasterId && effectiveMasterId !== newMasterId) {
      nextSlaves.add(effectiveMasterId);
    }
    setMasterId(newMasterId);
    setSelectedSlaveIds(nextSlaves);

    if (status === "running" || status === "paused") {
      const slaveList = eligibleIds.filter((id) => nextSlaves.has(id));
      if (slaveList.length >= 1) {
        await runSyncAction(
          "set-master",
          () => startSync({ masterProfileId: newMasterId, slaveProfileIds: slaveList }),
          t("Switched Master window"),
        );
      }
    }
  };

  const handleToggleSlave = async (profileId: string) => {
    if (!eligibleSet.has(profileId)) return;
    if (profileId === effectiveMasterId) {
      // Unchecking Master promotes the first selected slave (if any) to Master
      const remaining = orderedSlaveIds;
      if (remaining.length > 0) {
        const nextMaster = remaining[0]!;
        const nextSlaves = new Set(remaining.slice(1));
        setMasterId(nextMaster);
        setSelectedSlaveIds(nextSlaves);
      } else {
        setMasterId(null);
      }
      return;
    }

    if (!effectiveMasterId) {
      setMasterId(profileId);
      return;
    }

    const nextSlaves = new Set(effectiveSlaveIds);
    if (nextSlaves.has(profileId)) nextSlaves.delete(profileId);
    else nextSlaves.add(profileId);
    setSelectedSlaveIds(nextSlaves);

    if (status === "running" || status === "paused") {
      const slaveList = eligibleIds.filter((id) => nextSlaves.has(id));
      if (slaveList.length === 0) {
        await runSyncAction("stop", () => stopSync());
      } else {
        await runSyncAction("roster", () =>
          startSync({ masterProfileId: effectiveMasterId, slaveProfileIds: slaveList }),
        );
      }
    }
  };

  const handleStart = () => {
    if (!effectiveMasterId || orderedSlaveIds.length === 0) return;
    void runSyncAction(
      "start",
      () => startSync({ masterProfileId: effectiveMasterId, slaveProfileIds: orderedSlaveIds }),
      t("Synchronization started"),
    );
  };

  const handlePause = () => void runSyncAction("pause", () => pauseSync(), t("Synchronization paused"));
  const handleResume = () => void runSyncAction("resume", () => resumeSync(), t("Synchronization resumed"));
  const handleStop = () => void runSyncAction("stop", () => stopSync(), t("Synchronization stopped"));

  const handleToggleFloatingBar = () => {
    const nextVisible = !(sync?.floatingBarVisible ?? false);
    void runSyncAction("floating-bar", () => setSyncFloatingBar(nextVisible));
  };

  const handleLayout = (mode: SyncLayoutMode) => {
    if (!targetProfileIds.length) return;
    void runSyncAction(
      `layout:${mode}`,
      () =>
        applySyncLayout({
          mode,
          profileIds: targetProfileIds,
          masterProfileId: effectiveMasterId ?? undefined,
        }),
      t("Applied window layout"),
    );
  };

  const handleCustomLayout = () => {
    if (!targetProfileIds.length) return;
    const rows = Math.max(0, Math.floor(Number(customRows) || 0));
    const cols = Math.max(0, Math.floor(Number(customCols) || 0));
    const startX = Math.floor(Number(customStartX) || 0);
    const startY = Math.floor(Number(customStartY) || 0);
    const gapX = Math.max(0, Math.floor(Number(customGapX) || 0));
    const gapY = Math.max(0, Math.floor(Number(customGapY) || 0));
    void runSyncAction(
      "layout:Custom",
      () =>
        applySyncLayout({
          mode: "Custom",
          profileIds: targetProfileIds,
          masterProfileId: effectiveMasterId ?? undefined,
          rows,
          cols,
          startX,
          startY,
          gapX,
          gapY,
        }),
      t("Applied custom grid layout"),
    );
  };

  const handleTabs = (action: SyncTabAction) => {
    if (!targetProfileIds.length) return;
    void runSyncAction(
      `tabs:${action}`,
      () =>
        applySyncTabs({
          action,
          masterProfileId: effectiveMasterId ?? undefined,
          profileIds: targetProfileIds,
        }),
      t("Tab action completed"),
    );
  };

  const normalizeUrl = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return trimmed;
    return `https://${trimmed}`;
  };

  const handleOpenSameUrl = () => {
    const url = normalizeUrl(sameUrlValue);
    if (!url || !targetProfileIds.length) return;
    void runSyncAction(
      "tabs:OpenSameUrl",
      async () => {
        const res = await applySyncTabs({
          action: "OpenSameUrl",
          masterProfileId: effectiveMasterId ?? undefined,
          profileIds: targetProfileIds,
          url,
        });
        setSameUrlOpen(false);
        return res;
      },
      t("Opened URL across selected windows"),
    );
  };

  const parsedDiffUrls = useMemo(
    () =>
      diffUrlsText
        .split(/\r?\n/)
        .map(normalizeUrl)
        .filter(Boolean),
    [diffUrlsText],
  );

  const handleOpenDifferentUrls = () => {
    if (parsedDiffUrls.length === 0 || !targetProfileIds.length) return;
    void runSyncAction(
      "tabs:OpenDifferentUrls",
      async () => {
        const res = await applySyncTabs({
          action: "OpenDifferentUrls",
          masterProfileId: effectiveMasterId ?? undefined,
          profileIds: targetProfileIds,
          urls: parsedDiffUrls,
        });
        setDiffUrlsOpen(false);
        return res;
      },
      t("Opened per-window URLs"),
    );
  };

  const updateBatchRowField = (profileId: string, field: "field1" | "field2", value: string) => {
    setBatchRows((prev) => {
      const cur = prev[profileId] ?? { field1: "", field2: "" };
      return { ...prev, [profileId]: { ...cur, [field]: value } };
    });
  };

  const handleRowPaste = (startIndex: number, rawText: string): boolean => {
    if (!rawText.includes("\n") && !rawText.includes("\t")) return false;
    const { rows, hasTab } = parsePastedBatchLines(rawText);
    if (hasTab && !dualFieldTab) setDualFieldTab(true);
    setBatchRows((prev) => {
      const next = { ...prev };
      for (let i = 0; i < rows.length && startIndex + i < selectedTargetProfiles.length; i++) {
        const target = selectedTargetProfiles[startIndex + i]!;
        const item = rows[i]!;
        const existing = next[target.id] ?? { field1: "", field2: "" };
        next[target.id] = {
          field1: item.field1,
          field2: hasTab ? item.field2 : existing.field2,
        };
      }
      return next;
    });
    return true;
  };

  const handleSendBatchInput = () => {
    if (!targetProfileIds.length) return;
    if (batchMode === "Same") {
      if (!sameText && !clearFirst) return;
      void runSyncAction(
        "batch-input",
        () =>
          sendSyncBatchInput({
            mode: "Same",
            profileIds: targetProfileIds,
            sameText,
            clearFirst,
            pressEnter,
          }),
        t("Batch input sent"),
      );
      return;
    }

    if (batchMode === "Sequential") {
      const entries = selectedTargetProfiles.map((p) => {
        const row = batchRows[p.id] ?? { field1: "", field2: "" };
        return {
          profileId: p.id,
          text: buildBatchInputEntryText(row.field1, row.field2, dualFieldTab),
        };
      });
      void runSyncAction(
        "batch-input",
        () =>
          sendSyncBatchInput({
            mode: "Sequential",
            profileIds: targetProfileIds,
            entries,
            clearFirst,
            pressEnter,
          }),
        t("Batch input sent"),
      );
      return;
    }

    const minNum = Number(randomMin);
    const maxNum = Number(randomMax);
    const decNum = Math.min(10, Math.max(0, Math.floor(Number(randomDecimals) || 0)));
    if (!Number.isFinite(minNum) || !Number.isFinite(maxNum)) {
      setActionError(t("Enter a valid numeric range for random number input."));
      return;
    }
    const lo = Math.min(minNum, maxNum);
    const hi = Math.max(minNum, maxNum);
    void runSyncAction(
      "batch-input",
      () =>
        sendSyncBatchInput({
          mode: "RandomNumber",
          profileIds: targetProfileIds,
          randomMin: lo,
          randomMax: hi,
          randomDecimals: decNum,
          clearFirst,
          pressEnter,
        }),
      t("Batch input sent"),
    );
  };

  const saveConfigPatch = (patch: Partial<SyncConfig>) => {
    void runSyncAction("config", () => updateSyncConfig(patch));
  };

  const commitDelayRange = (kind: "click" | "type") => {
    editingDelayFieldRef.current = null;
    if (!sync) return;
    if (kind === "click") {
      const minV = Math.max(0, Number(clickMinDraft) || 0);
      const maxV = Math.max(minV, Number(clickMaxDraft) || 0);
      setClickMinDraft(String(minV));
      setClickMaxDraft(String(maxV));
      if (minV !== sync.config.clickDelayMinSec || maxV !== sync.config.clickDelayMaxSec) {
        saveConfigPatch({ clickDelayMinSec: minV, clickDelayMaxSec: maxV });
      }
    } else {
      const minV = Math.max(0, Number(typeMinDraft) || 0);
      const maxV = Math.max(minV, Number(typeMaxDraft) || 0);
      setTypeMinDraft(String(minV));
      setTypeMaxDraft(String(maxV));
      if (minV !== sync.config.typeDelayMinSec || maxV !== sync.config.typeDelayMaxSec) {
        saveConfigPatch({ typeDelayMinSec: minV, typeDelayMaxSec: maxV });
      }
    }
  };

  const cfg: SyncConfig = sync?.config ?? {
    syncKeyboard: true,
    syncMouseClick: true,
    syncMouseWheel: true,
    syncMouseMove: true,
    enableClickDelay: false,
    clickDelayMinSec: 0.05,
    clickDelayMaxSec: 0.3,
    delayRule: "Serial",
    enableTypeDelay: false,
    typeDelayMinSec: 0.02,
    typeDelayMaxSec: 0.1,
    sortRule: "SerialAsc",
    autoTileOnStart: "Uniform",
    showFloatingBar: true,
  };

  const bannerError = actionError ?? sync?.lastError ?? pollError;

  return (
    <div className="workspace sync-page">
      {/* 1. Header / Control Strip */}
      <section className="sync-control-strip" aria-label={t("Synchronizer controls")}>
        <div className="sync-status-cluster">
          <span className={`sync-status-badge ${status}`}>
            <span className="sync-status-dot" />
            {status === "running"
              ? t("Syncing")
              : status === "paused"
                ? t("Paused")
                : t("Stopped")}
          </span>
          <span className="sync-slave-count">
            {status === "stopped"
              ? t("{count} slave windows selected", { count: effectiveSlaveIds.size })
              : t("{count} active slaves", { count: sync?.activeSlaveCount ?? effectiveSlaveIds.size })}
          </span>
          <div className="sync-hotkeys" aria-label={t("Global hotkeys")}>
            <span className="sync-hotkey-pill" title={t("Start or pause synchronization")}>
              <kbd>Ctrl+Alt+S</kbd>
              <span>{t("Start / Pause")}</span>
            </span>
            <span className="sync-hotkey-pill" title={t("Show or hide floating control bar")}>
              <kbd>Ctrl+Alt+H</kbd>
              <span>{t("Floating Bar")}</span>
            </span>
            <span className="sync-hotkey-pill" title={t("Bring synced windows to front")}>
              <kbd>Ctrl+Alt+V</kbd>
              <span>{t("Bring All to Front")}</span>
            </span>
          </div>
        </div>

        <div className="sync-primary-actions">
          {status === "stopped" ? (
            <button
              type="button"
              className="btn primary"
              disabled={!canStartSync || busyAction !== null}
              onClick={handleStart}
            >
              {busyAction === "start" ? t("Starting…") : t("Start Sync")}
            </button>
          ) : status === "running" ? (
            <button
              type="button"
              className="btn warn"
              disabled={busyAction !== null}
              onClick={handlePause}
            >
              {t("Pause")}
            </button>
          ) : (
            <button
              type="button"
              className="btn primary"
              disabled={busyAction !== null}
              onClick={handleResume}
            >
              {t("Resume")}
            </button>
          )}

          <button
            type="button"
            className={status !== "stopped" ? "btn solid-danger" : "btn"}
            disabled={status === "stopped" || busyAction !== null}
            onClick={handleStop}
          >
            {t("Stop Sync")}
          </button>

          <button
            type="button"
            className={`btn${sync?.floatingBarVisible ? " accent" : ""}`}
            disabled={!syncReady || busyAction !== null}
            onClick={handleToggleFloatingBar}
            title="Ctrl+Alt+H"
          >
            {t("Floating Bar")}
            <kbd className="sync-btn-kbd">Ctrl+Alt+H</kbd>
          </button>

          <button
            type="button"
            className="btn"
            disabled={!canActOnSelected || busyAction !== null}
            onClick={() => handleLayout("BringAllToFront")}
            title="Ctrl+Alt+V"
          >
            {t("Bring All to Front")}
            <kbd className="sync-btn-kbd">Ctrl+Alt+V</kbd>
          </button>
        </div>
      </section>

      {/* Capability / Engine / Error Banners */}
      {sync && !sync.supported && (
        <div className="sync-banner error" role="alert">
          <strong>{t("Synchronizer unavailable")}</strong>
          <span>{sync.unsupportedReason || t("Multi-window synchronizer is currently supported on Windows only.")}</span>
        </div>
      )}
      {sync && sync.supported && !sync.binaryReady && (
        <div className="sync-banner warn" role="alert">
          <strong>{t("Sync engine binary not ready")}</strong>
          <span>{t("The native Windows synchronizer engine (aliasmode-sync-engine.exe) was not found.")}</span>
        </div>
      )}
      {bannerError && (
        <div className="sync-banner error" role="alert">
          <span>{bannerError}</span>
          {actionError && (
            <button type="button" className="btn xs ghost" onClick={() => setActionError(null)}>
              {t("Dismiss")}
            </button>
          )}
        </div>
      )}
      {actionNotice && (
        <div className="sync-banner ok" role="status">
          <span>{actionNotice}</span>
        </div>
      )}

      {/* 2. Running Environments Selection Table */}
      <section className="sync-card">
        <header className="sync-card-head">
          <div>
            <h2>{t("Running Environments")}</h2>
            <p>
              {t("{eligible} Chromium eligible · {total} running", {
                eligible: eligibleProfiles.length,
                total: orderedProfiles.length,
              })}
            </p>
          </div>
          <div className="sync-head-tools">
            {eligibleProfiles.length > 0 && (
              <label className="sync-check-label">
                <input
                  type="checkbox"
                  checked={allEligibleSelected}
                  onChange={(e) => handleSelectAllEligible(e.target.checked)}
                />
                <span>{t("Select All Eligible")}</span>
              </label>
            )}
            <button
              type="button"
              className="btn sm"
              disabled={busyAction !== null}
              onClick={() => void loaderRef.current.load()}
            >
              {t("Refresh")}
            </button>
          </div>
        </header>

        {loading && !sync ? (
          <div className="sync-empty">
            <p>{t("Loading…")}</p>
          </div>
        ) : orderedProfiles.length === 0 ? (
          <div className="sync-empty">
            <h3>{t("No running browser environments")}</h3>
            <p>{t("Open at least 2 Chromium profiles first to synchronize keyboard, mouse, layouts, and tabs across windows.")}</p>
            <button type="button" className="btn primary" onClick={onGoToProfiles}>
              {t("Go to Profiles")}
            </button>
          </div>
        ) : (
          <>
            {eligibleProfiles.length < 2 && (
              <div className="sync-guide-bar">
                <span>
                  {t("Open at least 2 Chromium profiles to start live input sync (1 Master + 1 or more Slaves).")}
                </span>
                <button type="button" className="btn sm primary" onClick={onGoToProfiles}>
                  {t("Go to Profiles")}
                </button>
              </div>
            )}
            <div className="sync-table-wrap">
              <table className="profile-table sync-table">
                <thead>
                  <tr>
                    <th className="chk">
                      <input
                        type="checkbox"
                        aria-label={t("Select All Eligible")}
                        checked={allEligibleSelected}
                        disabled={eligibleProfiles.length === 0}
                        onChange={(e) => handleSelectAllEligible(e.target.checked)}
                      />
                    </th>
                    <th style={{ width: 84 }}>{t("No.")}</th>
                    <th>{t("Profile")}</th>
                    <th style={{ width: 140 }}>{t("Group")}</th>
                    <th style={{ width: 190 }}>{t("Proxy")}</th>
                    <th style={{ width: 150 }}>{t("Browser")}</th>
                    <th style={{ width: 156, textAlign: "right" }}>{t("Sync Role")}</th>
                  </tr>
                </thead>
                <tbody>
                  {orderedProfiles.map((p) => {
                    const isMaster = p.syncEligible && p.id === effectiveMasterId;
                    const isSlave = p.syncEligible && effectiveSlaveIds.has(p.id);
                    const isIncluded = isMaster || isSlave;
                    const badge = formatSyncSerialBadge(p.displayNo, p.serial);
                    return (
                      <tr
                        key={p.id}
                        className={`${!p.syncEligible ? "sync-row-disabled" : isMaster ? "sync-row-master" : isSlave ? "selected" : ""}`}
                      >
                        <td className="chk">
                          <input
                            type="checkbox"
                            aria-label={`${t("Include in sync")}: ${p.name}`}
                            checked={isIncluded}
                            disabled={!p.syncEligible || busyAction !== null}
                            onChange={() => void handleToggleSlave(p.id)}
                          />
                        </td>
                        <td>
                          <span className={`sync-serial-badge${isMaster ? " master" : ""}`}>{badge}</span>
                        </td>
                        <td>
                          <div className="sync-profile-cell">
                            <strong>{p.name}</strong>
                            {p.notes && <small className="sync-profile-note">{p.notes}</small>}
                          </div>
                        </td>
                        <td>
                          {p.group ? <span className="chip">{p.group}</span> : <span className="muted">—</span>}
                        </td>
                        <td>
                          <span className="mono sync-proxy-text">{p.proxySummary || t("Direct")}</span>
                        </td>
                        <td>
                          <div className="sync-engine-cell">
                            <span className={`sync-engine-pill ${p.engine}`}>
                              {p.engine === "firefox" ? "Firefox" : "Chromium"}
                            </span>
                            {!p.syncEligible && (
                              <span className="sync-chromium-only">{t("Chromium only")}</span>
                            )}
                          </div>
                        </td>
                        <td style={{ textAlign: "right" }}>
                          {!p.syncEligible ? (
                            <span className="sync-chromium-only">{t("Chromium only")}</span>
                          ) : isMaster ? (
                            <span className="sync-role-badge master">{t("Master")}</span>
                          ) : (
                            <button
                              type="button"
                              className="btn xs"
                              disabled={busyAction !== null}
                              onClick={() => void handleSetMaster(p.id)}
                            >
                              {t("Set as Master")}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* 3. Window Layout & Multi-Tab Quick Bar */}
      <section className="sync-quick-grid">
        <div className="sync-card">
          <header className="sync-card-head compact">
            <div>
              <h2>{t("Window Layout")}</h2>
              <p>{t("Arrange selected Chromium windows instantly, even while sync is stopped.")}</p>
            </div>
          </header>
          <div className="sync-card-body">
            <div className="sync-btn-wrap">
              <button
                type="button"
                className="btn"
                disabled={!canActOnSelected || busyAction !== null}
                onClick={() => handleLayout("Uniform")}
              >
                {t("Uniform Grid")}
              </button>
              <button
                type="button"
                className="btn"
                disabled={!canActOnSelected || busyAction !== null}
                onClick={() => handleLayout("MasterLeft")}
              >
                {t("Master Left")}
              </button>
              <button
                type="button"
                className="btn"
                disabled={!canActOnSelected || busyAction !== null}
                onClick={() => handleLayout("Cascade")}
              >
                {t("Cascade")}
              </button>
              <button
                type="button"
                className="btn"
                disabled={!canActOnSelected || busyAction !== null}
                onClick={() => handleLayout("UnifySize")}
              >
                {t("Unify Size")}
              </button>
              <button
                type="button"
                className={`btn${customGridOpen ? " accent" : ""}`}
                disabled={!canActOnSelected || busyAction !== null}
                aria-expanded={customGridOpen}
                onClick={() => setCustomGridOpen((o) => !o)}
              >
                {t("Custom Grid")}
              </button>
              <button
                type="button"
                className="btn"
                disabled={!canActOnSelected || busyAction !== null}
                onClick={() => handleLayout("BringAllToFront")}
              >
                {t("Bring All to Front")}
              </button>
            </div>

            {customGridOpen && (
              <div className="sync-drawer">
                <div className="sync-custom-grid-fields">
                  <label className="fld">
                    <span>{t("Rows (0 = auto)")}</span>
                    <input
                      type="number"
                      min={0}
                      value={customRows}
                      onChange={(e) => setCustomRows(e.target.value)}
                    />
                  </label>
                  <label className="fld">
                    <span>{t("Columns (0 = auto)")}</span>
                    <input
                      type="number"
                      min={0}
                      value={customCols}
                      onChange={(e) => setCustomCols(e.target.value)}
                    />
                  </label>
                  <label className="fld">
                    <span>{t("Start X")}</span>
                    <input
                      type="number"
                      value={customStartX}
                      onChange={(e) => setCustomStartX(e.target.value)}
                    />
                  </label>
                  <label className="fld">
                    <span>{t("Start Y")}</span>
                    <input
                      type="number"
                      value={customStartY}
                      onChange={(e) => setCustomStartY(e.target.value)}
                    />
                  </label>
                  <label className="fld">
                    <span>{t("Gap X (px)")}</span>
                    <input
                      type="number"
                      min={0}
                      value={customGapX}
                      onChange={(e) => setCustomGapX(e.target.value)}
                    />
                  </label>
                  <label className="fld">
                    <span>{t("Gap Y (px)")}</span>
                    <input
                      type="number"
                      min={0}
                      value={customGapY}
                      onChange={(e) => setCustomGapY(e.target.value)}
                    />
                  </label>
                </div>
                <div className="sync-drawer-actions">
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => setCustomGridOpen(false)}
                  >
                    {t("Cancel")}
                  </button>
                  <button
                    type="button"
                    className="btn primary sm"
                    disabled={!canActOnSelected || busyAction !== null}
                    onClick={handleCustomLayout}
                  >
                    {t("Apply Custom Grid")}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="sync-card">
          <header className="sync-card-head compact">
            <div>
              <h2>{t("Multi-Tab Quick Actions")}</h2>
              <p>{t("Manage tabs and open URLs across selected Chromium windows via CDP.")}</p>
            </div>
          </header>
          <div className="sync-card-body">
            <div className="sync-btn-wrap">
              <button
                type="button"
                className="btn"
                disabled={!syncReady || !effectiveMasterId || selectedTargetProfiles.length < 2 || busyAction !== null}
                onClick={() => handleTabs("UnifyToMaster")}
              >
                {t("Sync Tabs to Master")}
              </button>
              <button
                type="button"
                className={`btn${sameUrlOpen ? " accent" : ""}`}
                disabled={!canActOnSelected || busyAction !== null}
                aria-expanded={sameUrlOpen}
                onClick={() => {
                  setSameUrlOpen((o) => !o);
                  setDiffUrlsOpen(false);
                }}
              >
                {t("Open Same URL")}
              </button>
              <button
                type="button"
                className={`btn${diffUrlsOpen ? " accent" : ""}`}
                disabled={!canActOnSelected || busyAction !== null}
                aria-expanded={diffUrlsOpen}
                onClick={() => {
                  setDiffUrlsOpen((o) => !o);
                  setSameUrlOpen(false);
                }}
              >
                {t("Open Different URLs")}
              </button>
              <button
                type="button"
                className="btn"
                disabled={!canActOnSelected || busyAction !== null}
                onClick={() => handleTabs("CloseOther")}
              >
                {t("Close Other Tabs")}
              </button>
              <button
                type="button"
                className="btn"
                disabled={!canActOnSelected || busyAction !== null}
                onClick={() => handleTabs("CloseCurrent")}
              >
                {t("Close Current Tab")}
              </button>
              <button
                type="button"
                className="btn"
                disabled={!canActOnSelected || busyAction !== null}
                onClick={() => handleTabs("CloseBlank")}
              >
                {t("Close Blank Tabs")}
              </button>
            </div>

            {sameUrlOpen && (
              <form
                className="sync-drawer"
                onSubmit={(e) => {
                  e.preventDefault();
                  handleOpenSameUrl();
                }}
              >
                <label className="fld">
                  <span>{t("Target URL")}</span>
                  <div className="fld-row">
                    <input
                      type="text"
                      className="grow mono"
                      placeholder="https://example.com"
                      value={sameUrlValue}
                      onChange={(e) => setSameUrlValue(e.target.value)}
                    />
                    <button
                      type="submit"
                      className="btn primary"
                      disabled={!canActOnSelected || !sameUrlValue.trim() || busyAction !== null}
                    >
                      {t("Open URL")}
                    </button>
                    <button
                      type="button"
                      className="btn ghost"
                      onClick={() => setSameUrlOpen(false)}
                    >
                      {t("Cancel")}
                    </button>
                  </div>
                </label>
              </form>
            )}

            {diffUrlsOpen && (
              <div className="sync-drawer">
                <label className="fld">
                  <span>
                    {t("One URL per line ({urls} URL(s) · {windows} window(s))", {
                      urls: parsedDiffUrls.length,
                      windows: selectedTargetProfiles.length,
                    })}
                  </span>
                  <textarea
                    rows={5}
                    spellCheck={false}
                    placeholder={"https://example.com/account-1\nhttps://example.com/account-2"}
                    value={diffUrlsText}
                    onChange={(e) => setDiffUrlsText(e.target.value)}
                  />
                </label>
                <div className="sync-drawer-actions">
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => setDiffUrlsOpen(false)}
                  >
                    {t("Cancel")}
                  </button>
                  <button
                    type="button"
                    className="btn primary sm"
                    disabled={!canActOnSelected || parsedDiffUrls.length === 0 || busyAction !== null}
                    onClick={handleOpenDifferentUrls}
                  >
                    {t("Open URLs")}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 4. Bottom Grid: Batch Input + Sync Settings & Anti-Detect Delays */}
      <section className="sync-bottom-grid">
        {/* Batch Input Panel */}
        <div className="sync-card">
          <header className="sync-card-head compact">
            <div>
              <h2>{t("Batch Input")}</h2>
              <p>{t("Type identical text, distinct per-window credentials, or random decimals into focused fields.")}</p>
            </div>
          </header>

          <div className="tabs sync-subtabs" role="tablist" aria-label={t("Batch Input")}>
            <button
              type="button"
              role="tab"
              aria-selected={batchMode === "Same"}
              className={`tab${batchMode === "Same" ? " active" : ""}`}
              onClick={() => setBatchMode("Same")}
            >
              {t("Same Text")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={batchMode === "Sequential"}
              className={`tab${batchMode === "Sequential" ? " active" : ""}`}
              onClick={() => setBatchMode("Sequential")}
            >
              {t("Per-Window Text")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={batchMode === "RandomNumber"}
              className={`tab${batchMode === "RandomNumber" ? " active" : ""}`}
              onClick={() => setBatchMode("RandomNumber")}
            >
              {t("Random Number")}
            </button>
          </div>

          <div className="sync-card-body">
            {batchMode === "Same" ? (
              <label className="fld">
                <span>{t("Text for all selected windows")}</span>
                <textarea
                  rows={5}
                  placeholder={t("Enter text to send to every selected window…")}
                  value={sameText}
                  onChange={(e) => setSameText(e.target.value)}
                />
              </label>
            ) : batchMode === "Sequential" ? (
              <div className="sync-seq-wrap">
                <div className="sync-seq-toolbar">
                  <label className="sync-check-label">
                    <input
                      type="checkbox"
                      checked={dualFieldTab}
                      onChange={(e) => setDualFieldTab(e.target.checked)}
                    />
                    <span>{t("Dual-field login / mnemonic (Tab)")}</span>
                  </label>
                  <button
                    type="button"
                    className="btn xs ghost"
                    onClick={() => setBatchRows({})}
                  >
                    {t("Clear")}
                  </button>
                </div>
                <p className="sync-hint">
                  {t("1:1 aligned per window. Supports Tab-separated paste (username + Tab + password) across multiple rows.")}
                </p>

                {selectedTargetProfiles.length === 0 ? (
                  <div className="sync-seq-empty">
                    {t("Select at least 1 eligible Chromium window above to enter per-window text.")}
                  </div>
                ) : (
                  <div className="sync-seq-editor" role="group" aria-label={t("Per-Window Text")}>
                    {selectedTargetProfiles.map((p, idx) => {
                      const row = batchRows[p.id] ?? { field1: "", field2: "" };
                      const badge = formatSyncSerialBadge(p.displayNo, p.serial);
                      const isMaster = p.id === effectiveMasterId;
                      return (
                        <div key={p.id} className="sync-seq-row">
                          <div className="sync-seq-gutter" title={`${badge} ${p.name}`}>
                            <span className={`sync-serial-badge xs${isMaster ? " master" : ""}`}>{badge}</span>
                            <span className="sync-seq-name">{p.name}</span>
                          </div>
                          <input
                            type="text"
                            className="input sync-seq-input"
                            placeholder={dualFieldTab ? t("Field 1 (before Tab)") : t("Input text (or Tab-separated)")}
                            value={row.field1}
                            onChange={(e) => updateBatchRowField(p.id, "field1", e.target.value)}
                            onKeyDown={(e) => {
                              // Allow Shift/Alt-free Tab in single-column mode to expand dual-field Tab mode seamlessly if Ctrl+Tab or if user pastes \t
                              if (e.key === "Tab" && e.altKey) {
                                e.preventDefault();
                                setDualFieldTab(true);
                              }
                            }}
                            onPaste={(e) => {
                              const clip = e.clipboardData.getData("text");
                              if (handleRowPaste(idx, clip)) {
                                e.preventDefault();
                              }
                            }}
                          />
                          {dualFieldTab && (
                            <>
                              <span className="sync-tab-pill">Tab</span>
                              <input
                                type="text"
                                className="input sync-seq-input"
                                placeholder={t("Field 2 (after Tab)")}
                                value={row.field2}
                                onChange={(e) => updateBatchRowField(p.id, "field2", e.target.value)}
                              />
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <div className="sync-random-grid">
                <label className="fld">
                  <span>{t("Min")}</span>
                  <input
                    type="number"
                    step="any"
                    value={randomMin}
                    onChange={(e) => setRandomMin(e.target.value)}
                  />
                </label>
                <label className="fld">
                  <span>{t("Max")}</span>
                  <input
                    type="number"
                    step="any"
                    value={randomMax}
                    onChange={(e) => setRandomMax(e.target.value)}
                  />
                </label>
                <label className="fld">
                  <span>{t("Decimals")}</span>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    step={1}
                    value={randomDecimals}
                    onChange={(e) => setRandomDecimals(e.target.value)}
                  />
                </label>
              </div>
            )}

            <div className="sync-batch-options">
              <label className="sync-check-label">
                <input
                  type="checkbox"
                  checked={clearFirst}
                  onChange={(e) => setClearFirst(e.target.checked)}
                />
                <span>{t("Clear existing text first")}</span>
              </label>
              <label className="sync-check-label">
                <input
                  type="checkbox"
                  checked={pressEnter}
                  onChange={(e) => setPressEnter(e.target.checked)}
                />
                <span>{t("Press Enter after input")}</span>
              </label>
            </div>

            <div className="sync-batch-foot">
              <button
                type="button"
                className="btn primary"
                disabled={!canActOnSelected || busyAction !== null}
                onClick={handleSendBatchInput}
              >
                {busyAction === "batch-input" ? t("Sending…") : t("Send Batch Input")}
              </button>
            </div>
          </div>
        </div>

        {/* Sync Settings & Anti-Detect Delays Card */}
        <div className="sync-card">
          <header className="sync-card-head compact">
            <div>
              <h2>{t("Sync Settings & Anti-Detect Delays")}</h2>
              <p>{t("Changes save immediately and update active sync sessions in real time.")}</p>
            </div>
          </header>
          <div className="sync-card-body">
            <div className="sync-switches-grid">
              <label className="sync-check-label">
                <input
                  type="checkbox"
                  checked={cfg.syncKeyboard}
                  onChange={(e) => saveConfigPatch({ syncKeyboard: e.target.checked })}
                />
                <span>{t("Sync keyboard")}</span>
              </label>
              <label className="sync-check-label">
                <input
                  type="checkbox"
                  checked={cfg.syncMouseClick}
                  onChange={(e) => saveConfigPatch({ syncMouseClick: e.target.checked })}
                />
                <span>{t("Sync mouse clicks")}</span>
              </label>
              <label className="sync-check-label">
                <input
                  type="checkbox"
                  checked={cfg.syncMouseWheel}
                  onChange={(e) => saveConfigPatch({ syncMouseWheel: e.target.checked })}
                />
                <span>{t("Sync mouse wheel")}</span>
              </label>
              <label className="sync-check-label">
                <input
                  type="checkbox"
                  checked={cfg.syncMouseMove}
                  onChange={(e) => saveConfigPatch({ syncMouseMove: e.target.checked })}
                />
                <span>{t("Sync mouse move & hover")}</span>
              </label>
              <label className="sync-check-label">
                <input
                  type="checkbox"
                  checked={cfg.showFloatingBar}
                  onChange={(e) => saveConfigPatch({ showFloatingBar: e.target.checked })}
                />
                <span>{t("Show topmost floating bar")}</span>
              </label>
            </div>

            <div className="sync-select-row">
              <label className="fld">
                <span>{t("Auto-tile on start")}</span>
                <select
                  value={cfg.autoTileOnStart}
                  onChange={(e) =>
                    saveConfigPatch({ autoTileOnStart: e.target.value as SyncAutoTileMode })
                  }
                >
                  <option value="Uniform">{t("Uniform Grid")}</option>
                  <option value="MasterLeft">{t("Master Left")}</option>
                  <option value="Cascade">{t("Cascade")}</option>
                  <option value="None">{t("None")}</option>
                </select>
              </label>
              <label className="fld">
                <span>{t("Window sort order")}</span>
                <select
                  value={cfg.sortRule}
                  onChange={(e) =>
                    saveConfigPatch({ sortRule: e.target.value as SyncSortRule })
                  }
                >
                  <option value="SerialAsc">{t("Serial ascending (1 → 9)")}</option>
                  <option value="SerialDesc">{t("Serial descending (9 → 1)")}</option>
                </select>
              </label>
            </div>

            <div className="sync-delay-block">
              <div className="sync-delay-head">
                <label className="sync-check-label">
                  <input
                    type="checkbox"
                    checked={cfg.enableClickDelay}
                    onChange={(e) => saveConfigPatch({ enableClickDelay: e.target.checked })}
                  />
                  <strong>{t("Click delay")}</strong>
                </label>
                <div className="segmented sync-delay-rule" role="group" aria-label={t("Click delay order")}>
                  {(["Serial", "Random"] as SyncDelayRule[]).map((rule) => (
                    <button
                      key={rule}
                      type="button"
                      className={cfg.delayRule === rule ? "active" : ""}
                      onClick={() => saveConfigPatch({ delayRule: rule })}
                    >
                      {rule === "Serial" ? t("Serial") : t("Random")}
                    </button>
                  ))}
                </div>
              </div>
              <div className="sync-delay-range">
                <input
                  type="number"
                  className="input"
                  min={0}
                  max={30}
                  step={0.01}
                  aria-label={t("Click delay min (sec)")}
                  value={clickMinDraft}
                  onFocus={() => {
                    editingDelayFieldRef.current = "clickMin";
                  }}
                  onChange={(e) => setClickMinDraft(e.target.value)}
                  onBlur={() => commitDelayRange("click")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitDelayRange("click");
                  }}
                />
                <span className="muted">~</span>
                <input
                  type="number"
                  className="input"
                  min={0}
                  max={30}
                  step={0.01}
                  aria-label={t("Click delay max (sec)")}
                  value={clickMaxDraft}
                  onFocus={() => {
                    editingDelayFieldRef.current = "clickMax";
                  }}
                  onChange={(e) => setClickMaxDraft(e.target.value)}
                  onBlur={() => commitDelayRange("click")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitDelayRange("click");
                  }}
                />
                <span className="muted">{t("sec")}</span>
              </div>
            </div>

            <div className="sync-delay-block">
              <div className="sync-delay-head">
                <label className="sync-check-label">
                  <input
                    type="checkbox"
                    checked={cfg.enableTypeDelay}
                    onChange={(e) => saveConfigPatch({ enableTypeDelay: e.target.checked })}
                  />
                  <strong>{t("Typing delay")}</strong>
                </label>
              </div>
              <div className="sync-delay-range">
                <input
                  type="number"
                  className="input"
                  min={0}
                  max={10}
                  step={0.01}
                  aria-label={t("Typing delay min (sec)")}
                  value={typeMinDraft}
                  onFocus={() => {
                    editingDelayFieldRef.current = "typeMin";
                  }}
                  onChange={(e) => setTypeMinDraft(e.target.value)}
                  onBlur={() => commitDelayRange("type")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitDelayRange("type");
                  }}
                />
                <span className="muted">~</span>
                <input
                  type="number"
                  className="input"
                  min={0}
                  max={10}
                  step={0.01}
                  aria-label={t("Typing delay max (sec)")}
                  value={typeMaxDraft}
                  onFocus={() => {
                    editingDelayFieldRef.current = "typeMax";
                  }}
                  onChange={(e) => setTypeMaxDraft(e.target.value)}
                  onBlur={() => commitDelayRange("type")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitDelayRange("type");
                  }}
                />
                <span className="muted">{t("sec")}</span>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
