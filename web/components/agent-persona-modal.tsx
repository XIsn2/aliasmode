import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Markdown } from "../markdown.tsx";
import {
  fetchAgentPersona,
  resetAgentPersona,
  saveAgentPersona,
  type AgentPersonaFiles,
} from "../api.ts";

type PersonaTab = "identity" | "soul";
type ViewMode = "edit" | "split" | "preview";

const MAX_CHARS = 20_000;

function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of trimmed) {
    if (ch.charCodeAt(0) > 0x2e80) cjk++;
    else other++;
  }
  return Math.max(1, Math.round(cjk * 0.65 + other * 0.28));
}

export function AgentPersonaModal({
  open,
  onClose,
  onStatusChange,
}: {
  open: boolean;
  onClose: () => void;
  onStatusChange?: (customized: boolean) => void;
}) {
  const [tab, setTab] = useState<PersonaTab>("identity");
  const [mode, setMode] = useState<ViewMode>(() =>
    typeof window !== "undefined" && window.innerWidth >= 900 ? "split" : "edit",
  );
  const [data, setData] = useState<AgentPersonaFiles | null>(null);
  const [identityDraft, setIdentityDraft] = useState("");
  const [soulDraft, setSoulDraft] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
      if (resetTimer.current) clearTimeout(resetTimer.current);
    };
  }, []);

  useEffect(() => {
    setConfirmReset(false);
    if (resetTimer.current) {
      clearTimeout(resetTimer.current);
      resetTimer.current = null;
    }
  }, [tab, open]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setError(null);
    void fetchAgentPersona()
      .then((res) => {
        if (!alive) return;
        setData(res);
        setIdentityDraft(res.identity);
        setSoulDraft(res.soul);
        onStatusChange?.(res.identityCustomized || res.soulCustomized);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : "加载 IDENTITY.md / SOUL.md 失败");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, onStatusChange]);

  const identityDirty = data !== null && identityDraft !== data.identity;
  const soulDirty = data !== null && soulDraft !== data.soul;
  const hasDirty = identityDirty || soulDirty;

  const activeValue = tab === "identity" ? identityDraft : soulDraft;
  const setActiveValue = tab === "identity" ? setIdentityDraft : setSoulDraft;
  const activeCustomized = tab === "identity" ? data?.identityCustomized : data?.soulCustomized;
  const activeDirty = tab === "identity" ? identityDirty : soulDirty;
  const activeCharCount = activeValue.length;
  const activeTokens = estimateTokens(activeValue);
  const overLimit = identityDraft.length > MAX_CHARS || soulDraft.length > MAX_CHARS;
  const canResetActive = Boolean(activeCustomized || activeDirty);

  const handleSave = useCallback(async () => {
    if (!data || saving || overLimit || !hasDirty) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await saveAgentPersona({
        ...(identityDirty ? { identity: identityDraft } : {}),
        ...(soulDirty ? { soul: soulDraft } : {}),
      });
      setData(saved);
      setIdentityDraft(saved.identity);
      setSoulDraft(saved.soul);
      onStatusChange?.(saved.identityCustomized || saved.soulCustomized);
      flashNotice("已保存，下一轮对话即时生效");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }, [data, saving, overLimit, hasDirty, identityDirty, soulDirty, identityDraft, soulDraft, onStatusChange, flashNotice]);

  const handleResetClick = useCallback(async () => {
    if (saving || !canResetActive) return;
    if (!confirmReset) {
      setConfirmReset(true);
      if (resetTimer.current) clearTimeout(resetTimer.current);
      resetTimer.current = setTimeout(() => {
        setConfirmReset(false);
        resetTimer.current = null;
      }, 3400);
      return;
    }
    setConfirmReset(false);
    if (resetTimer.current) {
      clearTimeout(resetTimer.current);
      resetTimer.current = null;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await resetAgentPersona(tab);
      setData(saved);
      if (tab === "identity") setIdentityDraft(saved.identity);
      else setSoulDraft(saved.soul);
      onStatusChange?.(saved.identityCustomized || saved.soulCustomized);
      flashNotice(`${tab === "identity" ? "IDENTITY.md" : "SOUL.md"} 已恢复 MlioNix 默认配置`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "恢复默认失败");
    } finally {
      setSaving(false);
    }
  }, [saving, canResetActive, confirmReset, tab, onStatusChange, flashNotice]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, handleSave]);

  const onEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Tab") {
      event.preventDefault();
      const target = event.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const next = activeValue.slice(0, start) + "  " + activeValue.slice(end);
      setActiveValue(next);
      requestAnimationFrame(() => {
        target.selectionStart = target.selectionEnd = start + 2;
      });
    }
  };

  if (!open) return null;

  const activeFileName = tab === "identity" ? "IDENTITY.md" : "SOUL.md";

  return createPortal(
    <div
      className="persona-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="AI 身份与灵魂配置"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={`persona-modal${mode === "split" ? " is-wide" : ""}`}>
        <div className="persona-head">
          <div className="persona-head-title">
            <span className="persona-head-icon" aria-hidden="true">
              <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 2.2l1.75 3.85 3.85 1.75-3.85 1.75L9 13.4l-1.75-3.85L3.4 7.8l3.85-1.75L9 2.2z" />
                <path d="M14.2 12.6l.7 1.5 1.5.7-1.5.7-.7 1.5-.7-1.5-1.5-.7 1.5-.7.7-1.5z" />
              </svg>
            </span>
            <div className="persona-head-copy">
              <h3>AI 身份与灵魂配置</h3>
              <p>自定义 IDENTITY.md 与 SOUL.md，底层工具调用与安全护栏始终由系统保护</p>
            </div>
          </div>
          <div className="persona-head-right">
            <span className="persona-kbd-hint" title="快捷保存">
              <kbd>Ctrl</kbd>+<kbd>S</kbd> 保存
            </span>
            <button type="button" className="persona-close" aria-label="关闭" onClick={onClose}>
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          </div>
        </div>

        <div className="persona-toolbar">
          <div className="persona-file-cards" role="tablist" aria-label="配置文件切换">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "identity"}
              className={`persona-file-card${tab === "identity" ? " is-active" : ""}`}
              onClick={() => setTab("identity")}
            >
              <div className="persona-file-card-top">
                <span className="persona-tab-name">IDENTITY.md</span>
                <span className={`persona-pill${data?.identityCustomized ? " is-custom" : ""}`}>
                  {data?.identityCustomized ? "已自定义" : "默认"}
                </span>
                {identityDirty && <span className="persona-dirty-badge">未保存</span>}
              </div>
              <span className="persona-file-card-desc">角色身份、专业定位与 MlioNix 能力边界</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={tab === "soul"}
              className={`persona-file-card${tab === "soul" ? " is-active" : ""}`}
              onClick={() => setTab("soul")}
            >
              <div className="persona-file-card-top">
                <span className="persona-tab-name">SOUL.md</span>
                <span className={`persona-pill${data?.soulCustomized ? " is-custom" : ""}`}>
                  {data?.soulCustomized ? "已自定义" : "默认"}
                </span>
                {soulDirty && <span className="persona-dirty-badge">未保存</span>}
              </div>
              <span className="persona-file-card-desc">多账号隔离意识、拟人操作与风控底线</span>
            </button>
          </div>

          <div className="persona-mode-seg" role="group" aria-label="视图模式">
            <button
              type="button"
              className={`persona-mode-btn${mode === "edit" ? " is-active" : ""}`}
              onClick={() => setMode("edit")}
            >
              编辑
            </button>
            <button
              type="button"
              className={`persona-mode-btn${mode === "split" ? " is-active" : ""}`}
              onClick={() => setMode("split")}
            >
              双栏对照
            </button>
            <button
              type="button"
              className={`persona-mode-btn${mode === "preview" ? " is-active" : ""}`}
              onClick={() => setMode("preview")}
            >
              预览
            </button>
          </div>
        </div>

        <div className="persona-body">
          {loading ? (
            <div className="persona-loading">
              <div className="lv-shimmer-ring" />
              <span>正在加载配置文件…</span>
            </div>
          ) : mode === "split" ? (
            <div className="persona-split-grid">
              <div className="persona-pane">
                <div className="persona-pane-bar">
                  <span className="persona-pane-title">{activeFileName} · Markdown 源码</span>
                  <span className="persona-pane-sub">Tab 插入两空格</span>
                </div>
                <textarea
                  className="persona-editor"
                  value={activeValue}
                  spellCheck={false}
                  placeholder={tab === "identity" ? "输入 IDENTITY.md 内容（支持 Markdown）…" : "输入 SOUL.md 内容（支持 Markdown）…"}
                  onChange={(event) => setActiveValue(event.target.value)}
                  onKeyDown={onEditorKeyDown}
                />
              </div>
              <div className="persona-pane">
                <div className="persona-pane-bar">
                  <span className="persona-pane-title">实时渲染预览</span>
                  <span className="persona-pane-sub">最终注入系统提示词</span>
                </div>
                <div className="persona-preview">
                  {activeValue.trim() ? (
                    <Markdown text={activeValue} />
                  ) : (
                    <p className="persona-preview-empty">当前文件为空（不会向系统提示词追加此层内容）</p>
                  )}
                </div>
              </div>
            </div>
          ) : mode === "edit" ? (
            <div className="persona-pane">
              <div className="persona-pane-bar">
                <span className="persona-pane-title">{activeFileName} · Markdown 源码</span>
                <span className="persona-pane-sub">Tab 插入两空格</span>
              </div>
              <textarea
                className="persona-editor"
                value={activeValue}
                spellCheck={false}
                placeholder={tab === "identity" ? "输入 IDENTITY.md 内容（支持 Markdown）…" : "输入 SOUL.md 内容（支持 Markdown）…"}
                onChange={(event) => setActiveValue(event.target.value)}
                onKeyDown={onEditorKeyDown}
              />
            </div>
          ) : (
            <div className="persona-pane">
              <div className="persona-pane-bar">
                <span className="persona-pane-title">{activeFileName} · 实时渲染预览</span>
                <span className="persona-pane-sub">最终注入系统提示词</span>
              </div>
              <div className="persona-preview">
                {activeValue.trim() ? (
                  <Markdown text={activeValue} />
                ) : (
                  <p className="persona-preview-empty">当前文件为空（不会向系统提示词追加此层内容）</p>
                )}
              </div>
            </div>
          )}
        </div>

        {error && <div className="persona-error" role="alert">{error}</div>}

        <div className="persona-foot">
          <div className="persona-stats">
            <span className={`persona-stat-chip${activeCharCount > MAX_CHARS ? " is-over" : ""}`}>
              {activeCharCount.toLocaleString()} / {MAX_CHARS.toLocaleString()} 字符
            </span>
            <span className="persona-stat-chip">约 {activeTokens.toLocaleString()} tokens</span>
            {notice && <span className="persona-notice">{notice}</span>}
          </div>
          <div className="persona-actions">
            <button
              type="button"
              className={`persona-btn-reset${confirmReset ? " is-confirm" : ""}`}
              disabled={saving || loading || !canResetActive}
              onClick={() => void handleResetClick()}
            >
              {confirmReset ? `再次点击确认恢复 ${activeFileName}` : "恢复默认"}
            </button>
            <button type="button" className="btn ghost sm" onClick={onClose}>
              关闭
            </button>
            <button
              type="button"
              className="btn primary sm"
              disabled={saving || loading || !hasDirty || overLimit}
              onClick={() => void handleSave()}
            >
              {saving ? "保存中…" : hasDirty ? "保存配置" : "已保存"}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
