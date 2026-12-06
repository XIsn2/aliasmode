import React, { useEffect, useMemo, useState } from "react";
import { batchUpdateProfiles, fetchChromiumKernels, type BatchUpdateAction, type ChromiumKernelEntry } from "./api.ts";
import { useExitTransition } from "./use-exit-transition.ts";

export type BatchEditModalKind =
  | null
  | "kernel"
  | "startup"
  | "fingerprint"
  | "custom_name"
  | "access_control"
  | "os"
  | "window_appearance";

interface BatchEditModalsProps {
  kind: BatchEditModalKind;
  selectedIds: string[];
  totalCount: number;
  onClose: () => void;
  onSuccess: (message: string) => Promise<void> | void;
}

const TIMEZONE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "local", label: "本地时区" },
  { value: "Asia/Shanghai", label: "Asia/Shanghai (UTC+08:00 中国标准时间)" },
  { value: "Asia/Hong_Kong", label: "Asia/Hong_Kong (UTC+08:00 香港)" },
  { value: "Asia/Taipei", label: "Asia/Taipei (UTC+08:00 台北)" },
  { value: "Asia/Singapore", label: "Asia/Singapore (UTC+08:00 新加坡)" },
  { value: "Asia/Tokyo", label: "Asia/Tokyo (UTC+09:00 东京)" },
  { value: "Asia/Seoul", label: "Asia/Seoul (UTC+09:00 首尔)" },
  { value: "Asia/Bangkok", label: "Asia/Bangkok (UTC+07:00 曼谷)" },
  { value: "Asia/Dubai", label: "Asia/Dubai (UTC+04:00 迪拜)" },
  { value: "America/New_York", label: "America/New_York (UTC-05:00 纽约)" },
  { value: "America/Chicago", label: "America/Chicago (UTC-06:00 芝加哥)" },
  { value: "America/Denver", label: "America/Denver (UTC-07:00 丹佛)" },
  { value: "America/Los_Angeles", label: "America/Los_Angeles (UTC-08:00 洛杉矶)" },
  { value: "America/Toronto", label: "America/Toronto (UTC-05:00 多伦多)" },
  { value: "America/Sao_Paulo", label: "America/Sao_Paulo (UTC-03:00 圣保罗)" },
  { value: "Europe/London", label: "Europe/London (UTC+00:00 伦敦)" },
  { value: "Europe/Berlin", label: "Europe/Berlin (UTC+01:00 柏林)" },
  { value: "Europe/Paris", label: "Europe/Paris (UTC+01:00 巴黎)" },
  { value: "Europe/Amsterdam", label: "Europe/Amsterdam (UTC+01:00 阿姆斯特丹)" },
  { value: "Europe/Moscow", label: "Europe/Moscow (UTC+03:00 莫斯科)" },
  { value: "Australia/Sydney", label: "Australia/Sydney (UTC+10:00 悉尼)" },
];

const LANGUAGE_OPTIONS: Array<{ code: string; label: string }> = [
  { code: "en-US", label: "英语（美国） (en-US)" },
  { code: "en-GB", label: "英语（英国） (en-GB)" },
  { code: "zh-CN", label: "中文（简体） (zh-CN)" },
  { code: "zh-TW", label: "中文（繁體） (zh-TW)" },
  { code: "zh-HK", label: "中文（香港） (zh-HK)" },
  { code: "ja-JP", label: "日语 (ja-JP)" },
  { code: "ko-KR", label: "韩语 (ko-KR)" },
  { code: "de-DE", label: "德语 (de-DE)" },
  { code: "fr-FR", label: "法语 (fr-FR)" },
  { code: "es-ES", label: "西班牙语 (es-ES)" },
  { code: "pt-BR", label: "葡萄牙语（巴西） (pt-BR)" },
  { code: "ru-RU", label: "俄语 (ru-RU)" },
  { code: "it-IT", label: "意大利语 (it-IT)" },
  { code: "nl-NL", label: "荷兰语 (nl-NL)" },
  { code: "vi-VN", label: "越南语 (vi-VN)" },
  { code: "th-TH", label: "泰语 (th-TH)" },
  { code: "id-ID", label: "印尼语 (id-ID)" },
  { code: "tr-TR", label: "土耳其语 (tr-TR)" },
  { code: "ar-AE", label: "阿拉伯语 (ar-AE)" },
];

