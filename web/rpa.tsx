import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useExitTransition } from "./use-exit-transition.ts";
import {
  clearRpaHistory,
  createRpaFromTemplate,
  createRpaWorkflow,
  deleteRpaWorkflow,
  duplicateRpaWorkflow,
  fetchRpaState,
  importRpaWorkflow,
  publishRpaWorkflow,
  rerunFailedRpaRun,
  rollbackRpaWorkflow,
  rpaArtifactUrl,
  RpaNoProxyConfirmError,
  startRpaRun,
  stopRpaRun,
  updateRpaWorkflow,
  type RpaBuiltinTemplate,
  type RpaConditionKind,
  type RpaFailurePolicy,
  type RpaLocator,
  type RpaLocatorStrategy,
  type RpaProfileRun,
  type RpaRun,
  type RpaStateSnapshot,
  type RpaStep,
  type RpaStepType,
  type RpaVariableDef,
  type RpaWorkflow,
  type UiProfile,
} from "./api.ts";
import { useTranslation } from "./i18n.tsx";

type RpaTab = "workflows" | "editor" | "templates" | "runs" | "api";

type InsertionTarget =
  | { kind: "root" }
  | { kind: "branch"; parentId: string; branch: "thenSteps" | "elseSteps" | "steps" };

interface ActionCatalogGroup {
  category: string;
  items: Array<{ type: RpaStepType; label: string }>;
}

const ACTION_CATALOG: ActionCatalogGroup[] = [
  {
    category: "导航与标签页",
    items: [
      { type: "navigate", label: "打开网页" },
      { type: "new_tab", label: "新建标签页" },
      { type: "switch_tab", label: "切换标签页" },
      { type: "close_tab", label: "关闭标签页" },
      { type: "reload", label: "刷新页面" },
      { type: "go_back", label: "后退一页" },
    ],
  },
  {
    category: "鼠标与键盘",
    items: [
      { type: "click", label: "点击元素" },
      { type: "hover", label: "鼠标悬停" },
      { type: "scroll", label: "页面滚动" },
      { type: "fill", label: "输入文本" },
      { type: "press", label: "按键盘键" },
      { type: "select_option", label: "下拉选择" },
    ],
  },
  {
    category: "等待与数据",
    items: [
      { type: "wait_time", label: "随机等待" },
      { type: "wait_element", label: "等待元素" },
      { type: "extract", label: "提取数据" },
      { type: "set_variable", label: "设置变量" },
      { type: "http_request", label: "HTTP 请求" },
      { type: "evaluate", label: "执行 JS" },
    ],
  },
  {
    category: "流程与辅助",
    items: [
      { type: "condition", label: "条件分支" },
      { type: "loop", label: "循环执行" },
      { type: "break_loop", label: "跳出循环" },
      { type: "accept_cookie", label: "点 Cookie 同意" },
      { type: "screenshot", label: "页面截图" },
    ],
  },
];

function createDefaultStep(type: RpaStepType): RpaStep {
  const id = `step-${Math.random().toString(36).slice(2, 8)}`;
  switch (type) {
    case "navigate": return { id, type, label: "打开网页", url: "https://example.com/", timeoutSec: 30 };
    case "new_tab": return { id, type, label: "新建标签页", url: "about:blank" };
    case "switch_tab": return { id, type, label: "切换标签页", index: 0 };
    case "close_tab": return { id, type, label: "关闭标签页" };
    case "reload": return { id, type, label: "刷新页面", timeoutSec: 30 };
    case "go_back": return { id, type, label: "后退一页", timeoutSec: 30 };
    case "click": return { id, type, label: "点击元素", locator: { strategy: "css", value: "button" }, clickType: "single", timeoutSec: 10 };
    case "hover": return { id, type, label: "鼠标悬停", locator: { strategy: "css", value: "a" }, timeoutSec: 10 };
    case "scroll": return { id, type, label: "向下滚动", deltaY: 500, times: 2, pauseMs: 800 };
    case "fill": return { id, type, label: "输入文本", locator: { strategy: "css", value: "input" }, value: "", clearFirst: true, humanType: true, minDelayMs: 40, maxDelayMs: 120, timeoutSec: 10 };
    case "press": return { id, type, label: "按下回车", key: "Enter" };
    case "select_option": return { id, type, label: "选择下拉项", locator: { strategy: "css", value: "select" }, value: "", timeoutSec: 10 };
    case "wait_time": return { id, type, label: "随机等待", minMs: 1500, maxMs: 3500 };
    case "wait_element": return { id, type, label: "等待元素出现", locator: { strategy: "css", value: "body" }, timeoutSec: 10 };
    case "extract": return { id, type, label: "提取数据", field: "title", locator: { strategy: "css", value: "h1" }, saveTo: "result", timeoutSec: 10 };
    case "set_variable": return { id, type, label: "设置变量", name: "flag", value: "1" };
    case "http_request": return { id, type, label: "HTTP 请求", method: "GET", url: "https://httpbin.org/get", saveTo: "respText", timeoutSec: 15 };
    case "evaluate": return { id, type, label: "执行 JS", script: "return document.title;", saveTo: "evalResult", timeoutSec: 5 };
    case "screenshot": return { id, type, label: "页面截图", name: "shot", fullPage: false };
    case "accept_cookie": return { id, type, label: "点 Cookie 同意弹窗", onFailure: "continue" };
    case "condition": return { id, type, label: "条件分支", check: "element_exists", locator: { strategy: "css", value: "button" }, expected: "", timeoutSec: 3, thenSteps: [], elseSteps: [] };
    case "loop": return { id, type, label: "循环执行", mode: "count", count: 3, itemVariable: "idx", maxIterations: 20, steps: [] };
    case "break_loop": return { id, type, label: "跳出循环" };
  }
}

function summarizeStep(step: RpaStep): string {
  switch (step.type) {
    case "navigate": return step.url;
    case "new_tab": return step.url || "about:blank";
    case "switch_tab": return `#${step.index}`;
    case "click":
    case "hover":
    case "wait_element": return `${step.locator.strategy}: ${step.locator.value || `(${step.locator.x ?? 0},${step.locator.y ?? 0})`}`;
    case "fill": return `${step.locator.value} <- "${step.value.slice(0, 24)}"`;
    case "press": return step.key;
    case "scroll": return `${step.times ?? 1}x ${step.deltaY}px`;
    case "wait_time": return `${step.minMs}–${step.maxMs ?? step.minMs}ms`;
    case "extract": return `${step.field} -> \${${step.saveTo}}`;
    case "set_variable": return `\${${step.name}} = ${step.value}`;
    case "http_request": return `${step.method} ${step.url}`;
    case "evaluate": return step.script.slice(0, 32);
    case "condition": return `${step.check} (${step.thenSteps.length}/${step.elseSteps.length})`;
    case "loop": return step.mode === "list" ? `list: \${${step.listVariable ?? ""}}` : `${step.count ?? 1} 次`;
    default: return step.label || step.type;
  }
}

function findStepById(steps: readonly RpaStep[], id: string): RpaStep | null {
  for (const s of steps) {
    if (s.id === id) return s;
    if (s.type === "condition") {
      const hit = findStepById(s.thenSteps, id) || findStepById(s.elseSteps, id);
      if (hit) return hit;
    } else if (s.type === "loop") {
      const hit = findStepById(s.steps, id);
      if (hit) return hit;
    }
  }
  return null;
}

function updateStepInTree(steps: readonly RpaStep[], id: string, updater: (s: RpaStep) => RpaStep): RpaStep[] {
  return steps.map((s) => {
    if (s.id === id) return updater(s);
    if (s.type === "condition") {
      return {
        ...s,
        thenSteps: updateStepInTree(s.thenSteps, id, updater),
        elseSteps: updateStepInTree(s.elseSteps, id, updater),
      };
    }
    if (s.type === "loop") {
      return { ...s, steps: updateStepInTree(s.steps, id, updater) };
    }
    return s;
  });
}

function deleteStepInTree(steps: readonly RpaStep[], id: string): RpaStep[] {
  return steps
    .filter((s) => s.id !== id)
    .map((s) => {
      if (s.type === "condition") {
        return {
          ...s,
          thenSteps: deleteStepInTree(s.thenSteps, id),
          elseSteps: deleteStepInTree(s.elseSteps, id),
        };
      }
      if (s.type === "loop") {
        return { ...s, steps: deleteStepInTree(s.steps, id) };
      }
      return s;
    });
}

function cloneSubtreeWithFreshIds(step: RpaStep): RpaStep {
  const nextId = `step-${Math.random().toString(36).slice(2, 8)}`;
  if (step.type === "condition") {
    return {
      ...structuredClone(step),
      id: nextId,
      thenSteps: step.thenSteps.map(cloneSubtreeWithFreshIds),
      elseSteps: step.elseSteps.map(cloneSubtreeWithFreshIds),
    };
  }
  if (step.type === "loop") {
    return {
      ...structuredClone(step),
      id: nextId,
      steps: step.steps.map(cloneSubtreeWithFreshIds),
    };
  }
  return { ...structuredClone(step), id: nextId };
}

function duplicateStepInTree(steps: readonly RpaStep[], id: string): RpaStep[] {
  const out: RpaStep[] = [];
  for (const s of steps) {
    if (s.id === id) {
      out.push(s, cloneSubtreeWithFreshIds(s));
    } else if (s.type === "condition") {
      out.push({
        ...s,
        thenSteps: duplicateStepInTree(s.thenSteps, id),
        elseSteps: duplicateStepInTree(s.elseSteps, id),
      });
    } else if (s.type === "loop") {
      out.push({ ...s, steps: duplicateStepInTree(s.steps, id) });
    } else {
      out.push(s);
    }
  }
  return out;
}

function moveStepInTree(steps: readonly RpaStep[], id: string, dir: -1 | 1): RpaStep[] {
  const idx = steps.findIndex((s) => s.id === id);
  if (idx >= 0) {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= steps.length) return [...steps];
    const copy = [...steps];
    const tmp = copy[idx]!;
    copy[idx] = copy[nextIdx]!;
    copy[nextIdx] = tmp;
    return copy;
  }
  return steps.map((s) => {
    if (s.type === "condition") {
      return {
        ...s,
        thenSteps: moveStepInTree(s.thenSteps, id, dir),
        elseSteps: moveStepInTree(s.elseSteps, id, dir),
      };
    }
    if (s.type === "loop") {
      return { ...s, steps: moveStepInTree(s.steps, id, dir) };
    }
    return s;
  });
}

function appendStepToTarget(steps: readonly RpaStep[], target: InsertionTarget, step: RpaStep): RpaStep[] {
  if (target.kind === "root") return [...steps, step];
  return updateStepInTree(steps, target.parentId, (parent) => {
    if (parent.type === "condition" && (target.branch === "thenSteps" || target.branch === "elseSteps")) {
      return { ...parent, [target.branch]: [...parent[target.branch], step] };
    }
    if (parent.type === "loop" && target.branch === "steps") {
      return { ...parent, steps: [...parent.steps, step] };
    }
    return parent;
  });
}

function rpaStatusLabel(status: string, t: (k: string) => string): string {
  switch (status) {
    case "draft": return t("Draft");
    case "published": return t("Published");
    case "running": return t("Running");
    case "stopping": return t("Stopping…");
    case "queued": return t("Queued");
    case "completed":
    case "succeeded":
    case "ok": return t("Completed");
    case "partial": return t("Partial");
    case "skipped": return t("Skipped");
    case "blocked": return t("Blocked");
    case "cancelled": return t("Cancelled");
    case "failed": return t("Failed");
    default: return status;
  }
}