export function BatchEditModals({
  kind,
  selectedIds,
  totalCount,
  onClose,
  onSuccess,
}: BatchEditModalsProps) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const exit = useExitTransition(kind);
  // Last non-null kind: the body sections are keyed on `kind`, so without
  // this the closing modal would blank mid-fade.
  const shownKind = kind ?? exit.snapshot;

  // 1. 内核（新到老排序 + UA 智能匹配）
  const [kernelChoice, setKernelChoice] = useState<"chromium155" | "cloakbrowser" | "firefox">("chromium155");
  const [availableKernels, setAvailableKernels] = useState<ChromiumKernelEntry[]>([]);
  const [selectedKernelId, setSelectedKernelId] = useState<string>("");

  useEffect(() => {
    if (kind !== "kernel") return;
    let cancelled = false;
    fetchChromiumKernels()
      .then((snap) => {
        if (cancelled) return;
        setAvailableKernels(snap.kernels);
        if (snap.kernels.length > 0) {
          setSelectedKernelId((prev) => prev || snap.kernels[0]!.id);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [kind]);

  // 2. 启动页
  const [startupMode, setStartupMode] = useState<"last" | "urls">("urls");
  const [startupUrls, setStartupUrls] = useState<string[]>(["https://www.google.com"]);

  // 3. 指纹参数 (仅: 刷新指纹(随机) + 指定参数[时区 / 语言])
  const [fpStrategy, setFpStrategy] = useState<"params" | "random">("params");
  const [fpAddOpen, setFpAddOpen] = useState(false);
  const [fpHasTz, setFpHasTz] = useState(true);
  const [fpTzMode, setFpTzMode] = useState<"ip" | "custom">("ip");
  const [fpTzValue, setFpTzValue] = useState("local");
  const [fpHasLang, setFpHasLang] = useState(false);
  const [fpLangMode, setFpLangMode] = useState<"ip" | "custom">("ip");
  const [fpLangList, setFpLangList] = useState<string[]>(["en-US"]);
  const [fpLangAddOpen, setFpLangAddOpen] = useState(false);

  // 4. 自定义名称
  const [nameScope, setNameScope] = useState<"selected" | "all">("selected");
  const [nameMode, setNameMode] = useState<"asc" | "desc" | "fixed" | "random">("asc");
  const [namePrefix, setNamePrefix] = useState("");
  const [nameStart, setNameStart] = useState("1");
  const [nameFixed, setNameFixed] = useState("");
  const [nameRandLen, setNameRandLen] = useState("6");

  // 5. 访问控制
  const [muteAudio, setMuteAudio] = useState(false);
  const [blockVideo, setBlockVideo] = useState(false);
  const [blockImgEnabled, setBlockImgEnabled] = useState(false);
  const [blockImgKb, setBlockImgKb] = useState("10");

  // 6. 操作系统
  const [targetOs, setTargetOs] = useState<"windows" | "macos" | "linux">("windows");

  // 7. 窗口外观
  const [windowAppearance, setWindowAppearance] = useState<"system" | "light" | "dark">("system");

  const namePreview = useMemo(() => {
    const startNum = Number.isInteger(Number(nameStart)) ? Number(nameStart) : 1;
    if (nameMode === "fixed") {
      const v = nameFixed.trim() || "(请输入名称)";
      return `${v}, ${v}, ${v}, ...`;
    }
    if (nameMode === "desc") {
      return [0, 1, 2].map((i) => `${namePrefix}${Math.max(0, startNum - i)}`).join(", ") + ", ...";
    }
    if (nameMode === "random") {
      const len = Math.min(16, Math.max(4, Number(nameRandLen) || 6));
      return `${namePrefix}${"a7k2m9x4q1p8z3b5".slice(0, len)}, ${namePrefix}${"x9p4n2w8k1m6v3c7".slice(0, len)}, ...`;
    }
    return [0, 1, 2].map((i) => `${namePrefix}${startNum + i}`).join(", ") + ", ...";
  }, [nameMode, namePrefix, nameStart, nameFixed, nameRandLen]);

  if (!exit.shouldRender) return null;

  const submitAction = async () => {
    setErr(null);
    let action: BatchUpdateAction;
    let successText = "";

    if (kind === "kernel") {
      action =
        kernelChoice === "firefox"
          ? { kind: "kernel", engine: "firefox" }
          : kernelChoice === "chromium155"
            ? {
                kind: "kernel",
                engine: "chromium",
                chromiumRuntime: "mlionix",
                ...(selectedKernelId ? { chromiumVersion: selectedKernelId } : {}),
              }
            : { kind: "kernel", engine: "chromium", chromiumRuntime: "" };
      successText = "已批量修改内核并智能匹配 UA，重启对应环境后生效";
    } else if (kind === "startup") {
      const cleaned = startupUrls.map((u) => u.trim()).filter(Boolean);
      if (startupMode === "urls" && cleaned.length === 0) {
        setErr("请至少输入一个有效的启动页网址");
        return;
      }
      action = { kind: "startup", startupMode, startupUrls: cleaned };
      successText = "已批量修改启动页配置";
    } else if (kind === "fingerprint") {
      if (fpStrategy === "random") {
        action = { kind: "fingerprint_random" };
        successText = "已批量刷新随机指纹";
      } else {
        if (!fpHasTz && !fpHasLang) {
          setErr("请点击「+ 添加修改项」至少添加时区或语言之一");
          return;
        }
        action = {
          kind: "fingerprint_params",
          ...(fpHasTz ? { timezone: { mode: fpTzMode, value: fpTzValue } } : {}),
          ...(fpHasLang
            ? {
                locale: {
                  mode: fpLangMode,
                  value: fpLangList[0] || "en-US",
                },
              }
            : {}),
        };
        successText = "已批量更新指纹参数";
      }
    } else if (kind === "custom_name") {
      if (nameMode === "fixed" && !nameFixed.trim()) {
        setErr("请输入固定名称");
        return;
      }
      action = {
        kind: "custom_name",
        scope: nameScope,
        mode: nameMode,
        prefix: namePrefix,
        start: Number.isInteger(Number(nameStart)) ? Number(nameStart) : 1,
        fixedValue: nameFixed.trim(),
        randomLength: Number.isInteger(Number(nameRandLen)) ? Number(nameRandLen) : 6,
      };
      successText = "已批量修改环境名称";
    } else if (kind === "access_control") {
      const kb = blockImgEnabled ? Math.max(1, Math.round(Number(blockImgKb) || 10)) : 0;
      action = {
        kind: "access_control",
        muteAudio,
        blockVideo,
        blockImagesOverKb: kb,
      };
      successText = "已批量修改访问控制，重启对应环境后生效";
    } else if (kind === "window_appearance") {
      action = { kind: "window_appearance", windowAppearance };
      successText = "已批量修改窗口外观，重启对应环境后生效";
    } else {
      action = { kind: "os", platformOs: targetOs };
      successText = "已批量修改操作系统指纹，重启对应环境后生效";
    }

    setBusy(true);
    try {
      const res = await batchUpdateProfiles(selectedIds, action);
      if (res.errors.length > 0 && res.updated === 0) {
        setErr(res.errors[0]?.error || "批量修改失败");
        return;
      }
      if (res.errors.length > 0) {
        const first = res.errors[0];
        const detail = first ? `：${first.id}（${first.error}）` : "";
        await onSuccess(`${successText}（已更新 ${res.updated} 个，${res.errors.length} 个失败${detail}）`);
      } else {
        await onSuccess(`${successText}（已更新 ${res.updated} 个环境）`);
      }
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const titleMap: Record<Exclude<BatchEditModalKind, null>, string> = {
    kernel: "修改 UA / 内核",
    startup: "修改启动页",
    fingerprint: "修改指纹参数",
    custom_name: "修改自定义名称",
    access_control: "修改访问控制",
    os: "修改操作系统",
    window_appearance: "修改窗口外观",
  };

  const labelForLang = (code: string) =>
    LANGUAGE_OPTIONS.find((item) => item.code === code)?.label ?? code;

  return (
    <div className={exit.isExiting ? "modal-backdrop is-exiting" : "modal-backdrop"} onClick={() => { if (!busy) onClose(); }}>
      <div className="modal batch-edit-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span>{titleMap[shownKind!]}</span>
          <button type="button" className="modal-close" aria-label="关闭" disabled={busy} onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="modal-body batch-edit-body">
          {err && (
            <div className="modal-err" role="alert">
              {err}
            </div>
          )}

          {/* ==================== 1. 修改内核 ==================== */}
          {shownKind === "kernel" && (
            <>
              <div className="be-selected-line">
                已选环境：<span className="be-count">{selectedIds.length}</span>
              </div>
              <div className="be-warn-banner">
                <span>⚠</span>
                <span>切换内核后，已打开的环境将在下次重启后使用新内核运行。</span>
              </div>
              <div className="be-field-label">浏览器内核</div>
              <div className="be-radio-cards">
                <label className={`be-radio-card${kernelChoice === "chromium155" ? " active" : ""}`}>
                  <input type="radio" name="be-kernel" checked={kernelChoice === "chromium155"} onChange={() => setKernelChoice("chromium155")} />
                  <div>
                    <div className="be-card-title">MlioNix Chromium（按版本选择 · 智能匹配 UA）</div>
                    <div className="be-card-sub">高兼容性定制 Chrome 内核，完整支持多窗口同步器与扩展插件</div>
                  </div>
                </label>
                {kernelChoice === "chromium155" && availableKernels.length > 0 && (
                  <div style={{ margin: "6px 0 4px 26px" }}>
                    <div className="be-field-label" style={{ marginBottom: 4 }}>选择内核版本（新的在上，老的在下）</div>
                    <select
                      className="be-select"
                      value={selectedKernelId}
                      onChange={(e) => setSelectedKernelId(e.target.value)}
                      style={{ width: "100%" }}
                    >
                      {availableKernels.map((k) => (
                        <option key={k.id} value={k.id}>
                          {k.major}（{k.version}）{k.isLatest ? " · 最新" : ""}{k.installed ? " · 已安装" : " · 切换后启动时自动下载"}
                        </option>
                      ))}
                    </select>
                    <div className="be-card-sub" style={{ marginTop: 4 }}>
                      内核将根据所选版本智能匹配 UA；未下载的版本将在下次启动环境时自动拉取。
                    </div>
                  </div>
                )}
                <label className={`be-radio-card${kernelChoice === "cloakbrowser" ? " active" : ""}`}>
                  <input type="radio" name="be-kernel" checked={kernelChoice === "cloakbrowser"} onChange={() => setKernelChoice("cloakbrowser")} />
                  <div>
                    <div className="be-card-title">Chromium（CloakBrowser 内核）</div>
                    <div className="be-card-sub">轻量级 Chromium 内核，独立硬件并发配置</div>
                  </div>
                </label>
                <label className={`be-radio-card${kernelChoice === "firefox" ? " active" : ""}`}>
                  <input type="radio" name="be-kernel" checked={kernelChoice === "firefox"} onChange={() => setKernelChoice("firefox")} />
                  <div>
                    <div className="be-card-title">Firefox（Camoufox 内核）</div>
                    <div className="be-card-sub">原生 Firefox 反检测内核，适合需要火狐指纹的业务场景</div>
                  </div>
                </label>
              </div>
            </>
          )}

          {/* ==================== 2. 修改启动页 ==================== */}
          {shownKind === "startup" && (
            <>
              <div className="be-selected-line">
                环境启动后将打开指定网页，已选环境：<span className="be-count">{selectedIds.length}</span>
              </div>
              <div className="be-subhint">设置成功后启动环境将以当前配置的最新 URL 为准</div>

              <div className="be-field-label">启动后</div>
              <div className="be-radio-stack">
                <label className="be-radio-row">
                  <input type="radio" name="be-startup" checked={startupMode === "last"} onChange={() => setStartupMode("last")} />
                  <span>继续浏览上次打开的网页</span>
                </label>
                <label className="be-radio-row">
                  <input type="radio" name="be-startup" checked={startupMode === "urls"} onChange={() => setStartupMode("urls")} />
                  <span>打开指定网页</span>
                </label>
              </div>

              {startupMode === "urls" && (
                <div className="be-url-list">
                  {startupUrls.map((url, idx) => (
                    <div key={idx} className="be-url-row">
                      <input
                        className="be-input"
                        value={url}
                        placeholder="https://www.google.com"
                        onChange={(e) => {
                          const next = [...startupUrls];
                          next[idx] = e.target.value;
                          setStartupUrls(next);
                        }}
                      />
                      {idx === startupUrls.length - 1 ? (
                        <button
                          type="button"
                          className="be-circle-btn"
                          title="添加网址"
                          onClick={() => setStartupUrls([...startupUrls, ""])}
                        >
                          +
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="be-circle-btn danger"
                          title="移除网址"
                          onClick={() => setStartupUrls(startupUrls.filter((_, i) => i !== idx))}
                        >
                          −
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {/* ==================== 3. 修改指纹参数 ==================== */}
          {shownKind === "fingerprint" && (
            <>
              <div className="be-selected-line">
                已选环境：<span className="be-count">{selectedIds.length}</span>
              </div>

              <div className="be-field-label">更新策略：</div>
              <div className="be-radio-stack">
                <label className="be-radio-row">
                  <input type="radio" name="be-fp-strategy" checked={fpStrategy === "params"} onChange={() => setFpStrategy("params")} />
                  <span>指定参数</span>
                </label>
                <label className="be-radio-row">
                  <input type="radio" name="be-fp-strategy" checked={fpStrategy === "random"} onChange={() => setFpStrategy("random")} />
                  <span>刷新指纹（随机）</span>
                </label>
              </div>

              {fpStrategy === "random" ? (
                <div className="be-warn-banner" style={{ marginTop: 10 }}>
                  <span>🎲</span>
                  <span>将为所有已选环境重新随机生成指纹种子、分辨率及硬件指纹参数（不修改账号、代理与 Cookie）。</span>
                </div>
              ) : (
                <>
                  <div className="be-fp-add-row">
                    <span className="be-field-label" style={{ margin: 0 }}>指纹参数：</span>
                    <div className="be-fp-add-wrap">
                      <button
                        type="button"
                        className="btn"
                        disabled={fpHasTz && fpHasLang}
                        onClick={() => setFpAddOpen((o) => !o)}
                      >
                        + 添加修改项
                      </button>
                      {fpAddOpen && (
                        <div className="be-fp-add-menu popover below-left">
                          <button
                            type="button"
                            className="pop-item"
                            disabled={fpHasTz}
                            onClick={() => { setFpHasTz(true); setFpAddOpen(false); }}
                          >
                            时区 {fpHasTz ? "（已添加）" : ""}
                          </button>
                          <button
                            type="button"
                            className="pop-item"
                            disabled={fpHasLang}
                            onClick={() => { setFpHasLang(true); setFpAddOpen(false); }}
                          >
                            语言 {fpHasLang ? "（已添加）" : ""}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {!fpHasTz && !fpHasLang && (
                    <div className="be-subhint" style={{ marginTop: 6 }}>
                      请点击上方「+ 添加修改项」选择要修改的参数（时区 / 语言）。
                    </div>
                  )}

                  {fpHasTz && (
                    <div className="be-param-card">
                      <div className="be-param-head">
                        <span>时区</span>
                        <button type="button" className="be-circle-btn" title="移除时区修改项" onClick={() => setFpHasTz(false)}>
                          −
                        </button>
                      </div>
                      <div className="be-seg-tabs">
                        <button type="button" className={fpTzMode === "ip" ? "active" : ""} onClick={() => setFpTzMode("ip")}>
                          匹配IP
                        </button>
                        <button type="button" className={fpTzMode === "custom" ? "active" : ""} onClick={() => setFpTzMode("custom")}>
                          自定义
                        </button>
                      </div>
                      {fpTzMode === "custom" ? (
                        <select className="be-select" value={fpTzValue} onChange={(e) => setFpTzValue(e.target.value)}>
                          {TIMEZONE_OPTIONS.map((tz) => (
                            <option key={tz.value} value={tz.value}>{tz.label}</option>
                          ))}
                        </select>
                      ) : (
                        <div className="be-param-note">将根据每个环境的代理出口 IP 自动匹配对应时区。</div>
                      )}
                    </div>
                  )}

                  {fpHasLang && (
                    <div className="be-param-card">
                      <div className="be-param-head">
                        <span>语言</span>
                        <button type="button" className="be-circle-btn" title="移除语言修改项" onClick={() => setFpHasLang(false)}>
                          −
                        </button>
                      </div>
                      <div className="be-seg-tabs">
                        <button type="button" className={fpLangMode === "ip" ? "active" : ""} onClick={() => setFpLangMode("ip")}>
                          匹配IP
                        </button>
                        <button type="button" className={fpLangMode === "custom" ? "active" : ""} onClick={() => setFpLangMode("custom")}>
                          自定义
                        </button>
                      </div>
                      {fpLangMode === "custom" ? (
                        <div className="be-lang-box">
                          <div className="be-lang-list">
                            {fpLangList.map((code, idx) => (
                              <div key={code} className="be-lang-item">
                                <span>
                                  {labelForLang(code)}
                                  {idx === 0 && <em className="be-primary-tag">首选</em>}
                                </span>
                                <span className="be-lang-actions">
                                  {idx > 0 && (
                                    <button
                                      type="button"
                                      className="be-text-btn"
                                      onClick={() => {
                                        const next = [code, ...fpLangList.filter((c) => c !== code)];
                                        setFpLangList(next);
                                      }}
                                    >
                                      设为首选
                                    </button>
                                  )}
                                  {fpLangList.length > 1 && (
                                    <button
                                      type="button"
                                      className="be-text-btn danger"
                                      onClick={() => setFpLangList(fpLangList.filter((c) => c !== code))}
                                    >
                                      移除
                                    </button>
                                  )}
                                </span>
                              </div>
                            ))}
                          </div>
                          <div className="be-lang-add-wrap">
                            <button type="button" className="be-link-btn" onClick={() => setFpLangAddOpen((o) => !o)}>
                              + 添加语言
                            </button>
                            {fpLangAddOpen && (
                              <select
                                className="be-select"
                                style={{ marginTop: 6 }}
                                defaultValue=""
                                onChange={(e) => {
                                  const v = e.target.value;
                                  if (v && !fpLangList.includes(v)) {
                                    setFpLangList([...fpLangList, v]);
                                  }
                                  setFpLangAddOpen(false);
                                }}
                              >
                                <option value="" disabled>选择要添加的语言…</option>
                                {LANGUAGE_OPTIONS.filter((o) => !fpLangList.includes(o.code)).map((o) => (
                                  <option key={o.code} value={o.code}>{o.label}</option>
                                ))}
                              </select>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="be-param-note">将根据每个环境的代理出口 IP 所在国家/时区自动匹配语言。</div>
                      )}
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {/* ==================== 4. 修改自定义名称 ==================== */}
          {shownKind === "custom_name" && (
            <>
              <div className="be-warn-banner">
                <span>⚠</span>
                <span>将覆盖原环境名称且无法恢复，请谨慎操作。</span>
              </div>

              <div className="be-field-label">修改范围</div>
              <div className="be-radio-stack">
                <label className="be-radio-row">
                  <input type="radio" name="be-name-scope" checked={nameScope === "selected"} onChange={() => setNameScope("selected")} />
                  <span>已选环境 <b className="be-count">{selectedIds.length}</b></span>
                </label>
                <label className="be-radio-row">
                  <input type="radio" name="be-name-scope" checked={nameScope === "all"} onChange={() => setNameScope("all")} />
                  <span>所有环境 <b className="be-count">{totalCount}</b></span>
                </label>
              </div>

              <div className="be-field-label">修改方式</div>
              <div className="be-radio-stack">
                <label className="be-radio-row">
                  <input type="radio" name="be-name-mode" checked={nameMode === "asc"} onChange={() => setNameMode("asc")} />
                  <span>递增</span>
                </label>
                <label className="be-radio-row">
                  <input type="radio" name="be-name-mode" checked={nameMode === "desc"} onChange={() => setNameMode("desc")} />
                  <span>递减</span>
                </label>
                <label className="be-radio-row">
                  <input type="radio" name="be-name-mode" checked={nameMode === "fixed"} onChange={() => setNameMode("fixed")} />
                  <span>固定值</span>
                </label>
                <label className="be-radio-row">
                  <input type="radio" name="be-name-mode" checked={nameMode === "random"} onChange={() => setNameMode("random")} />
                  <span>随机</span>
                </label>
              </div>

              {(nameMode === "asc" || nameMode === "desc") && (
                <div className="be-inline-fields">
                  <label className="be-fld">
                    <span>名称前缀（选填）</span>
                    <input className="be-input" value={namePrefix} placeholder="例如：环境-" onChange={(e) => setNamePrefix(e.target.value)} />
                  </label>
                  <label className="be-fld" style={{ maxWidth: 160 }}>
                    <span>起始序号</span>
                    <input className="be-input" type="number" value={nameStart} onChange={(e) => setNameStart(e.target.value)} />
                  </label>
                </div>
              )}

              {nameMode === "fixed" && (
                <label className="be-fld" style={{ marginTop: 10 }}>
                  <span>固定名称</span>
                  <input className="be-input" value={nameFixed} placeholder="输入统一环境名称" onChange={(e) => setNameFixed(e.target.value)} />
                </label>
              )}

              {nameMode === "random" && (
                <div className="be-inline-fields">
                  <label className="be-fld">
                    <span>名称前缀（选填）</span>
                    <input className="be-input" value={namePrefix} placeholder="例如：P-" onChange={(e) => setNamePrefix(e.target.value)} />
                  </label>
                  <label className="be-fld" style={{ maxWidth: 160 }}>
                    <span>随机字符长度</span>
                    <input className="be-input" type="number" min={4} max={16} value={nameRandLen} onChange={(e) => setNameRandLen(e.target.value)} />
                  </label>
                </div>
              )}

              <div className="be-preview-line">预览：{namePreview}</div>
            </>
          )}

          {/* ==================== 5. 修改访问控制 ==================== */}
          {shownKind === "access_control" && (
            <>
              <div className="be-selected-line">
                已选环境：<span className="be-count">{selectedIds.length}</span>
              </div>
              <div className="be-field-label">访问控制</div>
              <div className="be-switch-list">
                <label className="be-switch-row">
                  <input
                    type="checkbox"
                    className="be-switch-input"
                    checked={muteAudio}
                    onChange={(e) => setMuteAudio(e.target.checked)}
                  />
                  <span className="be-switch-track" aria-hidden="true" />
                  <span>禁止播放音频</span>
                </label>

                <label className="be-switch-row">
                  <input
                    type="checkbox"
                    className="be-switch-input"
                    checked={blockVideo}
                    onChange={(e) => setBlockVideo(e.target.checked)}
                  />
                  <span className="be-switch-track" aria-hidden="true" />
                  <span>禁止加载视频</span>
                </label>

                <div className="be-switch-row">
                  <label className="be-switch-label-inline">
                    <input
                      type="checkbox"
                      className="be-switch-input"
                      checked={blockImgEnabled}
                      onChange={(e) => setBlockImgEnabled(e.target.checked)}
                    />
                    <span className="be-switch-track" aria-hidden="true" />
                    <span>禁止加载超过</span>
                  </label>
                  <input
                    className="be-input be-kb-input"
                    type="number"
                    min={1}
                    max={100000}
                    value={blockImgKb}
                    onChange={(e) => setBlockImgKb(e.target.value)}
                  />
                  <span>KB 的图片</span>
                </div>
              </div>
            </>
          )}

          {/* ==================== 6. 修改操作系统 ==================== */}
          {shownKind === "os" && (
            <>
              <div className="be-warn-banner">
                <span>⚠</span>
                <span>修改操作系统指纹后，已打开的环境将在下次重启后生效。</span>
              </div>
              <div className="be-selected-line">
                已选环境：<span className="be-count">{selectedIds.length}</span>
              </div>
              <div className="be-field-label">操作系统</div>
              <div className="be-os-grid">
                <button
                  type="button"
                  className={`be-os-btn${targetOs === "windows" ? " active" : ""}`}
                  onClick={() => setTargetOs("windows")}
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
                    <path d="M3 5.5L10.5 4.4V11.5H3V5.5ZM11.5 4.25L21 3V11.5H11.5V4.25ZM3 12.5H10.5V19.6L3 18.5V12.5ZM11.5 12.5H21V21L11.5 19.75V12.5Z" />
                  </svg>
                  <span>Windows</span>
                </button>
                <button
                  type="button"
                  className={`be-os-btn${targetOs === "macos" ? " active" : ""}`}
                  onClick={() => setTargetOs("macos")}
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
                    <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 6.33c.64-.78 1.08-1.86.96-2.94-.93.04-2.06.62-2.72 1.4-.58.68-1.1 1.79-.96 2.84 1.04.08 2.09-.52 2.72-1.3z" />
                  </svg>
                  <span>macOS</span>
                </button>
                <button
                  type="button"
                  className={`be-os-btn${targetOs === "linux" ? " active" : ""}`}
                  onClick={() => setTargetOs("linux")}
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <rect x="3" y="4" width="18" height="14" rx="2.5" />
                    <path d="M8 20h8M12 18v2M7 9l3 2.5L7 14M12 14h4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>Linux</span>
                </button>
              </div>
            </>
          )}

          {/* ==================== 7. 修改窗口外观 ==================== */}
          {shownKind === "window_appearance" && (
            <>
              <div className="be-selected-line">
                已选环境：<span className="be-count">{selectedIds.length}</span>
              </div>
              <div className="be-warn-banner">
                <span>⚠</span>
                <span>窗口外观将在下次启动环境后生效；仅 Chromium 内核环境生效，Firefox 环境不受影响。</span>
              </div>
              <div className="be-field-label">窗口外观</div>
              <div className="be-radio-cards">
                <label className={`be-radio-card${windowAppearance === "system" ? " active" : ""}`}>
                  <input type="radio" name="be-window-appearance" checked={windowAppearance === "system"} onChange={() => setWindowAppearance("system")} />
                  <div>
                    <div className="be-card-title">跟随系统</div>
                    <div className="be-card-sub">跟随 Windows 系统的深色 / 浅色设置</div>
                  </div>
                </label>
                <label className={`be-radio-card${windowAppearance === "light" ? " active" : ""}`}>
                  <input type="radio" name="be-window-appearance" checked={windowAppearance === "light"} onChange={() => setWindowAppearance("light")} />
                  <div>
                    <div className="be-card-title">浅色</div>
                    <div className="be-card-sub">浏览器窗口始终使用浅色外观</div>
                  </div>
                </label>
                <label className={`be-radio-card${windowAppearance === "dark" ? " active" : ""}`}>
                  <input type="radio" name="be-window-appearance" checked={windowAppearance === "dark"} onChange={() => setWindowAppearance("dark")} />
                  <div>
                    <div className="be-card-title">深色</div>
                    <div className="be-card-sub">浏览器窗口始终使用深色外观</div>
                  </div>
                </label>
              </div>
            </>
          )}
        </div>

        <div className="modal-foot">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void submitAction()}>
            {busy ? "保存中…" : "确定"}
          </button>
        </div>
      </div>
    </div>
  );
}