export function RpaPage({
  profiles,
  onProfilesChanged,
}: {
  profiles: UiProfile[];
  onProfilesChanged?: () => void;
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<RpaTab>("workflows");
  const [snapshot, setSnapshot] = useState<RpaStateSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Editor draft state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftDesc, setDraftDesc] = useState("");
  const [draftSteps, setDraftSteps] = useState<RpaStep[]>([]);
  const [draftVars, setDraftVars] = useState<RpaVariableDef[]>([]);
  const [draftAllowedDomainsText, setDraftAllowedDomainsText] = useState("");
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [insertTarget, setInsertTarget] = useState<InsertionTarget>({ kind: "root" });
  const [rightSubTab, setRightSubTab] = useState<"step" | "vars">("step");
  const [dirty, setDirty] = useState(false);

  // Run modal state
  const [runModalOpen, setRunModalOpen] = useState(false);
  const [runWorkflowId, setRunWorkflowId] = useState<string>("");
  const [runStartStepId, setRunStartStepId] = useState<string | undefined>(undefined);
  const [selectedProfileIds, setSelectedProfileIds] = useState<string[]>([]);
  const [threadCount, setThreadCount] = useState(5);
  const [headless, setHeadless] = useState(false);
  const [autoClose, setAutoClose] = useState(false);
  const [blockImages, setBlockImages] = useState(false);
  const [blockVideo, setBlockVideo] = useState(false);
  const [shuffleProfiles, setShuffleProfiles] = useState(true);
  const [noProxyConfirm, setNoProxyConfirm] = useState<Array<{ id: string; name: string }> | null>(null);

  // Run viewer / screenshot preview
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [expandedProfiles, setExpandedProfiles] = useState<Record<string, boolean>>({});
  const [previewArtifact, setPreviewArtifact] = useState<string | null>(null);
  const runModalExit = useExitTransition(runModalOpen ? true : null);
  const previewExit = useExitTransition(previewArtifact);

  // Import JSON input ref
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const loadState = useCallback(async () => {
    try {
      const snap = await fetchRpaState();
      setSnapshot(snap);
      return snap;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, []);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const activeRun = snapshot?.activeRun ?? null;
  const isRunActive = Boolean(activeRun && (activeRun.status === "running" || activeRun.status === "stopping"));

  useEffect(() => {
    if (!isRunActive) return;
    const timer = window.setInterval(() => {
      void loadState();
    }, 900);
    return () => window.clearInterval(timer);
  }, [isRunActive, loadState]);

  const workflows = snapshot?.workflows ?? [];
  const templates = snapshot?.templates ?? [];
  const history = snapshot?.history ?? [];

  const editingWorkflow = useMemo(
    () => workflows.find((w) => w.id === editingId) ?? null,
    [workflows, editingId],
  );

  const loadIntoEditor = (wf: RpaWorkflow) => {
    setEditingId(wf.id);
    setDraftName(wf.name);
    setDraftDesc(wf.description);
    setDraftSteps(structuredClone(wf.steps));
    setDraftVars(structuredClone(wf.variables));
    setDraftAllowedDomainsText(wf.allowedDomains.join("\n"));
    setSelectedStepId(wf.steps[0]?.id ?? null);
    setInsertTarget({ kind: "root" });
    setDirty(false);
    setError(null);
    setNotice(null);
    setTab("editor");
  };

  const handleCreateBlank = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await createRpaWorkflow({
        name: `新流程 ${workflows.length + 1}`,
        description: "",
        steps: [createDefaultStep("navigate")],
        variables: [],
        allowedDomains: [],
      });
      setSnapshot(res.state);
      loadIntoEditor(res.workflow);
      setNotice(t("Workflow created"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUseTemplate = async (tpl: RpaBuiltinTemplate) => {
    setBusy(true);
    setError(null);
    try {
      const res = await createRpaFromTemplate(tpl.id);
      setSnapshot(res.state);
      loadIntoEditor(res.workflow);
      setNotice(t("Created workflow from template"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const saveDraft = async (): Promise<RpaWorkflow | null> => {
    if (!editingId) return null;
    const allowedDomains = draftAllowedDomainsText
      .split(/[\r\n,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await updateRpaWorkflow({
      id: editingId,
      name: draftName.trim() || "未命名流程",
      description: draftDesc.trim(),
      steps: draftSteps,
      variables: draftVars,
      allowedDomains,
    });
    setSnapshot(res.state);
    setDirty(false);
    return res.workflow;
  };

  const handleSaveDraftClick = async () => {
    setBusy(true);
    setError(null);
    try {
      await saveDraft();
      setNotice(t("Workflow draft saved"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePublishClick = async () => {
    if (!editingId) return;
    setBusy(true);
    setError(null);
    try {
      await saveDraft();
      const res = await publishRpaWorkflow(editingId);
      setSnapshot(res.state);
      setNotice(t("Published version v{ver}", { ver: res.workflow.version }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRollback = async (ver: number) => {
    if (!editingId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await rollbackRpaWorkflow(editingId, ver);
      setSnapshot(res.state);
      loadIntoEditor(res.workflow);
      setNotice(t("Rolled back to v{ver}", { ver: ver }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleExportJson = (wf: RpaWorkflow) => {
    const blob = new Blob(
      [JSON.stringify({ name: wf.name, description: wf.description, steps: wf.steps, variables: wf.variables, allowedDomains: wf.allowedDomains }, null, 2)],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${wf.name.replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]/g, "_")}.rpa.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await importRpaWorkflow(parsed);
      setSnapshot(res.state);
      loadIntoEditor(res.workflow);
      setNotice(t("Workflow imported"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const openRunModal = async (wfId: string, startStepId?: string) => {
    if (wfId === editingId && dirty) {
      try {
        await saveDraft();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    setRunWorkflowId(wfId);
    setRunStartStepId(startStepId);
    if (selectedProfileIds.length === 0) {
      const eligible = profiles.filter((p) => p.engine !== "firefox" && !p.running);
      if (startStepId) {
        setSelectedProfileIds(eligible[0] ? [eligible[0].id] : []);
      } else {
        setSelectedProfileIds(eligible.slice(0, 3).map((p) => p.id));
      }
    } else if (startStepId && selectedProfileIds.length > 1) {
      setSelectedProfileIds([selectedProfileIds[0]!]);
    }
    setNoProxyConfirm(null);
    setError(null);
    setRunModalOpen(true);
  };

  const triggerRun = async (allowNoProxy: boolean) => {
    if (!runWorkflowId || selectedProfileIds.length === 0) {
      setError(t("Please select at least one profile."));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await startRpaRun({
        workflowId: runWorkflowId,
        profileIds: selectedProfileIds,
        threadCount,
        headless,
        autoClose: headless ? true : autoClose,
        blockImages,
        blockVideo,
        shuffleProfiles,
        ...(runStartStepId ? { startFromStepId: runStartStepId } : {}),
        allowNoProxy,
      });
      setSnapshot(res.state);
      setSelectedRunId(res.run.id);
      setNoProxyConfirm(null);
      setRunModalOpen(false);
      setTab("runs");
      onProfilesChanged?.();
    } catch (err) {
      if (err instanceof RpaNoProxyConfirmError) {
        setNoProxyConfirm(err.noProxyProfiles);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const selectedStep = useMemo(
    () => (selectedStepId ? findStepById(draftSteps, selectedStepId) : null),
    [draftSteps, selectedStepId],
  );

  const liveActiveStepId = useMemo(() => {
    if (!activeRun || activeRun.workflowId !== editingId) return null;
    const runningProf = activeRun.profiles.find((p) => p.status === "running" && p.currentStepId);
    return runningProf?.currentStepId ?? null;
  }, [activeRun, editingId]);

  const displayedRun: RpaRun | null = useMemo(() => {
    if (activeRun && (!selectedRunId || selectedRunId === activeRun.id)) return activeRun;
    if (selectedRunId) {
      const hit = history.find((item) => item.id === selectedRunId);
      if (hit) return hit;
    }
    return activeRun ?? history[0] ?? null;
  }, [activeRun, history, selectedRunId]);

  const renderStepList = (steps: RpaStep[], depth = 0, parentInfo?: { parentId: string; branch: "thenSteps" | "elseSteps" | "steps"; label: string }) => (
    <div className="rpa-step-list">
      {steps.map((step, index) => {
        const isSelected = selectedStepId === step.id;
        const isLive = liveActiveStepId === step.id;
        return (
          <div
            key={step.id}
            className={`rpa-step-card${isSelected ? " selected" : ""}${isLive ? " is-live" : ""}${step.disabled ? " disabled" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              setSelectedStepId(step.id);
              setRightSubTab("step");
            }}
          >
            <div className="rpa-step-row">
              <div className="rpa-step-main">
                <span className="rpa-step-idx">{depth === 0 ? `${index + 1}.` : "·"}</span>
                <span className="rpa-step-type">{step.type}</span>
                <strong className="rpa-step-summary">{step.label || step.type}</strong>
                <span className="muted rpa-step-summary">{summarizeStep(step)}</span>
              </div>
              <div className="rpa-step-tools" onClick={(e) => e.stopPropagation()}>
                {depth === 0 && (
                  <button
                    type="button"
                    className="btn xs"
                    title={t("Debug from this step")}
                    onClick={() => editingId && void openRunModal(editingId, step.id)}
                  >
                    ▶
                  </button>
                )}
                <button
                  type="button"
                  className="btn xs"
                  title={t("Move up")}
                  onClick={() => { setDraftSteps((prev) => moveStepInTree(prev, step.id, -1)); setDirty(true); }}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="btn xs"
                  title={t("Move down")}
                  onClick={() => { setDraftSteps((prev) => moveStepInTree(prev, step.id, 1)); setDirty(true); }}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="btn xs"
                  title={t("Duplicate")}
                  onClick={() => { setDraftSteps((prev) => duplicateStepInTree(prev, step.id)); setDirty(true); }}
                >
                  +
                </button>
                <button
                  type="button"
                  className="btn xs"
                  title={step.disabled ? t("Enable") : t("Disable")}
                  onClick={() => {
                    setDraftSteps((prev) => updateStepInTree(prev, step.id, (cur) => ({ ...cur, disabled: !cur.disabled })));
                    setDirty(true);
                  }}
                >
                  {step.disabled ? "○" : "●"}
                </button>
                <button
                  type="button"
                  className="btn xs danger-text"
                  title={t("Delete")}
                  onClick={() => {
                    setDraftSteps((prev) => deleteStepInTree(prev, step.id));
                    if (selectedStepId === step.id) setSelectedStepId(null);
                    setDirty(true);
                  }}
                >
                  ×
                </button>
              </div>
            </div>

            {step.type === "condition" && (
              <>
                <div className="rpa-nested-box">
                  <div className="rpa-nested-head">
                    <span>{t("If matched (THEN)")} ({step.thenSteps.length})</span>
                    <button
                      type="button"
                      className="btn ghost xs"
                      onClick={(e) => {
                        e.stopPropagation();
                        setInsertTarget({ kind: "branch", parentId: step.id, branch: "thenSteps" });
                      }}
                    >
                      {insertTarget.kind === "branch" && insertTarget.parentId === step.id && insertTarget.branch === "thenSteps"
                        ? t("● Adding here")
                        : t("+ Add into THEN")}
                    </button>
                  </div>
                  {renderStepList(step.thenSteps, depth + 1, { parentId: step.id, branch: "thenSteps", label: "THEN" })}
                </div>
                <div className="rpa-nested-box">
                  <div className="rpa-nested-head">
                    <span>{t("Otherwise (ELSE)")} ({step.elseSteps.length})</span>
                    <button
                      type="button"
                      className="btn ghost xs"
                      onClick={(e) => {
                        e.stopPropagation();
                        setInsertTarget({ kind: "branch", parentId: step.id, branch: "elseSteps" });
                      }}
                    >
                      {insertTarget.kind === "branch" && insertTarget.parentId === step.id && insertTarget.branch === "elseSteps"
                        ? t("● Adding here")
                        : t("+ Add into ELSE")}
                    </button>
                  </div>
                  {renderStepList(step.elseSteps, depth + 1, { parentId: step.id, branch: "elseSteps", label: "ELSE" })}
                </div>
              </>
            )}

            {step.type === "loop" && (
              <div className="rpa-nested-box">
                <div className="rpa-nested-head">
                  <span>{t("Loop body")} ({step.steps.length})</span>
                  <button
                    type="button"
                    className="btn ghost xs"
                    onClick={(e) => {
                      e.stopPropagation();
                      setInsertTarget({ kind: "branch", parentId: step.id, branch: "steps" });
                    }}
                  >
                    {insertTarget.kind === "branch" && insertTarget.parentId === step.id && insertTarget.branch === "steps"
                      ? t("● Adding here")
                      : t("+ Add into loop")}
                  </button>
                </div>
                {renderStepList(step.steps, depth + 1, { parentId: step.id, branch: "steps", label: "LOOP" })}
              </div>
            )}
          </div>
        );
      })}
      {steps.length === 0 && (
        <div className="muted" style={{ fontSize: "12px", padding: "8px 4px" }}>
          {parentInfo ? t("Empty branch — click actions on the left to add steps") : t("No steps yet — click an action on the left to start")}
        </div>
      )}
    </div>
  );

  const patchSelectedStep = (patch: Partial<RpaStep>) => {
    if (!selectedStep) return;
    setDraftSteps((prev) => updateStepInTree(prev, selectedStep.id, (cur) => ({ ...cur, ...patch } as RpaStep)));
    setDirty(true);
  };

  const renderLocatorEditor = (locator: RpaLocator, onChange: (next: RpaLocator) => void) => (
    <div className="rpa-card" style={{ padding: "8px 10px", display: "flex", flexDirection: "column", gap: "6px" }}>
      <div className="rpa-field">
        <label>{t("Locator strategy")}</label>
        <select
          className="select"
          value={locator.strategy}
          onChange={(e) => onChange({ ...locator, strategy: e.target.value as RpaLocatorStrategy })}
        >
          <option value="testid">data-testid</option>
          <option value="role">ARIA Role</option>
          <option value="label">Label / Placeholder</option>
          <option value="text">{t("Visible text")}</option>
          <option value="css">CSS Selector</option>
          <option value="xpath">XPath</option>
          <option value="coordinate">{t("Coordinates (X, Y)")}</option>
        </select>
      </div>
      {locator.strategy === "role" && (
        <div className="rpa-field">
          <label>{t("Role name")}</label>
          <input
            className="input"
            placeholder="button / link / textbox"
            value={locator.role ?? ""}
            onChange={(e) => onChange({ ...locator, role: e.target.value })}
          />
        </div>
      )}
      {locator.strategy === "coordinate" ? (
        <div className="rpa-field-row">
          <div className="rpa-field">
            <label>X</label>
            <input type="number" className="input" value={locator.x ?? 0} onChange={(e) => onChange({ ...locator, x: Number(e.target.value) })} />
          </div>
          <div className="rpa-field">
            <label>Y</label>
            <input type="number" className="input" value={locator.y ?? 0} onChange={(e) => onChange({ ...locator, y: Number(e.target.value) })} />
          </div>
        </div>
      ) : (
        <div className="rpa-field">
          <label>{t("Selector / match value")}</label>
          <input
            className="input"
            value={locator.value}
            onChange={(e) => onChange({ ...locator, value: e.target.value })}
          />
        </div>
      )}
      <div className="rpa-field">
        <label>{t("Iframe selector (optional)")}</label>
        <input
          className="input"
          placeholder="iframe#login-frame"
          value={locator.frameSelector ?? ""}
          onChange={(e) => onChange({ ...locator, frameSelector: e.target.value })}
        />
      </div>
    </div>
  );

  const apiOrigin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:4555";

  return (
    <div className="workspace rpa-page view-in">
      <div className="rpa-header">
        <div>
          <h2>{t("RPA Automation")}</h2>
          <p>{t("Visual step-card workflows, Local API / CDP automation, batch thread execution, and step-level logs.")}</p>
        </div>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <input
            ref={importInputRef}
            type="file"
            accept=".json,.rpa.json"
            style={{ display: "none" }}
            onChange={(e) => {
              void handleImportJson(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <button type="button" className="btn" disabled={busy} onClick={() => importInputRef.current?.click()}>
            {t("Import JSON")}
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void handleCreateBlank()}>
            + {t("New Workflow")}
          </button>
        </div>
      </div>

      <div className="rpa-tabbar" role="tablist">
        <button type="button" className={`rpa-tab-btn${tab === "workflows" ? " active" : ""}`} onClick={() => setTab("workflows")}>
          {t("My Workflows")} ({workflows.length})
        </button>
        <button
          type="button"
          className={`rpa-tab-btn${tab === "editor" ? " active" : ""}`}
          disabled={!editingId}
          onClick={() => setTab("editor")}
        >
          {t("Flow Editor")} {dirty ? "*" : ""}
        </button>
        <button type="button" className={`rpa-tab-btn${tab === "templates" ? " active" : ""}`} onClick={() => setTab("templates")}>
          {t("Templates")} ({templates.length})
        </button>
        <button type="button" className={`rpa-tab-btn${tab === "runs" ? " active" : ""}`} onClick={() => setTab("runs")}>
          {t("Run Logs")}
          {isRunActive && <span className="cb-live-dot" />}
        </button>
        <button type="button" className={`rpa-tab-btn${tab === "api" ? " active" : ""}`} onClick={() => setTab("api")}>
          {t("Local API")}
        </button>
      </div>

      {notice && <div className="cb-inline-ok">{notice}</div>}
      {error && <div className="modal-err" role="alert">{error}</div>}

      {tab === "workflows" && (
        <div className="tab-in" style={{ overflow: "auto", flex: 1 }}>
          {workflows.length === 0 ? (
            <div className="rpa-card" style={{ textAlign: "center", padding: "36px 20px" }}>
              <p style={{ marginBottom: "12px" }}>{t("No RPA workflows yet. Create a blank flow or copy a starter template.")}</p>
              <div style={{ display: "inline-flex", gap: "8px" }}>
                <button type="button" className="btn primary" onClick={() => void handleCreateBlank()}>{t("New Workflow")}</button>
                <button type="button" className="btn" onClick={() => setTab("templates")}>{t("Browse Templates")}</button>
              </div>
            </div>
          ) : (
            <div className="rpa-grid">
              {workflows.map((wf) => (
                <div key={wf.id} className="rpa-wf-card">
                  <div className="rpa-wf-head">
                    <div className="rpa-wf-title">{wf.name}</div>
                    <span className={`rpa-pill is-${wf.status}`}>
                      {rpaStatusLabel(wf.status, t)} v{wf.version}
                    </span>
                  </div>
                  <div className="rpa-wf-desc">{wf.description || t("No description")}</div>
                  <div className="rpa-wf-meta">
                    <span>{t("{count} steps", { count: wf.steps.length })}</span>
                    <span>· {t("Runs: {count}", { count: wf.runCount })}</span>
                    {wf.lastRunStatus && (
                      <span className={`rpa-pill is-${wf.lastRunStatus}`}>{rpaStatusLabel(wf.lastRunStatus, t)}</span>
                    )}
                  </div>
                  <div className="rpa-wf-actions">
                    <button type="button" className="btn sm primary" onClick={() => void openRunModal(wf.id)}>{t("Run")}</button>
                    <button type="button" className="btn sm" onClick={() => loadIntoEditor(wf)}>{t("Edit")}</button>
                    <button type="button" className="btn sm" onClick={() => void duplicateRpaWorkflow(wf.id).then((r) => setSnapshot(r.state))}>{t("Duplicate")}</button>
                    <button type="button" className="btn sm" onClick={() => handleExportJson(wf)}>{t("Export JSON")}</button>
                    <button
                      type="button"
                      className="btn sm danger-text"
                      onClick={() => void deleteRpaWorkflow(wf.id).then((s) => {
                        setSnapshot(s);
                        if (editingId === wf.id) setEditingId(null);
                      })}
                    >
                      {t("Delete")}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "editor" && editingWorkflow && (
        <div className="rpa-editor-shell tab-in">
          <div className="rpa-editor-topbar">
            <input
              className="input rpa-name-input"
              placeholder={t("Workflow name")}
              value={draftName}
              onChange={(e) => { setDraftName(e.target.value); setDirty(true); }}
            />
            <input
              className="input rpa-desc-input"
              placeholder={t("Description")}
              value={draftDesc}
              onChange={(e) => { setDraftDesc(e.target.value); setDirty(true); }}
            />
            <span className={`rpa-pill is-${editingWorkflow.status}`}>
              {rpaStatusLabel(editingWorkflow.status, t)} v{editingWorkflow.version}
            </span>
            {editingWorkflow.versions.length > 0 && (
              <select
                className="select"
                value=""
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (v > 0) void handleRollback(v);
                }}
              >
                <option value="">{t("Rollback version…")}</option>
                {editingWorkflow.versions.map((ver) => (
                  <option key={ver.version} value={ver.version}>
                    v{ver.version} · {new Date(ver.publishedAt).toLocaleString()}
                  </option>
                ))}
              </select>
            )}
            <button type="button" className="btn sm" disabled={busy} onClick={() => void handleSaveDraftClick()}>
              {t("Save draft")}
            </button>
            <button type="button" className="btn sm" disabled={busy} onClick={() => void handlePublishClick()}>
              {t("Publish version")}
            </button>
            <button type="button" className="btn sm primary" disabled={busy || isRunActive} onClick={() => void openRunModal(editingWorkflow.id)}>
              {t("Batch Run")}
            </button>
          </div>

          <div className="rpa-editor-panes">
            {/* Left Pane: Action Catalog */}
            <div className="rpa-pane">
              <div className="rpa-pane-head">
                <span>{t("Action Library")}</span>
                {insertTarget.kind === "branch" && (
                  <button type="button" className="btn ghost xs" onClick={() => setInsertTarget({ kind: "root" })}>
                    {t("Back to root")}
                  </button>
                )}
              </div>
              <div className="rpa-pane-body">
                {ACTION_CATALOG.map((group) => (
                  <div key={group.category}>
                    <div className="rpa-cat-title">{t(group.category)}</div>
                    <div className="rpa-action-list">
                      {group.items.map((item) => (
                        <button
                          key={item.type}
                          type="button"
                          className="rpa-action-chip"
                          onClick={() => {
                            const created = createDefaultStep(item.type);
                            setDraftSteps((prev) => appendStepToTarget(prev, insertTarget, created));
                            setSelectedStepId(created.id);
                            setRightSubTab("step");
                            setDirty(true);
                          }}
                        >
                          + {t(item.label)}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Center Pane: Step-Card Flow */}
            <div className="rpa-pane">
              <div className="rpa-pane-head">
                <span>{t("Workflow Steps")} ({draftSteps.length})</span>
                <span className="muted" style={{ fontWeight: 400, fontSize: "11.5px" }}>
                  {insertTarget.kind === "root" ? t("Adding to root sequence") : t("Adding into selected branch/loop")}
                </span>
              </div>
              <div className="rpa-pane-body" onClick={() => setInsertTarget({ kind: "root" })}>
                {renderStepList(draftSteps)}
              </div>
            </div>

            {/* Right Pane: Step Inspector & Variables/Allowlist */}
            <div className="rpa-pane">
              <div className="rpa-pane-head">
                <div style={{ display: "flex", gap: "6px" }}>
                  <button
                    type="button"
                    className={`btn xs${rightSubTab === "step" ? " primary" : " ghost"}`}
                    onClick={() => setRightSubTab("step")}
                  >
                    {t("Step Properties")}
                  </button>
                  <button
                    type="button"
                    className={`btn xs${rightSubTab === "vars" ? " primary" : " ghost"}`}
                    onClick={() => setRightSubTab("vars")}
                  >
                    {t("Variables & Scope")} ({draftVars.length})
                  </button>
                </div>
              </div>

              <div className="rpa-pane-body">
                {rightSubTab === "step" ? (
                  selectedStep ? (
                    <>
                      <div className="rpa-field">
                        <label>{t("Step label")}</label>
                        <input
                          className="input"
                          value={selectedStep.label ?? ""}
                          onChange={(e) => patchSelectedStep({ label: e.target.value })}
                        />
                      </div>

                      <div className="rpa-field">
                        <label>{t("On failure")}</label>
                        <select
                          className="select"
                          value={selectedStep.onFailure ?? "stop"}
                          onChange={(e) => patchSelectedStep({ onFailure: e.target.value as RpaFailurePolicy })}
                        >
                          <option value="stop">{t("Fail profile & save screenshot")}</option>
                          <option value="continue">{t("Log warning & continue next step")}</option>
                          <option value="skip_rest">{t("Stop remaining steps cleanly")}</option>
                        </select>
                      </div>

                      {selectedStep.type === "navigate" && (
                        <>
                          <div className="rpa-field">
                            <label>URL</label>
                            <input className="input" value={selectedStep.url} onChange={(e) => patchSelectedStep({ url: e.target.value })} />
                          </div>
                          <div className="rpa-field">
                            <label>{t("Timeout (sec)")}</label>
                            <input type="number" className="input" min={3} max={120} value={selectedStep.timeoutSec ?? 30} onChange={(e) => patchSelectedStep({ timeoutSec: Number(e.target.value) })} />
                          </div>
                        </>
                      )}

                      {selectedStep.type === "new_tab" && (
                        <div className="rpa-field">
                          <label>{t("Initial URL (optional)")}</label>
                          <input className="input" value={selectedStep.url ?? ""} onChange={(e) => patchSelectedStep({ url: e.target.value })} />
                        </div>
                      )}

                      {selectedStep.type === "switch_tab" && (
                        <div className="rpa-field">
                          <label>{t("Tab index (0-based)")}</label>
                          <input type="number" className="input" min={0} value={selectedStep.index} onChange={(e) => patchSelectedStep({ index: Number(e.target.value) })} />
                        </div>
                      )}

                      {(selectedStep.type === "click" || selectedStep.type === "hover" || selectedStep.type === "wait_element") && (
                        <>
                          {renderLocatorEditor(selectedStep.locator, (locator) => patchSelectedStep({ locator }))}
                          {selectedStep.type === "click" && (
                            <div className="rpa-field">
                              <label>{t("Click type")}</label>
                              <select className="select" value={selectedStep.clickType ?? "single"} onChange={(e) => patchSelectedStep({ clickType: e.target.value as any })}>
                                <option value="single">{t("Left click")}</option>
                                <option value="double">{t("Double click")}</option>
                                <option value="right">{t("Right click")}</option>
                              </select>
                            </div>
                          )}
                          <div className="rpa-field">
                            <label>{t("Timeout (sec)")}</label>
                            <input type="number" className="input" min={1} max={120} value={selectedStep.timeoutSec ?? 10} onChange={(e) => patchSelectedStep({ timeoutSec: Number(e.target.value) })} />
                          </div>
                        </>
                      )}

                      {selectedStep.type === "scroll" && (
                        <>
                          <div className="rpa-field-row">
                            <div className="rpa-field">
                              <label>{t("Scroll Y (px)")}</label>
                              <input type="number" className="input" value={selectedStep.deltaY} onChange={(e) => patchSelectedStep({ deltaY: Number(e.target.value) })} />
                            </div>
                            <div className="rpa-field">
                              <label>{t("Times")}</label>
                              <input type="number" className="input" min={1} max={20} value={selectedStep.times ?? 1} onChange={(e) => patchSelectedStep({ times: Number(e.target.value) })} />
                            </div>
                          </div>
                          <div className="rpa-field">
                            <label>{t("Pause between scrolls (ms)")}</label>
                            <input type="number" className="input" min={50} max={10000} value={selectedStep.pauseMs ?? 500} onChange={(e) => patchSelectedStep({ pauseMs: Number(e.target.value) })} />
                          </div>
                        </>
                      )}

                      {selectedStep.type === "fill" && (
                        <>
                          {renderLocatorEditor(selectedStep.locator, (locator) => patchSelectedStep({ locator }))}
                          <div className="rpa-field">
                            <label>{t("Text to type (supports ${var})")}</label>
                            <input className="input" value={selectedStep.value} onChange={(e) => patchSelectedStep({ value: e.target.value })} />
                          </div>
                          <label className="extchk">
                            <input type="checkbox" checked={selectedStep.clearFirst ?? true} onChange={(e) => patchSelectedStep({ clearFirst: e.target.checked })} />
                            <span>{t("Clear field before typing")}</span>
                          </label>
                          <label className="extchk">
                            <input type="checkbox" checked={Boolean(selectedStep.humanType)} onChange={(e) => patchSelectedStep({ humanType: e.target.checked })} />
                            <span>{t("Humanized typing delay")}</span>
                          </label>
                        </>
                      )}

                      {selectedStep.type === "press" && (
                        <div className="rpa-field">
                          <label>{t("Key name (Enter, Tab, Escape…)")}</label>
                          <input className="input" value={selectedStep.key} onChange={(e) => patchSelectedStep({ key: e.target.value })} />
                        </div>
                      )}

                      {selectedStep.type === "select_option" && (
                        <>
                          {renderLocatorEditor(selectedStep.locator, (locator) => patchSelectedStep({ locator }))}
                          <div className="rpa-field">
                            <label>{t("Option value")}</label>
                            <input className="input" value={selectedStep.value} onChange={(e) => patchSelectedStep({ value: e.target.value })} />
                          </div>
                        </>
                      )}

                      {selectedStep.type === "wait_time" && (
                        <div className="rpa-field-row">
                          <div className="rpa-field">
                            <label>{t("Min wait (ms)")}</label>
                            <input type="number" className="input" min={50} value={selectedStep.minMs} onChange={(e) => patchSelectedStep({ minMs: Number(e.target.value) })} />
                          </div>
                          <div className="rpa-field">
                            <label>{t("Max wait (ms)")}</label>
                            <input type="number" className="input" min={50} value={selectedStep.maxMs ?? selectedStep.minMs} onChange={(e) => patchSelectedStep({ maxMs: Number(e.target.value) })} />
                          </div>
                        </div>
                      )}

                      {selectedStep.type === "extract" && (
                        <>
                          <div className="rpa-field">
                            <label>{t("Field to extract")}</label>
                            <select className="select" value={selectedStep.field} onChange={(e) => patchSelectedStep({ field: e.target.value as any })}>
                              <option value="text">{t("Element text")}</option>
                              <option value="value">{t("Input value")}</option>
                              <option value="attribute">{t("Attribute")}</option>
                              <option value="title">{t("Page title")}</option>
                              <option value="url">{t("Page URL")}</option>
                            </select>
                          </div>
                          {selectedStep.field !== "url" && selectedStep.field !== "title" &&
                            renderLocatorEditor(selectedStep.locator ?? { strategy: "css", value: "h1" }, (locator) => patchSelectedStep({ locator }))}
                          {selectedStep.field === "attribute" && (
                            <div className="rpa-field">
                              <label>{t("Attribute name")}</label>
                              <input className="input" value={selectedStep.attributeName ?? ""} onChange={(e) => patchSelectedStep({ attributeName: e.target.value })} />
                            </div>
                          )}
                          <div className="rpa-field">
                            <label>{t("Save to variable")}</label>
                            <input className="input" value={selectedStep.saveTo} onChange={(e) => patchSelectedStep({ saveTo: e.target.value })} />
                          </div>
                        </>
                      )}

                      {selectedStep.type === "set_variable" && (
                        <>
                          <div className="rpa-field">
                            <label>{t("Variable name")}</label>
                            <input className="input" value={selectedStep.name} onChange={(e) => patchSelectedStep({ name: e.target.value })} />
                          </div>
                          <div className="rpa-field">
                            <label>{t("Value (supports ${var})")}</label>
                            <input className="input" value={selectedStep.value} onChange={(e) => patchSelectedStep({ value: e.target.value })} />
                          </div>
                        </>
                      )}

                      {selectedStep.type === "http_request" && (
                        <>
                          <div className="rpa-field-row">
                            <div className="rpa-field">
                              <label>{t("Method")}</label>
                              <select className="select" value={selectedStep.method} onChange={(e) => patchSelectedStep({ method: e.target.value as any })}>
                                <option value="GET">GET</option>
                                <option value="POST">POST</option>
                                <option value="PUT">PUT</option>
                                <option value="DELETE">DELETE</option>
                              </select>
                            </div>
                            <div className="rpa-field">
                              <label>{t("Save body to var")}</label>
                              <input className="input" value={selectedStep.saveTo ?? ""} onChange={(e) => patchSelectedStep({ saveTo: e.target.value })} />
                            </div>
                          </div>
                          <div className="rpa-field">
                            <label>URL</label>
                            <input className="input" value={selectedStep.url} onChange={(e) => patchSelectedStep({ url: e.target.value })} />
                          </div>
                          <div className="rpa-field">
                            <label>Body</label>
                            <textarea className="input" rows={3} value={selectedStep.body ?? ""} onChange={(e) => patchSelectedStep({ body: e.target.value })} />
                          </div>
                        </>
                      )}

                      {selectedStep.type === "evaluate" && (
                        <>
                          <div className="rpa-field">
                            <label>JavaScript</label>
                            <textarea className="input cb-textarea" rows={5} value={selectedStep.script} onChange={(e) => patchSelectedStep({ script: e.target.value })} />
                          </div>
                          <div className="rpa-field">
                            <label>{t("Save return value to variable (optional)")}</label>
                            <input className="input" value={selectedStep.saveTo ?? ""} onChange={(e) => patchSelectedStep({ saveTo: e.target.value })} />
                          </div>
                        </>
                      )}

                      {selectedStep.type === "screenshot" && (
                        <>
                          <div className="rpa-field">
                            <label>{t("Screenshot name prefix")}</label>
                            <input className="input" value={selectedStep.name ?? ""} onChange={(e) => patchSelectedStep({ name: e.target.value })} />
                          </div>
                          <label className="extchk">
                            <input type="checkbox" checked={Boolean(selectedStep.fullPage)} onChange={(e) => patchSelectedStep({ fullPage: e.target.checked })} />
                            <span>{t("Capture full page")}</span>
                          </label>
                        </>
                      )}

                      {selectedStep.type === "condition" && (
                        <>
                          <div className="rpa-field">
                            <label>{t("Condition check")}</label>
                            <select className="select" value={selectedStep.check} onChange={(e) => patchSelectedStep({ check: e.target.value as RpaConditionKind })}>
                              <option value="element_exists">{t("Element exists")}</option>
                              <option value="text_contains">{t("Page text contains")}</option>
                              <option value="url_contains">{t("Current URL contains")}</option>
                              <option value="var_equals">{t("Variable equals")}</option>
                              <option value="var_contains">{t("Variable contains")}</option>
                            </select>
                          </div>
                          {selectedStep.check === "element_exists" &&
                            renderLocatorEditor(selectedStep.locator ?? { strategy: "css", value: "button" }, (locator) => patchSelectedStep({ locator }))}
                          {(selectedStep.check === "var_equals" || selectedStep.check === "var_contains") && (
                            <div className="rpa-field">
                              <label>{t("Variable name")}</label>
                              <input className="input" value={selectedStep.variableName ?? ""} onChange={(e) => patchSelectedStep({ variableName: e.target.value })} />
                            </div>
                          )}
                          {selectedStep.check !== "element_exists" && (
                            <div className="rpa-field">
                              <label>{t("Expected substring / value")}</label>
                              <input className="input" value={selectedStep.expected} onChange={(e) => patchSelectedStep({ expected: e.target.value })} />
                            </div>
                          )}
                        </>
                      )}

                      {selectedStep.type === "loop" && (
                        <>
                          <div className="rpa-field">
                            <label>{t("Loop mode")}</label>
                            <select className="select" value={selectedStep.mode} onChange={(e) => patchSelectedStep({ mode: e.target.value as "count" | "list" })}>
                              <option value="count">{t("Fixed count")}</option>
                              <option value="list">{t("Iterate lines from list variable")}</option>
                            </select>
                          </div>
                          {selectedStep.mode === "count" ? (
                            <div className="rpa-field">
                              <label>{t("Count")}</label>
                              <input type="number" className="input" min={1} max={100} value={selectedStep.count ?? 3} onChange={(e) => patchSelectedStep({ count: Number(e.target.value) })} />
                            </div>
                          ) : (
                            <div className="rpa-field">
                              <label>{t("List variable name")}</label>
                              <input className="input" value={selectedStep.listVariable ?? ""} onChange={(e) => patchSelectedStep({ listVariable: e.target.value })} />
                            </div>
                          )}
                          <div className="rpa-field-row">
                            <div className="rpa-field">
                              <label>{t("Item variable name")}</label>
                              <input className="input" value={selectedStep.itemVariable ?? "item"} onChange={(e) => patchSelectedStep({ itemVariable: e.target.value })} />
                            </div>
                            <div className="rpa-field">
                              <label>{t("Max iterations cap")}</label>
                              <input type="number" className="input" min={1} max={100} value={selectedStep.maxIterations ?? 20} onChange={(e) => patchSelectedStep({ maxIterations: Number(e.target.value) })} />
                            </div>
                          </div>
                        </>
                      )}
                    </>
                  ) : (
                    <div className="muted" style={{ fontSize: "12.5px" }}>
                      {t("Select a step card in the center flow to configure its parameters.")}
                    </div>
                  )
                ) : (
                  <>
                    <div className="rpa-field">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <label>{t("Workflow variables (use ${name})")}</label>
                        <button
                          type="button"
                          className="btn xs"
                          onClick={() => {
                            setDraftVars((prev) => [...prev, { name: `var${prev.length + 1}`, type: "string", value: "", sensitive: false }]);
                            setDirty(true);
                          }}
                        >
                          + {t("Add")}
                        </button>
                      </div>
                      {draftVars.map((v, idx) => (
                        <div key={idx} style={{ display: "flex", flexDirection: "column", gap: "4px", padding: "6px", border: "1px solid var(--line)", borderRadius: "6px" }}>
                          <div className="rpa-var-item">
                            <input
                              className="input"
                              placeholder="name"
                              value={v.name}
                              onChange={(e) => {
                                const next = [...draftVars];
                                next[idx] = { ...v, name: e.target.value };
                                setDraftVars(next);
                                setDirty(true);
                              }}
                            />
                            <select
                              className="select"
                              value={v.type}
                              onChange={(e) => {
                                const next = [...draftVars];
                                next[idx] = { ...v, type: e.target.value as any };
                                setDraftVars(next);
                                setDirty(true);
                              }}
                            >
                              <option value="string">text</option>
                              <option value="number">num</option>
                              <option value="list">list</option>
                            </select>
                            <input
                              className="input"
                              type={v.sensitive ? "password" : "text"}
                              placeholder="value"
                              value={v.value}
                              onChange={(e) => {
                                const next = [...draftVars];
                                next[idx] = { ...v, value: e.target.value };
                                setDraftVars(next);
                                setDirty(true);
                              }}
                            />
                            <label title={t("Redact from logs")} style={{ fontSize: "11px", display: "inline-flex", alignItems: "center", gap: "2px" }}>
                              <input
                                type="checkbox"
                                checked={Boolean(v.sensitive)}
                                onChange={(e) => {
                                  const next = [...draftVars];
                                  next[idx] = { ...v, sensitive: e.target.checked };
                                  setDraftVars(next);
                                  setDirty(true);
                                }}
                              />
                              🔒
                            </label>
                            <button
                              type="button"
                              className="btn xs danger-text"
                              onClick={() => { setDraftVars((prev) => prev.filter((_, i) => i !== idx)); setDirty(true); }}
                            >
                              ×
                            </button>
                          </div>
                          {v.type === "list" && (
                            <textarea
                              className="input cb-textarea"
                              rows={3}
                              placeholder={t("One list item per line")}
                              value={v.value}
                              onChange={(e) => {
                                const next = [...draftVars];
                                next[idx] = { ...v, value: e.target.value };
                                setDraftVars(next);
                                setDirty(true);
                              }}
                            />
                          )}
                        </div>
                      ))}
                    </div>

                    <div className="rpa-field">
                      <label>{t("Allowed domains allowlist (optional, one per line)")}</label>
                      <textarea
                        className="input cb-textarea"
                        rows={4}
                        placeholder="google.com&#10;amazon.com"
                        value={draftAllowedDomainsText}
                        onChange={(e) => { setDraftAllowedDomainsText(e.target.value); setDirty(true); }}
                      />
                      <span className="muted" style={{ fontSize: "11.5px" }}>
                        {t("When non-empty, navigating or requesting outside listed domains is blocked immediately.")}
                      </span>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === "templates" && (
        <div className="tab-in" style={{ overflow: "auto", flex: 1 }}>
          <div className="rpa-grid">
            {templates.map((tpl) => (
              <div key={tpl.id} className="rpa-wf-card">
                <div className="rpa-wf-head">
                  <div className="rpa-wf-title">{tpl.name}</div>
                  <span className="rpa-pill">{tpl.category}</span>
                </div>
                <div className="rpa-wf-desc">{tpl.description}</div>
                <div className="rpa-wf-meta">
                  <span>{t("{count} steps", { count: tpl.steps.length })}</span>
                  <span>· {t("{count} variables", { count: tpl.variables.length })}</span>
                </div>
                <div className="rpa-wf-actions">
                  <button type="button" className="btn sm primary" disabled={busy} onClick={() => void handleUseTemplate(tpl)}>
                    {t("Use Template")}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === "runs" && (
        <div className="cb-progress-panel tab-in" style={{ flex: 1, overflow: "auto" }}>
          <div className="cb-history-bar">
            <select
              className="select"
              value={displayedRun?.id ?? ""}
              onChange={(e) => setSelectedRunId(e.target.value || null)}
            >
              {activeRun && (
                <option value={activeRun.id}>
                  {t("Active run")}: {activeRun.workflowName} ({activeRun.completedProfiles}/{activeRun.totalProfiles})
                </option>
              )}
              {history.map((item) => (
                <option key={item.id} value={item.id}>
                  {new Date(item.startedAt).toLocaleString()} · {item.workflowName} v{item.workflowVersion} · {rpaStatusLabel(item.status, t)} ({item.succeededProfiles}/{item.totalProfiles})
                </option>
              ))}
            </select>
            {displayedRun && displayedRun.failedProfiles > 0 && !isRunActive && activeRun?.id !== displayedRun.id && (
              <button
                type="button"
                className="btn sm"
                disabled={busy}
                onClick={() => void rerunFailedRpaRun(displayedRun.id).then((r) => { setSnapshot(r.state); setSelectedRunId(r.run.id); })}
              >
                {t("Rerun failed profiles")}
              </button>
            )}
            {history.length > 0 && (
              <button
                type="button"
                className="btn sm"
                disabled={busy || isRunActive}
                onClick={() => void clearRpaHistory().then((s) => { setSnapshot(s); if (!activeRun) setSelectedRunId(null); })}
              >
                {t("Clear history")}
              </button>
            )}
          </div>

          {displayedRun ? (
            <>
              <div className="cb-run-summary">
                <span className={`rpa-pill is-${displayedRun.status}`}>{rpaStatusLabel(displayedRun.status, t)}</span>
                <strong>{displayedRun.workflowName} (v{displayedRun.workflowVersion})</strong>
                <span>
                  {t("Profiles: {done}/{total} · Threads: {conc} ({mode})", {
                    done: displayedRun.completedProfiles,
                    total: displayedRun.totalProfiles,
                    conc: displayedRun.threadCount,
                    mode: displayedRun.headless ? t("Headless") : t("Headful"),
                  })}
                </span>
                {displayedRun.status === "running" && activeRun?.id === displayedRun.id && (
                  <button
                    type="button"
                    className="btn sm danger cb-stop-btn"
                    disabled={busy}
                    onClick={() => void stopRpaRun().then((s) => setSnapshot(s))}
                  >
                    {t("Stop run")}
                  </button>
                )}
              </div>

              <div className="cb-profile-list">
                {displayedRun.profiles.map((pr: RpaProfileRun) => {
                  const open = expandedProfiles[pr.profileId] ?? (displayedRun.profiles.length <= 3 || pr.logs.length > 0);
                  return (
                    <div key={pr.profileId} className="cb-profile-card">
                      <button
                        type="button"
                        className="cb-profile-head"
                        onClick={() => setExpandedProfiles((prev) => ({ ...prev, [pr.profileId]: !prev[pr.profileId] }))}
                      >
                        <div className="cb-profile-title">
                          <span className={`rpa-pill is-${pr.status}`}>{rpaStatusLabel(pr.status, t)}</span>
                          <strong>{pr.profileName}</strong>
                          <span className="muted">{pr.completedSteps}/{pr.totalSteps}</span>
                        </div>
                        <span className="muted">{open ? "▾" : "▸"}</span>
                      </button>
                      {(pr.currentStepLabel || pr.reason) && (
                        <div className="cb-profile-meta">
                          {pr.currentStepLabel && <span>{t("Current step")}: <strong>{pr.currentStepLabel}</strong></span>}
                          {pr.reason && <span className="cb-reason">{pr.reason}</span>}
                        </div>
                      )}
                      {open && pr.logs.length > 0 && (
                        <div className="cb-url-log-wrap">
                          <table className="cb-url-log-table">
                            <thead>
                              <tr>
                                <th>{t("Step")}</th>
                                <th>{t("Status")}</th>
                                <th>{t("Duration")}</th>
                                <th>{t("Details")}</th>
                                <th>{t("Screenshot")}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {pr.logs.map((log, i) => (
                                <tr key={`${log.stepId}-${i}`}>
                                  <td><strong>{log.label}</strong> <span className="muted">({log.stepType})</span></td>
                                  <td><span className={`rpa-pill is-${log.status}`}>{rpaStatusLabel(log.status, t)}</span></td>
                                  <td>{log.durationMs}ms</td>
                                  <td>{[log.detail, log.error].filter(Boolean).join(" · ") || "—"}</td>
                                  <td>
                                    {log.artifactFile ? (
                                      <button
                                        type="button"
                                        className="btn ghost xs"
                                        onClick={() => setPreviewArtifact(rpaArtifactUrl(displayedRun.id, log.artifactFile!))}
                                      >
                                        {t("View image")}
                                      </button>
                                    ) : "—"}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <div className="cb-empty-progress">{t("No RPA runs recorded yet.")}</div>
          )}
        </div>
      )}

      {tab === "api" && (
        <div className="rpa-card tab-in" style={{ overflow: "auto", flex: 1, display: "flex", flexDirection: "column", gap: "12px" }}>
          <div>
            <strong>{t("Local API Base URL")}: </strong>
            <code>{apiOrigin}</code>
          </div>
          <table className="rpa-api-table">
            <thead>
              <tr>
                <th>{t("Method")}</th>
                <th>{t("Endpoint")}</th>
                <th>{t("Description")}</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>GET</td><td><code>/api/env/list</code></td><td>{t("List profiles with redacted metadata, running state, and CDP port.")}</td></tr>
              <tr><td>POST</td><td><code>/api/env/create</code></td><td>{t("Create a new isolated Chromium profile.")}</td></tr>
              <tr><td>POST</td><td><code>/api/env/start</code></td><td>{t("Start profile and return ws_endpoint & debug_port for Playwright/Puppeteer.")}</td></tr>
              <tr><td>POST</td><td><code>/api/env/stop</code></td><td>{t("Capture session state and stop profile cleanly.")}</td></tr>
              <tr><td>POST</td><td><code>/api/env/delete</code></td><td>{t("Delete stopped profile (requires confirm: true).")}</td></tr>
              <tr><td>POST</td><td><code>/api/env/cookies/import</code></td><td>{t("Import JSON or Netscape cookies into a profile (live-pushed if open).")}</td></tr>
              <tr><td>GET</td><td><code>/api/env/cookies/export</code></td><td>{t("Export profile cookies as JSON or format=netscape.")}</td></tr>
              <tr><td>GET</td><td><code>/api/v1/browser/start|stop|active|cookies</code></td><td>{t("AdsPower-compatible browser automation routes.")}</td></tr>
            </tbody>
          </table>
          <div>
            <div className="rpa-cat-title">{t("Playwright (Node.js) Example")}</div>
            <pre className="rpa-code">{`import { chromium } from "playwright";

const startRes = await fetch("${apiOrigin}/api/env/start", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ profileId: "<PROFILE_ID>" }),
}).then((r) => r.json());

const browser = await chromium.connectOverCDP(startRes.data.ws_endpoint);
const context = browser.contexts()[0];
const page = context.pages()[0] ?? await context.newPage();
await page.goto("https://example.com");
await browser.close();

await fetch("${apiOrigin}/api/env/stop", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ profileId: "<PROFILE_ID>" }),
});`}</pre>
          </div>
        </div>
      )}

      {runModalExit.shouldRender && (
        <div className={runModalExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"}>
          <div className="modal cookie-bot-modal" role="dialog" aria-modal="true">
            <div className="modal-head">
              <span>{runStartStepId ? t("Debug RPA from step") : t("Run RPA Workflow")}</span>
              <button type="button" className="modal-close" onClick={() => setRunModalOpen(false)}>×</button>
            </div>
            <div className="modal-body cb-body">
              {runStartStepId && (
                <div className="cb-notice">
                  {t("Single-step debug mode: starting from step")} <code>{runStartStepId}</code>
                </div>
              )}

              <div className="rpa-field">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <label>{t("Select target profiles")} ({selectedProfileIds.length})</label>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <button
                      type="button"
                      className="btn ghost xs"
                      onClick={() => setSelectedProfileIds(profiles.filter((p) => p.engine !== "firefox" && !p.running).map((p) => p.id))}
                    >
                      {t("Select all eligible")}
                    </button>
                    <button type="button" className="btn ghost xs" onClick={() => setSelectedProfileIds([])}>
                      {t("Clear")}
                    </button>
                  </div>
                </div>
                <div className="rpa-profile-pick">
                  {profiles.map((p) => {
                    const checked = selectedProfileIds.includes(p.id);
                    return (
                      <label key={p.id}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            setSelectedProfileIds((prev) =>
                              checked ? prev.filter((id) => id !== p.id) : [...prev, p.id],
                            );
                          }}
                        />
                        <span>{p.name}</span>
                        {p.running && <span className="rpa-pill is-partial">{t("Running")}</span>}
                        {p.engine === "firefox" && <span className="rpa-pill">Firefox</span>}
                        {!p.proxy && <span className="rpa-pill is-partial">{t("No proxy")}</span>}
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="rpa-field-row">
                <div className="rpa-field">
                  <label>{t("Concurrent threads (1–10)")}</label>
                  <input
                    type="number"
                    className="input"
                    min={1}
                    max={10}
                    value={threadCount}
                    onChange={(e) => setThreadCount(Math.max(1, Math.min(10, Number(e.target.value) || 5)))}
                  />
                </div>
              </div>

              <div className="cb-toggle-grid">
                <label className="extchk">
                  <input type="checkbox" checked={shuffleProfiles} onChange={() => setShuffleProfiles((v) => !v)} />
                  <span>{t("Shuffle profile execution order")}</span>
                </label>
                <label className="extchk">
                  <input type="checkbox" checked={blockImages} onChange={() => setBlockImages((v) => !v)} />
                  <span>{t("Disable image loading (save proxy traffic)")}</span>
                </label>
                <label className="extchk">
                  <input type="checkbox" checked={blockVideo} onChange={() => setBlockVideo((v) => !v)} />
                  <span>{t("Disable video loading (save proxy traffic)")}</span>
                </label>
                <label className="extchk">
                  <input type="checkbox" checked={headless ? true : autoClose} disabled={headless} onChange={() => setAutoClose((v) => !v)} />
                  <span>{t("Close browser window after completion")}</span>
                </label>
                <label className="extchk">
                  <input
                    type="checkbox"
                    checked={headless}
                    onChange={(e) => {
                      setHeadless(e.target.checked);
                      if (e.target.checked) setAutoClose(true);
                    }}
                  />
                  <span>{t("Run in headless mode")}</span>
                </label>
              </div>

              {headless && (
                <div className="cb-inline-warn">
                  {t("Headless browsers are easier to detect than headful windows. For high-value accounts, prefer headful mode on the first warm-up.")}
                </div>
              )}
              {error && <div className="modal-err" role="alert">{error}</div>}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn" onClick={() => setRunModalOpen(false)}>{t("Cancel")}</button>
              <button type="button" className="btn primary" disabled={busy || selectedProfileIds.length === 0} onClick={() => void triggerRun(false)}>
                {t("Start RPA")}
              </button>
            </div>

            {noProxyConfirm && (
              <div className="cb-confirm-overlay" role="dialog" aria-modal="true">
                <div className="cb-confirm-box">
                  <h4>{t("No proxy configured on selected profile(s)")}</h4>
                  <p>{t("Running automation without a proxy uses direct local IP and may mismatch subsequent proxy logins. Continue on direct network for:")}</p>
                  <ul className="cb-noproxy-list">
                    {noProxyConfirm.map((item) => <li key={item.id}>{item.name}</li>)}
                  </ul>
                  <div className="cb-confirm-actions">
                    <button type="button" className="btn" disabled={busy} onClick={() => setNoProxyConfirm(null)}>{t("Cancel")}</button>
                    <button type="button" className="btn warn" disabled={busy} onClick={() => void triggerRun(true)}>{t("Continue anyway")}</button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {previewExit.shouldRender && (
        <div className={previewExit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"} onClick={() => setPreviewArtifact(null)}>
          <div className="modal" style={{ maxWidth: "90vw", width: "auto" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <span>{t("Screenshot Preview")}</span>
              <button type="button" className="modal-close" onClick={() => setPreviewArtifact(null)}>×</button>
            </div>
            <div className="modal-body" style={{ display: "flex", justifyContent: "center" }}>
              <img className="rpa-shot-preview" src={previewArtifact ?? previewExit.snapshot ?? ""} alt="RPA screenshot" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
