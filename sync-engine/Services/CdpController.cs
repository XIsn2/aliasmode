using System.Collections.Concurrent;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using MlioNixSync.Native;

namespace MlioNixSync.Services;

public record CdpTargetInfo(string Id, string Type, string Title, string Url, string WebSocketDebuggerUrl);

public record MasterHitElement(
    string Selector,
    double RelX,
    double RelY,
    double MasterLeft = 0,
    double MasterTop = 0,
    double MasterWidth = 0,
    double MasterHeight = 0,
    string ListSelector = "",
    string TextAnchor = "",
    string IframeSelector = "",
    string ChildUrlHint = "");

public enum CdpSurfaceKind
{
    MainTab,
    ExtensionPopup,
    SidePanel,
}

public sealed record ScrollCalibrationSnapshot(
    double WinX,
    double WinY,
    double? InnerLeft,
    double? InnerTop,
    double WinMaxX = 0,
    double WinMaxY = 0,
    double? InnerMaxLeft = null,
    double? InnerMaxTop = null);

/// <summary>Identifies a slave browser surface for the Win32 window-message input backend.</summary>
public readonly record struct InputSurfaceTarget(
    int Port,
    CdpSurfaceKind Kind,
    IntPtr OwnerHwnd,
    double CssViewportWidth,
    double CssViewportHeight);

/// <summary>
/// V5 Persistent Chrome DevTools Protocol Multiplexer:
/// 1. Tri-channel per-browser multiplexing:
///    - Main Tab (_connections)
///    - Extension Popup / Standalone Notification Window (_popupConnections)
///    - Docked Chromium Side Panel (_sidePanelConnections, e.g. OKX Wallet sidepanel.html)
/// 2. Full Out-of-Process Iframe (OOPIF) flattened session multiplexing (Target.setAutoAttach flatten=true)
///    for sandboxed security frames (e.g. OKX Wallet ses.html /unlock, /create-password, /import-with-seed-phrase-and-private-key).
/// 3. Cross-balance repeating list TextAnchor verification via pure C++ Blink Inspector DOM (ZERO Slave regular-webpage JS!).
/// </summary>
public class CdpController : IDisposable
{
    /// <summary>
    /// When set, user input (mouse, wheel, keyboard, text, paste) is injected through the
    /// MoreLogin-aligned Win32 window-message backend instead of CDP Input.*. Read-only
    /// CDP calls (layout metrics, DOM hit testing, tab management) keep working as before.
    /// </summary>
    public Win32InputBackend? Win32Backend { get; set; }

    private InputSurfaceTarget? TryGetInputSurface(PageConnection conn)
    {
        if (Win32Backend == null || conn.OwnerHwnd == IntPtr.Zero) return null;
        return new InputSurfaceTarget(conn.DebugPort, conn.SurfaceKind, conn.OwnerHwnd, conn.CssViewportWidth, conn.CssViewportHeight);
    }

    private const string MasterImeBindingName = "__amSyncMasterIme";

    private const string MasterImeIsolatedScript = @"(() => {
        if (window.__amImeBound) return;
        window.__amImeBound = true;
        const tsTag = e => (e && typeof e.timeStamp === 'number' && isFinite(e.timeStamp))
            ? '@' + Math.round(e.timeStamp * 10)
            : '';
        document.addEventListener('compositionend', e => {
            try { if (e && e.data) window.__amSyncMasterIme('C' + tsTag(e) + ':' + String(e.data)); } catch (_) {}
        }, true);
        document.addEventListener('input', e => {
            try {
                if (e && !e.isComposing && e.inputType === 'insertText' && e.data && e.data.charCodeAt(0) > 127)
                    window.__amSyncMasterIme('P' + tsTag(e) + ':' + String(e.data));
            } catch (_) {}
        }, true);
        document.addEventListener('change', e => {
            try {
                const t = e && e.target;
                if (t && t.tagName === 'SELECT') {
                    const rank = Array.from(t.options).slice(0, t.selectedIndex).filter(o => !o.disabled).length;
                    window.__amSyncMasterIme('S' + tsTag(e) + ':' + rank);
                }
            } catch (_) {}
        }, true);

        const cssEsc = s => (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/([^\w-])/g, '\\$1');
        const isStableId = id => {
            if (!id || typeof id !== 'string') return false;
            if (id.includes(':')) return false;
            if (/^(radix-|headlessui-|rc-|mui-|el-id-|okd-dialog-|okui-)/i.test(id)) return false;
            if (/[-_]\d+$/.test(id)) return false;
            return true;
        };
        const isUniqueTestId = tid => {
            if (!tid || typeof tid !== 'string' || tid.includes(':')) return false;
            if (/[-_]\d+$/.test(tid)) return false;
            try { return document.querySelectorAll('[data-testid=""' + cssEsc(tid) + '""]').length === 1; }
            catch (_) { return false; }
        };
        const firstStableClass = el => {
            if (!el || !el.classList || el.classList.length === 0) return '';
            for (const c of el.classList) {
                if (!c || c.length < 2 || c.length > 48 || c.includes(':')) continue;
                if (/(hover|focus|active|selected|checked|open|disabled|loading|enter|leave|anim|transition|^is-|^has-)/i.test(c)) continue;
                if (/^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(c)) return c;
            }
            return '';
        };
        const isUniqueClass = cls => {
            if (!cls) return false;
            try { return document.querySelectorAll('.' + cssEsc(cls)).length === 1; }
            catch (_) { return false; }
        };
        const isInsideRepeatingList = node => {
            let u = node;
            for (let k = 0; u && u.nodeType === 1 && u !== document.body && k < 5; k++, u = u.parentElement) {
                const p = u.parentElement;
                if (!p || p === document.body || p === document.documentElement) break;
                const sameTagCount = Array.from(p.children).filter(c => c.tagName === u.tagName).length;
                if (sameTagCount >= 3) return true;
                if (sameTagCount >= 2) {
                    const r = u.getAttribute('role') || '';
                    const cn = typeof u.className === 'string' ? u.className : '';
                    if (/^(tab|menuitem|option|listitem)$/.test(r) || /(__item|list-item|coin-item|token-item|menu-item)/i.test(cn))
                        return true;
                }
            }
            return false;
        };

        const buildSelInfo = el => {
            if (!el || el.nodeType !== 1 || el === document.body || el === document.documentElement)
                return { sel: '', listSel: '', inList: false, rowEl: null };
            if (isStableId(el.id))
                return { sel: '#' + cssEsc(el.id), listSel: '', inList: false, rowEl: null };

            const steps = [];
            let cur = el;
            let depth = 0;

            while (cur && cur.nodeType === 1 && cur !== document.body && steps.length < 12) {
                if (isStableId(cur.id)) {
                    const idSeg = '#' + cssEsc(cur.id);
                    steps.unshift({ exact: idSeg, base: idSeg, sibCount: 1, depth, isRoleItem: false, isPointer: false, elRef: cur });
                    break;
                }
                const climbedPastList = steps.some(s => s.sibCount >= 2) || !isInsideRepeatingList(cur);
                const tid = cur.getAttribute('data-testid');
                if (climbedPastList && isUniqueTestId(tid)) {
                    const tidSeg = '[data-testid=""' + cssEsc(tid) + '""]';
                    steps.unshift({ exact: tidSeg, base: tidSeg, sibCount: 1, depth, isRoleItem: false, isPointer: false, elRef: cur });
                    break;
                }
                const stCls = firstStableClass(cur);
                if (depth >= 1 && climbedPastList && isUniqueClass(stCls)) {
                    const clsSeg = cur.tagName.toLowerCase() + '.' + cssEsc(stCls);
                    steps.unshift({ exact: clsSeg, base: clsSeg, sibCount: 1, depth, isRoleItem: false, isPointer: false, elRef: cur });
                    break;
                }

                let baseSeg = cur.tagName.toLowerCase();
                const nm = cur.getAttribute('name');
                const role = cur.getAttribute('role');
                if (nm) baseSeg += '[name=""' + cssEsc(nm) + '""]';
                else if (tid && !tid.includes(':') && !/[-_]\d+$/.test(tid)) baseSeg += '[data-testid=""' + cssEsc(tid) + '""]';
                else if (role && /^(tab|menuitem|option|button|switch|checkbox|radio|listitem)$/.test(role))
                    baseSeg += '[role=""' + cssEsc(role) + '""]';
                else if (stCls)
                    baseSeg += '.' + cssEsc(stCls);

                let exactSeg = baseSeg;
                let sibCount = 1;
                const p = cur.parentElement;
                if (p) {
                    let matchingBase = 0;
                    try { matchingBase = Array.from(p.children).filter(c => c.matches(baseSeg)).length; }
                    catch (_) { matchingBase = 2; }
                    if (matchingBase > 1) {
                        const sameTag = Array.from(p.children).filter(c => c.tagName === cur.tagName);
                        exactSeg = baseSeg + ':nth-of-type(' + (sameTag.indexOf(cur) + 1) + ')';
                        sibCount = matchingBase;
                    }
                }

                const cs = window.getComputedStyle(cur);
                steps.unshift({
                    exact: exactSeg,
                    base: baseSeg,
                    sibCount,
                    depth,
                    isRoleItem: /^(tab|menuitem|option|listitem)$/.test(role || ''),
                    isPointer: !!(cs && cs.cursor === 'pointer'),
                    elRef: cur
                });
                cur = p;
                depth++;
            }

            let dropIdx = -1;
            let bestScore = -1;
            for (let i = 0; i < steps.length; i++) {
                const s = steps[i];
                if (s.sibCount <= 1 || s.depth > 5) continue;
                let score = 0;
                if (s.isRoleItem) score += 100;
                if (s.sibCount >= 3) score += 50;
                if (s.isPointer) score += 20;
                score += Math.min(s.sibCount, 20);
                if (score > bestScore) {
                    bestScore = score;
                    dropIdx = i;
                }
            }

            const sel = steps.map(s => s.exact).join(' > ');
            let listSel = '';
            let rowEl = null;
            if (dropIdx >= 0) {
                rowEl = steps[dropIdx].elRef;
                const rowListSel = steps.slice(0, dropIdx).map(s => s.exact).concat([steps[dropIdx].base]).join(' > ');
                const subSel = dropIdx < steps.length - 1 ? steps.slice(dropIdx + 1).map(s => s.exact).join(' > ') : '';
                listSel = subSel ? (rowListSel + '@@SUB@@' + subSel) : rowListSel;
            }
            return { sel, listSel, inList: dropIdx >= 0, rowEl };
        };

        const buildSel = el => buildSelInfo(el).sel;

        const extractTextAnchorFromNode = node => {
            if (!node) return '';
            const tag = node.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || node.isContentEditable) return '';
            const rawTxt = (node.innerText || node.textContent || '').trim();
            if (!rawTxt) return '';
            const tokens = rawTxt.split(/[\r\n\t]+/).map(s => s.trim()).filter(Boolean);
            for (const tk of tokens) {
                if (tk.length < 1 || tk.length > 24 || tk.includes('|') || tk.includes('...')) continue;
                if (!/[A-Za-z\u4e00-\u9fff]/.test(tk)) continue;
                if (/^0x[0-9a-fA-F]{2,}/i.test(tk)) continue;
                if (/^[$¥€£+\-~≈\d.,%\s]+$/.test(tk)) continue;
                return tk;
            }
            return '';
        };

        const extractTextAnchor = (el, rowEl, inList) => {
            if (!inList) return '';
            return extractTextAnchorFromNode(el) || (rowEl && rowEl !== el ? extractTextAnchorFromNode(rowEl) : '');
        };

        const isOversizedBox = node => {
            if (!node || node.nodeType !== 1) return true;
            const r = node.getBoundingClientRect();
            return r.width > window.innerWidth * 0.96 && r.height > window.innerHeight * 0.65;
        };

        const findInteractiveOrPointer = startEl => {
            if (!startEl || startEl.nodeType !== 1) return null;
            const std = startEl.closest('input,textarea,button,a,select,label,summary,[role=""button""],[role=""link""],[role=""textbox""],[role=""combobox""],[role=""searchbox""],[role=""tab""],[role=""menuitem""],[role=""option""],[role=""checkbox""],[role=""radio""],[role=""switch""],[onclick],[contenteditable=""true""]');
            if (std && !isOversizedBox(std)) return std;

            let cur = startEl;
            let best = null;
            for (let d = 0; cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && d < 10; d++, cur = cur.parentElement) {
                if (isOversizedBox(cur)) break;
                const cs = window.getComputedStyle(cur);
                if (cs && cs.cursor === 'pointer') {
                    best = cur;
                } else if (best) {
                    break;
                }
            }
            if (best) return best;

            // Support React/OKX data-testid controls & BEM list items (e.g. copy-address, settings-dropdown, networks-icon, icon-list, wallet-list__item)
            let tCur = startEl;
            for (let d = 0; tCur && tCur.nodeType === 1 && tCur !== document.body && d < 6; d++, tCur = tCur.parentElement) {
                const p = tCur.parentElement;
                if (p && p.getAttribute && /icon-list/i.test(p.getAttribute('data-testid') || '') && !isOversizedBox(tCur))
                    return tCur;
                const cn = typeof tCur.className === 'string' ? tCur.className : '';
                if ((tCur.hasAttribute('data-testid') || /(__item|list-item|coin-item|token-item|menu-item)/i.test(cn)) && !isOversizedBox(tCur)) {
                    const r = tCur.getBoundingClientRect();
                    if (r.width >= 8 && r.height >= 8 && !(r.width > window.innerWidth * 0.92 && r.height > 90))
                        return tCur;
                }
            }
            return null;
        };

        window.__amResolveHit = (cx, cy) => {
            try {
                let raw = document.elementFromPoint(cx, cy);
                if (!raw || raw === document.body || raw === document.documentElement) return '';
                if (raw.tagName === 'IFRAME') {
                    let subDoc = null;
                    try { subDoc = raw.contentDocument; } catch (_) {}
                    if (!subDoc) {
                        const fr = raw.getBoundingClientRect();
                        if (fr.width < 4 || fr.height < 4) return '';
                        const fSrc = raw.getAttribute('src') || raw.src || '';
                        const fSel = buildSel(raw);
                        return 'IFRAME|' + (cx - fr.left).toFixed(1) + '|' + (cy - fr.top).toFixed(1) + '|' + fr.left.toFixed(1) + '|' + fr.top.toFixed(1) + '|' + fSrc + '|' + fSel;
                    }
                    return '';
                }
                let el = findInteractiveOrPointer(raw);
                if (!el) return '';
                const r = el.getBoundingClientRect();
                if (r.width < 4 || r.height < 4) return '';
                if (r.width > window.innerWidth * 0.96 && r.height > window.innerHeight * 0.92) return '';
                const info = buildSelInfo(el);
                if (!info.sel) return '';
                const anchor = extractTextAnchor(el, info.rowEl, info.inList);
                const rx = Math.max(0.05, Math.min(0.95, (cx - r.left) / r.width));
                const ry = Math.max(0.05, Math.min(0.95, (cy - r.top) / r.height));
                return 'HIT|' + rx.toFixed(4) + '|' + ry.toFixed(4) + '|' + r.left.toFixed(1) + '|' + r.top.toFixed(1) + '|' + r.width.toFixed(1) + '|' + r.height.toFixed(1) + '|' + info.sel + '|' + info.listSel + '|' + anchor;
            } catch (_) { return ''; }
        };

        window.__amActiveInputSel = () => {
            try {
                const a = document.activeElement;
                if (!a || a === document.body || a === document.documentElement) return '';
                if (a.tagName === 'IFRAME') {
                    let subDoc = null;
                    try { subDoc = a.contentDocument; } catch (_) {}
                    if (!subDoc) {
                        const fSrc = a.getAttribute('src') || a.src || '';
                        return 'IFRAME|' + fSrc + '|' + buildSel(a);
                    }
                    return '';
                }
                if (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable) return buildSel(a);
                return '';
            } catch (_) { return ''; }
        };
    })();";

    private record HoverHitCacheEntry(
        string Selector,
        double Left,
        double Top,
        double Width,
        double Height,
        string ListSelector,
        string TextAnchor,
        string IframeSelector,
        string ChildUrlHint,
        long Tick);

    private record SlaveBoxCacheEntry(double Left, double Top, double Width, double Height, long Tick);

    private sealed record PendingJsDialogDecision(bool Accept, string? PromptText, long ExpireTick);

    private class ChildTargetSession
    {
        public string SessionId { get; init; } = "";
        public string TargetId { get; init; } = "";
        public string Type { get; set; } = "";
        public string Url { get; set; } = "";
        public int MasterIsolatedCtxId { get; set; }
        public int CachedDomRootNodeId { get; set; }
        public bool MasterImeAttached { get; set; }
        public volatile bool HasOpenJsDialog;
        public ConcurrentDictionary<string, SlaveBoxCacheEntry> CachedElementBoxes { get; } = new(StringComparer.Ordinal);
    }

    private class PageConnection : IDisposable
    {
        public int DebugPort { get; init; }
        public CdpSurfaceKind SurfaceKind { get; init; }
        /// <summary>Top-level slave window that owns this surface (main window for MainTab/SidePanel, popup window for ExtensionPopup).</summary>
        public IntPtr OwnerHwnd { get; set; }
        public bool IsMasterConnection { get; set; }
        public bool IsPopupConnection => SurfaceKind == CdpSurfaceKind.ExtensionPopup;
        public bool IsSidePanelConnection => SurfaceKind == CdpSurfaceKind.SidePanel;
        public string TargetId { get; set; } = "";
        public string TargetUrl { get; set; } = "";
        public string AttachedTitle { get; set; } = "";
        public string LastObservedRawWindowTitle { get; set; } = "";
        public string WsUrl { get; set; } = "";
        public ClientWebSocket Socket { get; set; } = new();
        public SemaphoreSlim SendLock { get; } = new(1, 1);
        public ConcurrentDictionary<int, TaskCompletionSource<JsonElement>> Pending { get; } = new();
        public ConcurrentDictionary<string, ChildTargetSession> ChildSessions { get; } = new(StringComparer.Ordinal);
        public volatile string? ActiveChildSessionId;
        public int NextId;
        public int ConsecutiveTimeouts;
        public string MainFrameId { get; set; } = "";
        public int MasterMainIsolatedCtxId { get; set; }
        public object ImeDedupeLock { get; } = new();
        public string LastImeEventKey { get; set; } = "";
        public long LastImeEventTick { get; set; }
        public int CachedDomRootNodeId { get; set; }
        public double CssViewportWidth { get; set; } = 1280;
        public double CssViewportHeight { get; set; } = 800;
        public int LastClientWidth { get; set; }
        public int LastClientHeight { get; set; }
        public DateTime LastMetricsAt { get; set; } = DateTime.MinValue;
        public volatile bool NeedsActiveTabCheck;
        public long TargetCreatedTick;
        public bool MasterImeAttached { get; set; }
        public bool AutoAttachEnabled { get; set; }
        public bool HasSyncedInitialAutoFocus { get; set; }
        public long LastOopifFocusProbeTick { get; set; }
        public string LastSyncedFocusKey { get; set; } = "";
        public (double X, double Y)? LastResolvedPressCoords { get; set; }
        public (double X, double Y, long Tick)? LastDispatchedMousePos { get; set; }
        public HoverHitCacheEntry? LastHoverHitCache { get; set; }
        public (double X, double Y, long Tick) LastEmptyHoverProbe { get; set; }
        public int HoverResolveBusy;
        public volatile bool HasOpenJsDialog;
        public PendingJsDialogDecision? PendingJsDialogResolution;
        public ConcurrentDictionary<string, SlaveBoxCacheEntry> CachedElementBoxes { get; } = new(StringComparer.Ordinal);
        public CancellationTokenSource Cts { get; } = new();

        public void InvalidateDomBoxCache()
        {
            CachedElementBoxes.Clear();
            foreach (var cs in ChildSessions.Values)
                cs.CachedElementBoxes.Clear();
            LastHoverHitCache = null;
        }

        public void Dispose()
        {
            try { Cts.Cancel(); } catch { }
            try { Socket.Dispose(); } catch { }
            SendLock.Dispose();
            Cts.Dispose();
        }
    }

    private readonly HttpClient _http;
    private readonly ConcurrentDictionary<int, PageConnection> _connections = new();
    private readonly ConcurrentDictionary<int, SemaphoreSlim> _connectLocks = new();
    private readonly ConcurrentDictionary<int, PageConnection> _popupConnections = new();
    private readonly ConcurrentDictionary<int, SemaphoreSlim> _popupConnectLocks = new();
    private readonly ConcurrentDictionary<int, PageConnection> _sidePanelConnections = new();
    private readonly ConcurrentDictionary<int, SemaphoreSlim> _sidePanelConnectLocks = new();
    private readonly ConcurrentDictionary<int, (IntPtr Hwnd, CdpTargetInfo Target, long Tick)> _masterPopupTargetCache = new();
    private readonly ConcurrentDictionary<int, (CdpTargetInfo Target, long Tick)> _masterSidePanelTargetCache = new();
    private readonly ConcurrentDictionary<string, long> _slavePopupOpenCooldown = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, long> _slaveSidePanelOpenCooldown = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, byte> _announcedMasterExtTargetIds = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<int, int> _bgMetricsRefreshBusy = new();
    private readonly ConcurrentDictionary<int, int> _portHoverProbeBusy = new();
    private readonly ConcurrentDictionary<int, List<string>> _visualTabOrder = new();
    private int _watchedMasterPort;

    private static readonly Regex BrowserSuffixRegex = new(@"\s-\s(?:Chromium|Google Chrome|MlioNix|mlio|MlioNix)\s*$", RegexOptions.Compiled | RegexOptions.IgnoreCase);
    private static readonly Regex MlioNixPrefixRegex = new(@"^.+?\s·\s#\d+\s—\s?", RegexOptions.Compiled);
    private static readonly Regex ShortLabelPrefixRegex = new(@"^(?:#?\d+|P-\d+)\s—\s?", RegexOptions.Compiled | RegexOptions.IgnoreCase);
    private static readonly Regex PopupNoPrefixRegex = new(@"^\s*[A-Za-z0-9_#-]{1,24}\s*\|\s*", RegexOptions.Compiled);
    private static readonly Regex HtmlScriptStyleRegex = new(@"<(script|style)\b[^>]*>.*?</\1>", RegexOptions.Compiled | RegexOptions.IgnoreCase | RegexOptions.Singleline);
    private static readonly Regex HtmlTagRegex = new(@"<[^>]+>", RegexOptions.Compiled);

    public event Action<string>? MasterImeCommitted;
    public event Action<string, CdpTargetInfo?>? MasterPopupImeCommitted;
    public event Action<string, CdpTargetInfo?>? MasterSidePanelImeCommitted;
    public event Action<CdpTargetInfo>? MasterExtensionTargetOpened;
    public event Action<CdpTargetInfo>? MasterSidePanelTargetOpened;
    public event Action<CdpSurfaceKind, string, string?>? MasterJsDialogOpening;
    public event Action<CdpSurfaceKind, bool, string?, string?>? MasterJsDialogClosed;
    public event Action<CdpSurfaceKind>? MasterJsDialogReset;

    public CdpController()
    {
        _http = new HttpClient(new SocketsHttpHandler { UseProxy = false })
        {
            Timeout = TimeSpan.FromSeconds(3),
        };
    }

    public static string ExtractCleanTabTitleFromWindowTitle(string rawWinTitle)
    {
        if (string.IsNullOrWhiteSpace(rawWinTitle)) return string.Empty;
        string s = BrowserSuffixRegex.Replace(rawWinTitle.Trim(), "");
        if (MlioNixPrefixRegex.IsMatch(s))
        {
            s = MlioNixPrefixRegex.Replace(s, "");
        }
        else if (ShortLabelPrefixRegex.IsMatch(s))
        {
            s = ShortLabelPrefixRegex.Replace(s, "");
        }
        else if (PopupNoPrefixRegex.IsMatch(s))
        {
            s = PopupNoPrefixRegex.Replace(s, "");
        }
        return s.Trim();
    }

    public static bool TryParseChromeExtensionUrl(string? url, out string extId, out string relPathWithQuery, out string cleanRelPath)
    {
        extId = "";
        relPathWithQuery = "";
        cleanRelPath = "";
        if (string.IsNullOrWhiteSpace(url) || !url.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase))
            return false;

        string rest = url["chrome-extension://".Length..];
        int slash = rest.IndexOf('/');
        if (slash <= 0)
        {
            extId = rest;
            return true;
        }

        extId = rest[..slash];
        relPathWithQuery = rest[(slash + 1)..];
        int qOrHash = relPathWithQuery.IndexOfAny(new[] { '?', '#' });
        cleanRelPath = qOrHash >= 0 ? relPathWithQuery[..qOrHash] : relPathWithQuery;
        return !string.IsNullOrEmpty(extId);
    }

    public static bool IsTopChromeInternalUrl(string? url)
    {
        if (string.IsNullOrWhiteSpace(url)) return false;
        return url.StartsWith("devtools://", StringComparison.OrdinalIgnoreCase) ||
               url.StartsWith("chrome://omnibox", StringComparison.OrdinalIgnoreCase) ||
               url.Contains(".top-chrome", StringComparison.OrdinalIgnoreCase);
    }

    public static bool IsOffscreenOrSandboxUrl(string? url)
    {
        if (!TryParseChromeExtensionUrl(url, out _, out _, out string cleanPath))
            return false;
        return cleanPath.Contains("offscreen", StringComparison.OrdinalIgnoreCase) ||
               cleanPath.EndsWith("sandbox.html", StringComparison.OrdinalIgnoreCase) ||
               cleanPath.EndsWith("background.html", StringComparison.OrdinalIgnoreCase);
    }

    public static bool IsSidePanelTargetUrl(string? url)
    {
        if (string.IsNullOrWhiteSpace(url)) return false;
        if (TryParseChromeExtensionUrl(url, out _, out string relWithQuery, out string cleanPath))
        {
            return cleanPath.Contains("sidepanel", StringComparison.OrdinalIgnoreCase) ||
                   cleanPath.Contains("side_panel", StringComparison.OrdinalIgnoreCase) ||
                   cleanPath.Contains("side-panel", StringComparison.OrdinalIgnoreCase) ||
                   cleanPath.Contains("sidebar", StringComparison.OrdinalIgnoreCase) ||
                   relWithQuery.Contains("sidepanel", StringComparison.OrdinalIgnoreCase);
        }
        return url.Contains("side-panel.top-chrome", StringComparison.OrdinalIgnoreCase) ||
               url.Contains("read-later.top-chrome", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsLikelyExtensionPopupUrl(string? url)
    {
        if (!TryParseChromeExtensionUrl(url, out _, out _, out string cleanPath))
            return false;
        return cleanPath.Contains("popup", StringComparison.OrdinalIgnoreCase) ||
               cleanPath.Contains("notify", StringComparison.OrdinalIgnoreCase) ||
               cleanPath.Contains("notification", StringComparison.OrdinalIgnoreCase) ||
               cleanPath.Contains("confirm", StringComparison.OrdinalIgnoreCase) ||
               cleanPath.Contains("approval", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsAuxiliaryNonTabTargetUrl(string? url)
        => IsTopChromeInternalUrl(url) ||
           IsOffscreenOrSandboxUrl(url) ||
           IsSidePanelTargetUrl(url) ||
           IsLikelyExtensionPopupUrl(url);

    public void InvalidateAllMetrics(IEnumerable<(int Port, IntPtr Hwnd)>? targets = null)
    {
        foreach (var dict in new[] { _connections, _popupConnections, _sidePanelConnections })
        {
            foreach (var kv in dict)
            {
                kv.Value.LastClientWidth = 0;
                kv.Value.LastClientHeight = 0;
                kv.Value.LastMetricsAt = DateTime.MinValue;
                kv.Value.InvalidateDomBoxCache();
            }
        }

        var hwndSnapshot = targets?.ToDictionary(t => t.Port, t => t.Hwnd);

        _ = Task.Run(async () =>
        {
            await Task.Delay(65);
            if (hwndSnapshot != null && hwndSnapshot.Count > 0)
            {
                await Task.WhenAll(hwndSnapshot.Select(kv => EnsureActivePageConnectionAsync(kv.Key, kv.Value)));
            }
            else
            {
                foreach (var kv in _connections)
                {
                    if (kv.Value.Socket.State == WebSocketState.Open)
                        await RefreshViewportMetricsAsync(kv.Value);
                }
            }

            foreach (var dict in new[] { _sidePanelConnections, _popupConnections })
            {
                foreach (var kv in dict)
                {
                    if (kv.Value.Socket.State == WebSocketState.Open)
                        await RefreshViewportMetricsAsync(kv.Value);
                }
            }
        });
    }

    public void PruneClosedPorts(IEnumerable<int> activePorts)
    {
        var live = new HashSet<int>(activePorts);
        foreach (var port in _connections.Keys.ToList())
        {
            if (!live.Contains(port) && _connections.TryRemove(port, out var dead))
                dead.Dispose();
        }
        foreach (var port in _popupConnections.Keys.ToList())
        {
            if (!live.Contains(port) && _popupConnections.TryRemove(port, out var deadPop))
                deadPop.Dispose();
        }
        foreach (var port in _sidePanelConnections.Keys.ToList())
        {
            if (!live.Contains(port) && _sidePanelConnections.TryRemove(port, out var deadSp))
                deadSp.Dispose();
        }
        foreach (var port in _visualTabOrder.Keys.ToList())
        {
            if (!live.Contains(port))
                _visualTabOrder.TryRemove(port, out _);
        }
        foreach (var port in _masterPopupTargetCache.Keys.ToList())
        {
            if (!live.Contains(port))
                _masterPopupTargetCache.TryRemove(port, out _);
        }
        foreach (var port in _masterSidePanelTargetCache.Keys.ToList())
        {
            if (!live.Contains(port))
                _masterSidePanelTargetCache.TryRemove(port, out _);
        }
        foreach (var port in _portHoverProbeBusy.Keys.ToList())
        {
            if (!live.Contains(port))
                _portHoverProbeBusy.TryRemove(port, out _);
        }
        foreach (var port in _bgMetricsRefreshBusy.Keys.ToList())
        {
            if (!live.Contains(port))
                _bgMetricsRefreshBusy.TryRemove(port, out _);
        }
        PruneSemaphoreLocks(_connectLocks, live);
        PruneSemaphoreLocks(_popupConnectLocks, live);
        PruneSemaphoreLocks(_sidePanelConnectLocks, live);
        if (live.Count == 0)
        {
            _slavePopupOpenCooldown.Clear();
            _slaveSidePanelOpenCooldown.Clear();
            _announcedMasterExtTargetIds.Clear();
        }
        else
        {
            long cutoff = Environment.TickCount64 - 60_000;
            foreach (var kv in _slavePopupOpenCooldown.ToArray())
            {
                if (kv.Value < cutoff)
                    _slavePopupOpenCooldown.TryRemove(kv.Key, out _);
            }
            foreach (var kv in _slaveSidePanelOpenCooldown.ToArray())
            {
                if (kv.Value < cutoff)
                    _slaveSidePanelOpenCooldown.TryRemove(kv.Key, out _);
            }
            if (_announcedMasterExtTargetIds.Count > 512)
                _announcedMasterExtTargetIds.Clear();
        }
    }

    private static void PruneSemaphoreLocks(ConcurrentDictionary<int, SemaphoreSlim> map, HashSet<int> live)
    {
        foreach (var port in map.Keys.ToList())
        {
            if (live.Contains(port)) continue;
            if (map.TryGetValue(port, out var sem) && sem.Wait(0))
            {
                if (map.TryRemove(port, out var removed))
                {
                    if (ReferenceEquals(removed, sem))
                        sem.Dispose();
                    else
                        sem.Release();
                }
                else
                {
                    sem.Release();
                }
            }
        }
    }

    public (double CssWidth, double CssHeight) GetCachedViewportCssSize(int debugPort, IntPtr hwnd = default)
    {
        if (_connections.TryGetValue(debugPort, out var conn) && conn.CssViewportWidth > 50 && conn.CssViewportHeight > 50)
        {
            if (hwnd != IntPtr.Zero && Win32.GetClientRect(hwnd, out var rc) && rc.Width > 50 && rc.Height > 50)
            {
                if (conn.LastClientWidth <= 0 || Math.Abs(rc.Width - conn.LastClientWidth) > 4 || Math.Abs(rc.Height - conn.LastClientHeight) > 4)
                {
                    TriggerBackgroundMetricsRefresh(debugPort, hwnd);
                    return (0, 0);
                }
            }
            return (conn.CssViewportWidth, conn.CssViewportHeight);
        }

        if (debugPort > 0)
            TriggerBackgroundMetricsRefresh(debugPort, hwnd);
        return (0, 0);
    }

    public (double CssWidth, double CssHeight) GetCachedPopupViewportCssSize(int debugPort, IntPtr popupHwnd = default)
    {
        if (_popupConnections.TryGetValue(debugPort, out var conn) &&
            conn.Socket.State == WebSocketState.Open &&
            conn.CssViewportWidth > 30 && conn.CssViewportHeight > 30)
        {
            if (popupHwnd != IntPtr.Zero && conn.LastClientWidth > 0 && Win32.GetClientRect(popupHwnd, out var rc) &&
                (Math.Abs(rc.Width - conn.LastClientWidth) > 6 || Math.Abs(rc.Height - conn.LastClientHeight) > 6))
            {
                return (0, 0);
            }
            return (conn.CssViewportWidth, conn.CssViewportHeight);
        }
        return (0, 0);
    }

    public (double CssWidth, double CssHeight) GetCachedSidePanelViewportCssSize(int debugPort)
    {
        if (_sidePanelConnections.TryGetValue(debugPort, out var conn) &&
            conn.Socket.State == WebSocketState.Open &&
            conn.CssViewportWidth > 30 && conn.CssViewportHeight > 30)
        {
            return (conn.CssViewportWidth, conn.CssViewportHeight);
        }
        return (0, 0);
    }

    private void TriggerBackgroundMetricsRefresh(int debugPort, IntPtr hwnd)
    {
        _bgMetricsRefreshBusy.GetOrAdd(debugPort, 0);
        if (!_bgMetricsRefreshBusy.TryUpdate(debugPort, 1, 0))
            return;

        _ = Task.Run(async () =>
        {
            try
            {
                await EnsureActivePageConnectionAsync(debugPort, hwnd);
            }
            finally
            {
                _bgMetricsRefreshBusy[debugPort] = 0;
            }
        });
    }

    /// <summary>
    /// Computes the true physical-pixels-per-CSS-pixel scale for the given surface, honoring MlioNix's
    /// --force-device-scale-factor (which frequently differs from Win32 GetDpiForWindow!).
    /// </summary>
    public double GetEffectiveRenderScale(int debugPort, CdpSurfaceKind kind, Win32.RECT physRect, IntPtr fallbackHwnd)
    {
        var dict = kind switch
        {
            CdpSurfaceKind.ExtensionPopup => _popupConnections,
            CdpSurfaceKind.SidePanel => _sidePanelConnections,
            _ => _connections,
        };

        if (dict.TryGetValue(debugPort, out var conn) && conn.Socket.State == WebSocketState.Open)
        {
            if (conn.CssViewportHeight > 30 && physRect.Height > 30)
            {
                double sy = physRect.Height / conn.CssViewportHeight;
                if (sy is >= 0.5 and <= 4.0) return sy;
            }
            if (conn.CssViewportWidth > 30 && physRect.Width > 30)
            {
                double sx = physRect.Width / conn.CssViewportWidth;
                if (sx is >= 0.5 and <= 4.0) return sx;
            }
        }

        return fallbackHwnd != IntPtr.Zero ? Math.Max(1.0, Win32.GetDpiForWindow(fallbackHwnd) / 96.0) : 1.0;
    }

    public double GetContentPhysicalWidth(int debugPort, IntPtr hwnd, int fallbackVpWidth, int fallbackVpHeight = 0)
    {
        if (_connections.TryGetValue(debugPort, out var conn) && conn.CssViewportWidth > 50 && hwnd != IntPtr.Zero)
        {
            double renderScale = (conn.CssViewportHeight > 50 && fallbackVpHeight > 50 && (fallbackVpHeight / conn.CssViewportHeight) is >= 0.5 and <= 4.0)
                ? (fallbackVpHeight / conn.CssViewportHeight)
                : Math.Max(1.0, Win32.GetDpiForWindow(hwnd) / 96.0);
            double contentPhys = conn.CssViewportWidth * renderScale;
            if (contentPhys > 50 && fallbackVpWidth - contentPhys is >= 4 and <= 40)
                return contentPhys;
        }
        return fallbackVpWidth;
    }

    public void MarkPortNeedsTabRefresh(int debugPort)
    {
        if (_connections.TryGetValue(debugPort, out var conn))
        {
            conn.NeedsActiveTabCheck = true;
            conn.InvalidateDomBoxCache();
        }
    }

    /// <summary>
    /// Clears any stuck :hover highlight on a surface (both parent document and any attached OOPIFs)
    /// when the user's cursor transitions to a different surface!
    /// </summary>
    public async Task ClearSurfaceHoverAsync(int port, CdpSurfaceKind kind)
    {
        var dict = kind switch
        {
            CdpSurfaceKind.ExtensionPopup => _popupConnections,
            CdpSurfaceKind.SidePanel => _sidePanelConnections,
            _ => _connections,
        };

        if (dict.TryGetValue(port, out var conn) && conn.Socket.State == WebSocketState.Open)
        {
            conn.LastHoverHitCache = null;
            conn.LastDispatchedMousePos = null;
            var leavePayload = new
            {
                type = "mouseMoved",
                x = -5,
                y = -5,
                button = "none",
                buttons = 0,
                clickCount = 0,
                modifiers = 0,
                pointerType = "mouse",
            };
            await SendFireAndForgetAsync(conn, "Input.dispatchMouseEvent", leavePayload);
            foreach (var cs in conn.ChildSessions.Values)
            {
                if (cs.Type == "iframe")
                    await SendFireAndForgetAsync(conn, "Input.dispatchMouseEvent", leavePayload, cs.SessionId);
            }
        }
    }

    public async Task EnsureMasterImeListenerAsync(int masterDebugPort, IntPtr masterHwnd = default)
    {
        _watchedMasterPort = masterDebugPort;
        if (masterDebugPort <= 0) return;
        var conn = await EnsureActivePageConnectionAsync(masterDebugPort, masterHwnd);
        if (conn == null) return;
        conn.IsMasterConnection = true;
        if (!conn.MasterImeAttached)
            await AttachMasterImeToConnectionAsync(conn);
    }

    private static async Task EnableFlattenedAutoAttachAsync(PageConnection conn)
    {
        if (conn.AutoAttachEnabled) return;
        conn.AutoAttachEnabled = true;
        await SendCommandAsync(conn, "Target.setAutoAttach", new
        {
            autoAttach = true,
            waitForDebuggerOnStart = false,
            flatten = true,
            filter = new object[]
            {
                new { type = "service_worker", exclude = true },
                new { type = "shared_worker", exclude = true },
                new { },
            },
        }, 500);
    }

    private static async Task AttachMasterImeToConnectionAsync(PageConnection conn)
    {
        if (conn.MasterImeAttached) return;
        conn.MasterImeAttached = true;
        conn.IsMasterConnection = true;
        await EnableFlattenedAutoAttachAsync(conn);
        await SendCommandAsync(conn, "Page.enable");
        await SendCommandAsync(conn, "Runtime.enable");
        await SendCommandAsync(conn, "Runtime.addBinding", new { name = MasterImeBindingName, executionContextName = "am_ime_world" });
        await SendCommandAsync(conn, "Page.addScriptToEvaluateOnNewDocument", new { source = MasterImeIsolatedScript, worldName = "am_ime_world" });

        var tree = await SendCommandAsync(conn, "Page.getFrameTree");
        if (tree is { ValueKind: JsonValueKind.Object } tEl &&
            tEl.TryGetProperty("frameTree", out var ft))
        {
            await AttachIsolatedWorldRecursiveAsync(conn, ft, isMainFrame: true, sessionId: null);
        }

        foreach (var child in conn.ChildSessions.Values.ToList())
        {
            if (child.Type == "iframe" && !child.MasterImeAttached)
                await InitializeMasterChildSessionAsync(conn, child);
        }
    }

    private static async Task InitializeMasterChildSessionAsync(PageConnection conn, ChildTargetSession child)
    {
        if (child.MasterImeAttached) return;
        child.MasterImeAttached = true;
        string sid = child.SessionId;
        await SendCommandAsync(conn, "Page.enable", null, 500, sid);
        await SendCommandAsync(conn, "Runtime.enable", null, 500, sid);
        await SendCommandAsync(conn, "Runtime.addBinding", new { name = MasterImeBindingName, executionContextName = "am_ime_world" }, 500, sid);
        await SendCommandAsync(conn, "Page.addScriptToEvaluateOnNewDocument", new { source = MasterImeIsolatedScript, worldName = "am_ime_world" }, 500, sid);

        var tree = await SendCommandAsync(conn, "Page.getFrameTree", null, 500, sid);
        if (tree is { ValueKind: JsonValueKind.Object } tEl &&
            tEl.TryGetProperty("frameTree", out var ft) &&
            ft.TryGetProperty("frame", out var fr) &&
            fr.TryGetProperty("id", out var fidEl))
        {
            string frameId = fidEl.GetString() ?? "";
            if (!string.IsNullOrEmpty(frameId))
            {
                int ctxId = await AttachIsolatedWorldSingleFrameAsync(conn, frameId, sid);
                if (ctxId > 0)
                    child.MasterIsolatedCtxId = ctxId;
            }
        }
    }

    private static async Task InitializeSlaveChildSessionAsync(PageConnection conn, ChildTargetSession child)
    {
        string sid = child.SessionId;
        await SendCommandAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, 400, sid);
        await SendFireAndForgetAsync(conn, "Page.enable", new { }, sid);
    }

    private static async Task AttachIsolatedWorldRecursiveAsync(PageConnection conn, JsonElement frameTreeNode, bool isMainFrame, string? sessionId)
    {
        if (frameTreeNode.TryGetProperty("frame", out var fr) &&
            fr.TryGetProperty("id", out var fidEl))
        {
            string frameId = fidEl.GetString() ?? "";
            if (!string.IsNullOrEmpty(frameId))
            {
                if (isMainFrame && sessionId == null)
                    conn.MainFrameId = frameId;
                int ctxId = await AttachIsolatedWorldSingleFrameAsync(conn, frameId, sessionId);
                if (isMainFrame && sessionId == null && ctxId > 0)
                    conn.MasterMainIsolatedCtxId = ctxId;
            }
        }

        if (frameTreeNode.TryGetProperty("childFrames", out var children) &&
            children.ValueKind == JsonValueKind.Array)
        {
            foreach (var child in children.EnumerateArray())
            {
                await AttachIsolatedWorldRecursiveAsync(conn, child, isMainFrame: false, sessionId);
            }
        }
    }

    private static async Task<int> AttachIsolatedWorldSingleFrameAsync(PageConnection conn, string frameId, string? sessionId = null)
    {
        var world = await SendCommandAsync(conn, "Page.createIsolatedWorld", new { frameId, worldName = "am_ime_world", grantUniveralAccess = false }, 500, sessionId);
        if (world is { ValueKind: JsonValueKind.Object } wEl &&
            wEl.TryGetProperty("executionContextId", out var ctxEl) &&
            ctxEl.TryGetInt32(out int ctxId))
        {
            await SendCommandAsync(conn, "Runtime.addBinding", new { name = MasterImeBindingName, executionContextId = ctxId }, 400, sessionId);
            await SendCommandAsync(conn, "Runtime.evaluate", new { expression = MasterImeIsolatedScript, contextId = ctxId }, 400, sessionId);
            return ctxId;
        }
        return 0;
    }

    // ==================== SMART DOM ELEMENT ANCHORING (CLICK + HOVER + OOPIF + TEXT ANCHOR) ====================

    public async Task<MasterHitElement?> ResolveMasterHitElementAsync(
        int masterPort,
        IntPtr masterHwnd,
        double masterCssX,
        double masterCssY,
        bool isHover = false)
    {
        if (isHover)
        {
            _portHoverProbeBusy.GetOrAdd(masterPort, 0);
            if (!_portHoverProbeBusy.TryUpdate(masterPort, 1, 0))
                return null;
        }

        try
        {
            var conn = await EnsureActivePageConnectionAsync(masterPort, masterHwnd, refreshActiveTab: false, isHoverProbe: isHover);
            if (conn == null) return null;
            return await ResolveHitOnMasterConnectionAsync(conn, masterCssX, masterCssY, isHover);
        }
        finally
        {
            if (isHover)
                _portHoverProbeBusy[masterPort] = 0;
        }
    }

    public async Task<MasterHitElement?> ResolveMasterPopupHitElementAsync(
        int masterPort,
        IntPtr masterMainHwnd,
        IntPtr masterPopupHwnd,
        CdpTargetInfo masterPopupTarget,
        double masterCssX,
        double masterCssY,
        bool isHover = false)
    {
        var conn = await EnsurePopupConnectionToTargetAsync(masterPort, masterPopupTarget, masterPopupHwnd, isMaster: true);
        if (conn == null) return null;
        return await ResolveHitOnMasterConnectionAsync(conn, masterCssX, masterCssY, isHover);
    }

    public async Task<MasterHitElement?> ResolveMasterSidePanelHitElementAsync(
        int masterPort,
        CdpTargetInfo masterSidePanelTarget,
        double masterCssX,
        double masterCssY,
        bool isHover = false)
    {
        var conn = await EnsureSidePanelConnectionToTargetAsync(masterPort, masterSidePanelTarget, isMaster: true);
        if (conn == null) return null;
        return await ResolveHitOnMasterConnectionAsync(conn, masterCssX, masterCssY, isHover);
    }

    private static ChildTargetSession? MatchChildIframeSession(PageConnection conn, string iframeUrlOrHint)
    {
        var iframes = conn.ChildSessions.Values
            .Where(c => string.Equals(c.Type, "iframe", StringComparison.Ordinal) &&
                        !c.Url.EndsWith("/sandbox.html", StringComparison.OrdinalIgnoreCase) &&
                        !c.Url.EndsWith("/ses-sandbox.html", StringComparison.OrdinalIgnoreCase))
            .ToList();
        if (iframes.Count == 0) return null;

        string hintPath = ExtractCleanPathHint(iframeUrlOrHint);
        if (!string.IsNullOrEmpty(hintPath))
        {
            var exact = iframes.FirstOrDefault(c =>
                string.Equals(ExtractCleanPathHint(c.Url), hintPath, StringComparison.OrdinalIgnoreCase) ||
                c.Url.Contains(hintPath, StringComparison.OrdinalIgnoreCase));
            if (exact != null) return exact;
        }

        return iframes[0];
    }

    private static string ExtractCleanPathHint(string? rawUrl)
    {
        if (string.IsNullOrWhiteSpace(rawUrl)) return "";
        if (TryParseChromeExtensionUrl(rawUrl, out _, out _, out string extClean))
            return extClean;
        string s = rawUrl.Trim();
        int q = s.IndexOfAny(new[] { '?', '#' });
        if (q >= 0) s = s[..q];
        int slash = s.LastIndexOf('/');
        return slash >= 0 && slash + 1 < s.Length ? s[(slash + 1)..] : s;
    }

    private static async Task<MasterHitElement?> ResolveHitOnMasterConnectionAsync(
        PageConnection conn,
        double masterCssX,
        double masterCssY,
        bool isHover)
    {
        long now = Environment.TickCount64;

        // Fast 0-nanosecond hit-box cache during smooth mouse hover!
        if (isHover)
        {
            if (conn.LastHoverHitCache is { } cached &&
                now - cached.Tick <= 240 &&
                cached.Width >= 4 && cached.Height >= 4 &&
                masterCssX >= cached.Left + 1 && masterCssX <= cached.Left + cached.Width - 1 &&
                masterCssY >= cached.Top + 1 && masterCssY <= cached.Top + cached.Height - 1)
            {
                double rx = Math.Clamp((masterCssX - cached.Left) / cached.Width, 0.05, 0.95);
                double ry = Math.Clamp((masterCssY - cached.Top) / cached.Height, 0.05, 0.95);
                return new MasterHitElement(
                    cached.Selector, rx, ry,
                    cached.Left, cached.Top, cached.Width, cached.Height,
                    cached.ListSelector, cached.TextAnchor, cached.IframeSelector, cached.ChildUrlHint);
            }

            var emptyProbe = conn.LastEmptyHoverProbe;
            if (now - emptyProbe.Tick <= 42 &&
                Math.Abs(masterCssX - emptyProbe.X) < 8 &&
                Math.Abs(masterCssY - emptyProbe.Y) < 8)
            {
                return null;
            }

            if (Interlocked.CompareExchange(ref conn.HoverResolveBusy, 1, 0) != 0)
                return null;
        }

        try
        {
            if (!conn.MasterImeAttached)
                await AttachMasterImeToConnectionAsync(conn);

            if (conn.MasterMainIsolatedCtxId <= 0)
            {
                var tree = await SendCommandAsync(conn, "Page.getFrameTree", null, 350);
                if (tree is { ValueKind: JsonValueKind.Object } tEl &&
                    tEl.TryGetProperty("frameTree", out var ft))
                {
                    await AttachIsolatedWorldRecursiveAsync(conn, ft, isMainFrame: true, sessionId: null);
                }
            }

            if (conn.MasterMainIsolatedCtxId <= 0) return null;

            string expr = $"window.__amResolveHit ? window.__amResolveHit({masterCssX.ToString("0.0", CultureInfo.InvariantCulture)}, {masterCssY.ToString("0.0", CultureInfo.InvariantCulture)}) : ''";
            var (raw, ctxLost) = await EvalStringInContextDetailedAsync(conn, expr, conn.MasterMainIsolatedCtxId, null, isHover ? 180 : 350);
            if (ctxLost)
            {
                // Cross-origin navigation / redirect destroyed the cached isolated world — rebuild and retry once!
                conn.MasterMainIsolatedCtxId = 0;
                conn.LastHoverHitCache = null;
                var tree = await SendCommandAsync(conn, "Page.getFrameTree", null, 350);
                if (tree is { ValueKind: JsonValueKind.Object } tEl &&
                    tEl.TryGetProperty("frameTree", out var ft))
                {
                    await AttachIsolatedWorldRecursiveAsync(conn, ft, isMainFrame: true, sessionId: null);
                }
                if (conn.MasterMainIsolatedCtxId > 0)
                {
                    (raw, _) = await EvalStringInContextDetailedAsync(conn, expr, conn.MasterMainIsolatedCtxId, null, isHover ? 180 : 350);
                }
            }

            if (raw.StartsWith("HIT|", StringComparison.Ordinal))
            {
                var hit = ParseHitPayload(raw, 0, 0, "", "");
                if (hit != null)
                {
                    if (!isHover) conn.ActiveChildSessionId = null;
                    conn.LastHoverHitCache = new HoverHitCacheEntry(
                        hit.Selector, hit.MasterLeft, hit.MasterTop, hit.MasterWidth, hit.MasterHeight,
                        hit.ListSelector, hit.TextAnchor, "", "", Environment.TickCount64);
                    return hit;
                }
            }
            else if (raw.StartsWith("IFRAME|", StringComparison.Ordinal))
            {
                // Hop seamlessly into the sandboxed / cross-origin OOPIF (e.g. OKX ses.html)!
                var ifParts = raw.Split('|', 7);
                if (ifParts.Length == 7 &&
                    double.TryParse(ifParts[1], NumberStyles.Float, CultureInfo.InvariantCulture, out double innerX) &&
                    double.TryParse(ifParts[2], NumberStyles.Float, CultureInfo.InvariantCulture, out double innerY) &&
                    double.TryParse(ifParts[3], NumberStyles.Float, CultureInfo.InvariantCulture, out double ifLeft) &&
                    double.TryParse(ifParts[4], NumberStyles.Float, CultureInfo.InvariantCulture, out double ifTop))
                {
                    string iframeSrc = ifParts[5];
                    string iframeSel = ifParts[6];
                    var childSess = MatchChildIframeSession(conn, iframeSrc);
                    if (childSess != null)
                    {
                        if (!childSess.MasterImeAttached || childSess.MasterIsolatedCtxId <= 0)
                            await InitializeMasterChildSessionAsync(conn, childSess);

                        if (childSess.MasterIsolatedCtxId > 0)
                        {
                            string childExpr = $"window.__amResolveHit ? window.__amResolveHit({innerX.ToString("0.0", CultureInfo.InvariantCulture)}, {innerY.ToString("0.0", CultureInfo.InvariantCulture)}) : ''";
                            var (childRaw, childCtxLost) = await EvalStringInContextDetailedAsync(conn, childExpr, childSess.MasterIsolatedCtxId, childSess.SessionId, isHover ? 180 : 350);
                            if (childCtxLost)
                            {
                                childSess.MasterImeAttached = false;
                                childSess.MasterIsolatedCtxId = 0;
                                await InitializeMasterChildSessionAsync(conn, childSess);
                                if (childSess.MasterIsolatedCtxId > 0)
                                    (childRaw, _) = await EvalStringInContextDetailedAsync(conn, childExpr, childSess.MasterIsolatedCtxId, childSess.SessionId, isHover ? 180 : 350);
                            }
                            if (childRaw.StartsWith("HIT|", StringComparison.Ordinal))
                            {
                                string urlHint = ExtractCleanPathHint(!string.IsNullOrEmpty(iframeSrc) ? iframeSrc : childSess.Url);
                                var childHit = ParseHitPayload(childRaw, ifLeft, ifTop, iframeSel, urlHint);
                                if (childHit != null)
                                {
                                    if (!isHover) conn.ActiveChildSessionId = childSess.SessionId;
                                    conn.LastHoverHitCache = new HoverHitCacheEntry(
                                        childHit.Selector, childHit.MasterLeft, childHit.MasterTop, childHit.MasterWidth, childHit.MasterHeight,
                                        childHit.ListSelector, childHit.TextAnchor, iframeSel, urlHint, Environment.TickCount64);
                                    return childHit;
                                }
                            }
                        }
                    }
                }
            }

            if (isHover)
            {
                conn.LastHoverHitCache = null;
                conn.LastEmptyHoverProbe = (masterCssX, masterCssY, Environment.TickCount64);
            }
            return null;
        }
        finally
        {
            if (isHover)
                Interlocked.Exchange(ref conn.HoverResolveBusy, 0);
        }
    }

    private static MasterHitElement? ParseHitPayload(
        string raw,
        double offsetLeft,
        double offsetTop,
        string iframeSel,
        string childUrlHint)
    {
        var parts = raw.Split('|', 10);
        if (parts.Length >= 8 &&
            double.TryParse(parts[1], NumberStyles.Float, CultureInfo.InvariantCulture, out double rx) &&
            double.TryParse(parts[2], NumberStyles.Float, CultureInfo.InvariantCulture, out double ry) &&
            double.TryParse(parts[3], NumberStyles.Float, CultureInfo.InvariantCulture, out double mLeft) &&
            double.TryParse(parts[4], NumberStyles.Float, CultureInfo.InvariantCulture, out double mTop) &&
            double.TryParse(parts[5], NumberStyles.Float, CultureInfo.InvariantCulture, out double mWidth) &&
            double.TryParse(parts[6], NumberStyles.Float, CultureInfo.InvariantCulture, out double mHeight) &&
            !string.IsNullOrWhiteSpace(parts[7]))
        {
            string selector = parts[7];
            string listSel = parts.Length >= 9 ? parts[8] : "";
            string textAnchor = parts.Length >= 10 ? parts[9] : "";
            return new MasterHitElement(
                selector, rx, ry,
                offsetLeft + mLeft, offsetTop + mTop, mWidth, mHeight,
                listSel, textAnchor, iframeSel, childUrlHint);
        }
        return null;
    }

    private static async Task<string> EvalStringInContextAsync(PageConnection conn, string expression, int contextId, string? sessionId, int timeoutMs)
    {
        var (val, _) = await EvalStringInContextDetailedAsync(conn, expression, contextId, sessionId, timeoutMs);
        return val;
    }

    private static async Task<(string Value, bool ContextLost)> EvalStringInContextDetailedAsync(PageConnection conn, string expression, int contextId, string? sessionId, int timeoutMs)
    {
        var res = await SendCommandAsync(conn, "Runtime.evaluate", new
        {
            expression,
            contextId,
            returnByValue = true,
        }, timeoutMs, sessionId);

        if (res is { ValueKind: JsonValueKind.Object } rEl)
        {
            if (rEl.TryGetProperty("result", out var inner) &&
                inner.TryGetProperty("value", out var valEl) &&
                valEl.ValueKind == JsonValueKind.String)
            {
                return (valEl.GetString() ?? "", false);
            }
            return ("", false);
        }
        return ("", true);
    }

    /// <summary>
    /// Resolves a MasterHitElement on a Slave connection using 100% C++ Blink Inspector DOM domain
    /// (supporting parent DOM, OOPIF child sessions like ses.html, AND cross-balance TextAnchor list matching with ZERO Slave JS!).
    /// </summary>
    private static async Task<(double X, double Y)?> TryResolveSlaveElementCoordsCdpDomAsync(
        PageConnection conn,
        MasterHitElement hit,
        bool allowScrollIntoView)
    {
        bool isOopifHit = !string.IsNullOrEmpty(hit.ChildUrlHint);
        ChildTargetSession? slaveChild = null;
        double iframeOffsetLeft = 0;
        double iframeOffsetTop = 0;

        if (isOopifHit)
        {
            slaveChild = MatchChildIframeSession(conn, hit.ChildUrlHint);
            if (slaveChild == null && allowScrollIntoView)
            {
                for (int w = 0; w < 4 && slaveChild == null; w++)
                {
                    await Task.Delay(35);
                    slaveChild = MatchChildIframeSession(conn, hit.ChildUrlHint);
                }
            }
            if (slaveChild == null) return null;

            if (allowScrollIntoView)
                conn.ActiveChildSessionId = slaveChild.SessionId;

            if (!string.IsNullOrEmpty(hit.IframeSelector))
            {
                var ifBox = await TryGetElementBoxCdpDomAsync(conn, null, conn.CachedElementBoxes, hit.IframeSelector, "", "", false);
                if (ifBox is { } ib)
                {
                    iframeOffsetLeft = ib.Left;
                    iframeOffsetTop = ib.Top;
                }
            }
        }
        else if (allowScrollIntoView)
        {
            conn.ActiveChildSessionId = null;
        }

        string? sessionId = slaveChild?.SessionId;
        var boxCache = slaveChild != null ? slaveChild.CachedElementBoxes : conn.CachedElementBoxes;

        var elemBox = await TryGetElementBoxCdpDomAsync(
            conn,
            sessionId,
            boxCache,
            hit.Selector,
            hit.ListSelector,
            hit.TextAnchor,
            allowScrollIntoView,
            slaveChild);

        if (elemBox is { } eb)
        {
            double tx = iframeOffsetLeft + eb.Left + hit.RelX * eb.Width;
            double ty = iframeOffsetTop + eb.Top + hit.RelY * eb.Height;
            if (tx >= 0 && ty >= 0 && tx <= conn.CssViewportWidth + 24 && ty <= conn.CssViewportHeight + 24)
                return (tx, ty);
        }

        return null;
    }

    private static async Task<SlaveBoxCacheEntry?> TryGetElementBoxCdpDomAsync(
        PageConnection conn,
        string? sessionId,
        ConcurrentDictionary<string, SlaveBoxCacheEntry> boxCache,
        string selector,
        string listSelector,
        string textAnchor,
        bool allowScrollIntoView,
        ChildTargetSession? childSess = null)
    {
        if (string.IsNullOrWhiteSpace(selector)) return null;
        string cacheKey = string.IsNullOrEmpty(textAnchor) ? selector : $"{selector}@@{textAnchor}";
        long now = Environment.TickCount64;

        if (!allowScrollIntoView &&
            boxCache.TryGetValue(cacheKey, out var cachedBox) &&
            now - cachedBox.Tick <= 320)
        {
            return cachedBox;
        }

        try
        {
            int rootNodeId = childSess != null ? childSess.CachedDomRootNodeId : conn.CachedDomRootNodeId;
            if (rootNodeId <= 0)
            {
                rootNodeId = await FetchDomRootNodeIdAsync(conn, sessionId, childSess);
                if (rootNodeId <= 0) return null;
            }

            int targetNodeId = await QueryDomSelectorNodeIdAsync(conn, rootNodeId, selector, sessionId);

            // Cross-balance / dynamic list TextAnchor verification (e.g. P-1 has 7 tokens with ETH at row 6 vs P-2 has 4 tokens with ETH at row 4!)
            if (!string.IsNullOrEmpty(textAnchor) && !string.IsNullOrEmpty(listSelector))
            {
                int sepIdx = listSelector.IndexOf("@@SUB@@", StringComparison.Ordinal);
                string rowListSel = sepIdx >= 0 ? listSelector[..sepIdx] : listSelector;
                string subSel = sepIdx >= 0 ? listSelector[(sepIdx + 7)..] : "";

                bool primaryMatchesAnchor = string.IsNullOrEmpty(subSel) &&
                                            targetNodeId > 0 &&
                                            await NodeHtmlMatchesTextAnchorAsync(conn, targetNodeId, textAnchor, sessionId);
                if (!primaryMatchesAnchor)
                {
                    int matchedRow = await FindSiblingNodeByTextAnchorAsync(conn, rootNodeId, rowListSel, textAnchor, sessionId);
                    if (matchedRow <= 0)
                    {
                        rootNodeId = await FetchDomRootNodeIdAsync(conn, sessionId, childSess);
                        if (rootNodeId > 0)
                            matchedRow = await FindSiblingNodeByTextAnchorAsync(conn, rootNodeId, rowListSel, textAnchor, sessionId);
                    }
                    if (matchedRow > 0)
                    {
                        if (!string.IsNullOrEmpty(subSel))
                        {
                            int subNode = await QueryDomSelectorNodeIdAsync(conn, matchedRow, ":scope > " + subSel, sessionId);
                            targetNodeId = subNode > 0 ? subNode : matchedRow;
                        }
                        else
                        {
                            targetNodeId = matchedRow;
                        }
                    }
                }
            }
            else if (targetNodeId <= 0)
            {
                rootNodeId = await FetchDomRootNodeIdAsync(conn, sessionId, childSess);
                if (rootNodeId <= 0) return null;
                targetNodeId = await QueryDomSelectorNodeIdAsync(conn, rootNodeId, selector, sessionId);
            }

            if (targetNodeId <= 0) return null;

            if (allowScrollIntoView)
            {
                await SendCommandAsync(conn, "DOM.scrollIntoViewIfNeeded", new { nodeId = targetNodeId }, 280, sessionId);
            }

            var boxRes = await SendCommandAsync(conn, "DOM.getBoxModel", new { nodeId = targetNodeId }, 280, sessionId);
            if (boxRes is { ValueKind: JsonValueKind.Object } bEl &&
                bEl.TryGetProperty("model", out var modelEl) &&
                modelEl.TryGetProperty("border", out var quadEl) &&
                quadEl.ValueKind == JsonValueKind.Array &&
                quadEl.GetArrayLength() >= 8)
            {
                double x0 = quadEl[0].GetDouble();
                double y0 = quadEl[1].GetDouble();
                double x2 = quadEl[4].GetDouble();
                double y2 = quadEl[5].GetDouble();
                double left = Math.Min(x0, x2);
                double top = Math.Min(y0, y2);
                double width = Math.Abs(x2 - x0);
                double height = Math.Abs(y2 - y0);
                if (width >= 2 && height >= 2)
                {
                    var entry = new SlaveBoxCacheEntry(left, top, width, height, Environment.TickCount64);
                    boxCache[cacheKey] = entry;
                    return entry;
                }
            }
        }
        catch { }
        return null;
    }

    private static async Task<bool> NodeHtmlMatchesTextAnchorAsync(PageConnection conn, int nodeId, string textAnchor, string? sessionId)
    {
        var htmlRes = await SendCommandAsync(conn, "DOM.getOuterHTML", new { nodeId }, 220, sessionId);
        if (htmlRes is not { ValueKind: JsonValueKind.Object } hEl ||
            !hEl.TryGetProperty("outerHTML", out var sEl) ||
            sEl.ValueKind != JsonValueKind.String)
        {
            return false;
        }

        string html = sEl.GetString() ?? "";
        var tokens = ExtractVisibleTokensFromHtml(html);
        return tokens.Any(t => string.Equals(t, textAnchor, StringComparison.OrdinalIgnoreCase));
    }

    private static async Task<int> FindSiblingNodeByTextAnchorAsync(
        PageConnection conn,
        int rootNodeId,
        string listSelector,
        string textAnchor,
        string? sessionId)
    {
        var allRes = await SendCommandAsync(conn, "DOM.querySelectorAll", new { nodeId = rootNodeId, selector = listSelector }, 250, sessionId);
        if (allRes is not { ValueKind: JsonValueKind.Object } aEl ||
            !aEl.TryGetProperty("nodeIds", out var arrEl) ||
            arrEl.ValueKind != JsonValueKind.Array)
        {
            return 0;
        }

        int fallbackContainsId = 0;
        int checkedCount = 0;
        foreach (var item in arrEl.EnumerateArray())
        {
            if (++checkedCount > 32) break;
            if (!item.TryGetInt32(out int nid) || nid <= 0) continue;

            var htmlRes = await SendCommandAsync(conn, "DOM.getOuterHTML", new { nodeId = nid }, 200, sessionId);
            if (htmlRes is not { ValueKind: JsonValueKind.Object } hEl ||
                !hEl.TryGetProperty("outerHTML", out var sEl) ||
                sEl.ValueKind != JsonValueKind.String)
            {
                continue;
            }

            var tokens = ExtractVisibleTokensFromHtml(sEl.GetString() ?? "");
            if (tokens.Count == 0) continue;

            if (string.Equals(tokens[0], textAnchor, StringComparison.OrdinalIgnoreCase))
                return nid;

            if (fallbackContainsId == 0 && tokens.Any(t => string.Equals(t, textAnchor, StringComparison.OrdinalIgnoreCase)))
                fallbackContainsId = nid;
        }

        return fallbackContainsId;
    }

    private static List<string> ExtractVisibleTokensFromHtml(string html)
    {
        var result = new List<string>();
        if (string.IsNullOrEmpty(html)) return result;
        string noScript = HtmlScriptStyleRegex.Replace(html, " ");
        string text = WebUtility.HtmlDecode(HtmlTagRegex.Replace(noScript, "\n"));
        foreach (string raw in text.Split(new[] { '\r', '\n', '\t' }, StringSplitOptions.RemoveEmptyEntries))
        {
            string tk = raw.Trim();
            if (tk.Length is < 1 or > 32 || tk.Contains("...", StringComparison.Ordinal)) continue;
            if (tk.StartsWith("0x", StringComparison.OrdinalIgnoreCase) && tk.Length > 4) continue;
            result.Add(tk);
        }
        return result;
    }

    private static async Task<int> FetchDomRootNodeIdAsync(PageConnection conn, string? sessionId = null, ChildTargetSession? childSess = null)
    {
        var docRes = await SendCommandAsync(conn, "DOM.getDocument", new { depth = 0 }, 280, sessionId);
        if (docRes is { ValueKind: JsonValueKind.Object } dEl &&
            dEl.TryGetProperty("root", out var rootEl) &&
            rootEl.TryGetProperty("nodeId", out var rootIdEl) &&
            rootIdEl.TryGetInt32(out int rootNodeId) && rootNodeId > 0)
        {
            if (childSess != null) childSess.CachedDomRootNodeId = rootNodeId;
            else conn.CachedDomRootNodeId = rootNodeId;
            return rootNodeId;
        }
        return 0;
    }

    private static async Task<int> QueryDomSelectorNodeIdAsync(PageConnection conn, int rootNodeId, string selector, string? sessionId = null)
    {
        var qRes = await SendCommandAsync(conn, "DOM.querySelector", new { nodeId = rootNodeId, selector }, 250, sessionId);
        if (qRes is { ValueKind: JsonValueKind.Object } qEl &&
            qEl.TryGetProperty("nodeId", out var targetIdEl) &&
            targetIdEl.TryGetInt32(out int targetNodeId) && targetNodeId > 0)
        {
            return targetNodeId;
        }
        return 0;
    }

    // ==================== TARGET DISCOVERY, EXTENSION POPUPS & SIDE PANELS ====================

    public async Task<List<CdpTargetInfo>> GetAllTargetsAsync(int debugPort, CancellationToken ct = default)
    {
        var list = new List<CdpTargetInfo>();
        if (debugPort <= 0) return list;
        try
        {
            string json = await _http.GetStringAsync($"http://127.0.0.1:{debugPort}/json/list", ct);
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Array) return list;
            foreach (var el in doc.RootElement.EnumerateArray())
            {
                string type = el.TryGetProperty("type", out var t) ? t.GetString() ?? "" : "";
                string url = el.TryGetProperty("url", out var u) ? u.GetString() ?? "" : "";
                if (url.StartsWith("devtools://", StringComparison.OrdinalIgnoreCase) ||
                    url.StartsWith("chrome://omnibox", StringComparison.OrdinalIgnoreCase))
                    continue;

                string id = el.TryGetProperty("id", out var idEl) ? idEl.GetString() ?? "" : "";
                string title = el.TryGetProperty("title", out var ti) ? ti.GetString() ?? "" : "";
                string ws = el.TryGetProperty("webSocketDebuggerUrl", out var w) ? w.GetString() ?? "" : "";
                if (string.IsNullOrEmpty(ws) && !string.IsNullOrEmpty(id))
                    ws = $"ws://127.0.0.1:{debugPort}/devtools/page/{id}";

                if (!string.IsNullOrEmpty(id) && !string.IsNullOrEmpty(ws))
                    list.Add(new CdpTargetInfo(id, type, title, url, ws));
            }
        }
        catch { }
        return list;
    }

    public async Task<List<CdpTargetInfo>> GetPageTargetsAsync(int debugPort, CancellationToken ct = default)
    {
        var all = await GetAllTargetsAsync(debugPort, ct);
        var pages = all.Where(t => string.Equals(t.Type, "page", StringComparison.Ordinal) &&
                                   !IsTopChromeInternalUrl(t.Url) &&
                                   !IsOffscreenOrSandboxUrl(t.Url) &&
                                   !IsSidePanelTargetUrl(t.Url))
                       .ToList();
        SyncVisualTabOrder(debugPort, pages.Where(t => !IsLikelyExtensionPopupUrl(t.Url)).ToList());
        return pages;
    }

    // -------------------- SIDE PANEL TARGET RESOLUTION & MULTIPLEXING --------------------

    public bool TryGetCachedMasterSidePanelTarget(int masterPort, out CdpTargetInfo? target)
    {
        target = null;
        if (_sidePanelConnections.TryGetValue(masterPort, out var mSpConn) && mSpConn.Socket.State != WebSocketState.Open)
        {
            _masterSidePanelTargetCache.TryRemove(masterPort, out _);
            return false;
        }
        if (_masterSidePanelTargetCache.TryGetValue(masterPort, out var entry) &&
            Environment.TickCount64 - entry.Tick <= 500)
        {
            target = entry.Target;
            return true;
        }
        return false;
    }

    public async Task<CdpTargetInfo?> ResolveMasterSidePanelTargetAsync(int masterPort, IntPtr masterMainHwnd = default)
    {
        if (masterPort <= 0) return null;
        if (TryGetCachedMasterSidePanelTarget(masterPort, out var cached) && cached != null)
            return cached;

        var all = await GetAllTargetsAsync(masterPort);
        string? mainActiveId = _connections.TryGetValue(masterPort, out var mainConn) ? mainConn.TargetId : null;

        // Priority 1: Explicit sidepanel URL (e.g. OKX chrome-extension://<id>/sidepanel.html#/)
        var picked = all.FirstOrDefault(t =>
            t.Id != mainActiveId &&
            t.Type is "page" or "other" &&
            IsSidePanelTargetUrl(t.Url));

        // Priority 2: Any non-main-tab, non-offscreen chrome-extension:// page when Master physically has a visible SidePanel
        if (picked == null && masterMainHwnd != IntPtr.Zero)
        {
            IntPtr rwh = IntPtr.Zero;
            if (WindowTracker.TryGetMainWindowSurfaces(masterMainHwnd, 0, ref rwh, 0, out var surf) && surf.HasSidePanel)
            {
                string? activePopId = _popupConnections.TryGetValue(masterPort, out var pConn) ? pConn.TargetId : null;
                picked = all.FirstOrDefault(t =>
                    t.Id != mainActiveId &&
                    t.Id != activePopId &&
                    t.Type == "page" &&
                    t.Url.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase) &&
                    !IsOffscreenOrSandboxUrl(t.Url));
            }
        }

        if (picked != null)
            _masterSidePanelTargetCache[masterPort] = (picked, Environment.TickCount64);

        return picked;
    }

    private CdpTargetInfo? FindMatchingSidePanelTargetOnSlave(List<CdpTargetInfo> slaveAllTargets, int slavePort, CdpTargetInfo masterSidePanelTarget, string? excludeHelperId = null)
    {
        string? slaveMainId = _connections.TryGetValue(slavePort, out var mConn) ? mConn.TargetId : null;
        var candidates = slaveAllTargets.Where(t =>
            t.Id != slaveMainId &&
            t.Id != excludeHelperId &&
            t.Type is "page" or "other" &&
            !IsOffscreenOrSandboxUrl(t.Url) &&
            !IsTopChromeInternalUrl(t.Url)).ToList();

        if (candidates.Count == 0) return null;

        if (TryParseChromeExtensionUrl(masterSidePanelTarget.Url, out string mExtId, out _, out string mCleanPath))
        {
            var exact = candidates.FirstOrDefault(t =>
                TryParseChromeExtensionUrl(t.Url, out string sExtId, out _, out string sCleanPath) &&
                string.Equals(sExtId, mExtId, StringComparison.OrdinalIgnoreCase) &&
                (string.Equals(sCleanPath, mCleanPath, StringComparison.OrdinalIgnoreCase) || IsSidePanelTargetUrl(t.Url)));
            if (exact != null) return exact;

            var samePathDiffId = candidates.FirstOrDefault(t =>
                TryParseChromeExtensionUrl(t.Url, out _, out _, out string sCleanPath) &&
                (string.Equals(sCleanPath, mCleanPath, StringComparison.OrdinalIgnoreCase) || IsSidePanelTargetUrl(t.Url)));
            if (samePathDiffId != null) return samePathDiffId;
        }

        return candidates.FirstOrDefault(t => IsSidePanelTargetUrl(t.Url));
    }

    /// <summary>
    /// Automatically opens the matching Extension Side Panel inside an unfocused Slave browser window
    /// without stealing Master's foreground focus or switching Slave's active tab!
    /// Uses a transient background target to chrome-extension://&lt;extId&gt;/manifest.json with userGesture=true -> chrome.sidePanel.open({ windowId }).
    /// </summary>
    public async Task<CdpTargetInfo?> EnsureSidePanelOpenOnSlaveAsync(
        int slavePort,
        uint slavePid,
        IntPtr slaveMainHwnd,
        CdpTargetInfo masterSidePanelTarget)
    {
        if (slavePort <= 0) return null;

        var all = await GetAllTargetsAsync(slavePort);
        var existing = FindMatchingSidePanelTargetOnSlave(all, slavePort, masterSidePanelTarget);
        if (existing != null)
        {
            // Confirm Slave physically has the Side Panel docked open (not just a lingering hidden target)
            if (slaveMainHwnd == IntPtr.Zero) return existing;
            IntPtr rwh = IntPtr.Zero;
            if (WindowTracker.TryGetMainWindowSurfaces(slaveMainHwnd, slavePid, ref rwh, 0, out var surf) && surf.HasSidePanel)
                return existing;
        }

        if (!TryParseChromeExtensionUrl(masterSidePanelTarget.Url, out string masterExtId, out _, out string cleanRelPath))
            return existing;

        string cooldownKey = $"{slavePort}:sp:{cleanRelPath}";
        long now = Environment.TickCount64;
        if (_slaveSidePanelOpenCooldown.TryGetValue(cooldownKey, out long lastAttempt) && now - lastAttempt < 450)
            return existing;
        _slaveSidePanelOpenCooldown[cooldownKey] = now;

        // Resolve extension ID on Slave (same ID for Web Store extensions like OKX; fallback to Slave's service_worker for unpacked extensions)
        string? slaveExtId = all
            .Select(t => TryParseChromeExtensionUrl(t.Url, out string id, out _, out _) ? id : "")
            .FirstOrDefault(id => string.Equals(id, masterExtId, StringComparison.OrdinalIgnoreCase));

        if (string.IsNullOrEmpty(slaveExtId))
        {
            var sw = all.FirstOrDefault(t => t.Type == "service_worker" && t.Url.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase));
            if (sw != null && TryParseChromeExtensionUrl(sw.Url, out string wid, out _, out _))
                slaveExtId = wid;
        }
        slaveExtId ??= masterExtId;
        if (string.IsNullOrEmpty(slaveExtId)) return existing;

        string? helperTargetId = null;
        try
        {
            var mainConn = await EnsureActivePageConnectionAsync(slavePort, slaveMainHwnd);
            if (mainConn != null)
            {
                var createRes = await SendCommandAsync(mainConn, "Target.createTarget", new
                {
                    url = $"chrome-extension://{slaveExtId}/manifest.json",
                    background = true,
                }, 800);

                if (createRes is { ValueKind: JsonValueKind.Object } cEl &&
                    cEl.TryGetProperty("targetId", out var tidEl))
                {
                    helperTargetId = tidEl.GetString();
                }
            }

            if (string.IsNullOrEmpty(helperTargetId))
            {
                using var req = new HttpRequestMessage(HttpMethod.Put, $"http://127.0.0.1:{slavePort}/json/new?chrome-extension://{slaveExtId}/manifest.json");
                using var resp = await _http.SendAsync(req);
                if (resp.IsSuccessStatusCode)
                {
                    using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync());
                    if (doc.RootElement.TryGetProperty("id", out var idEl))
                        helperTargetId = idEl.GetString();
                }
            }

            if (!string.IsNullOrEmpty(helperTargetId))
            {
                string helperWs = $"ws://127.0.0.1:{slavePort}/devtools/page/{helperTargetId}";
                string outcome = await InvokeSidePanelOpenOnHelperAsync(helperWs, 1800);
                try { await _http.GetStringAsync($"http://127.0.0.1:{slavePort}/json/close/{helperTargetId}"); } catch { }
                helperTargetId = null;

                if (outcome == "SP_OK")
                {
                    for (int w = 0; w < 16; w++)
                    {
                        await Task.Delay(50);
                        var after = await GetAllTargetsAsync(slavePort);
                        var opened = FindMatchingSidePanelTargetOnSlave(after, slavePort, masterSidePanelTarget);
                        if (opened != null) return opened;
                    }
                }
            }
        }
        catch { }
        finally
        {
            if (!string.IsNullOrEmpty(helperTargetId))
            {
                try { await _http.GetStringAsync($"http://127.0.0.1:{slavePort}/json/close/{helperTargetId}"); } catch { }
            }
        }

        return existing;
    }

    public async Task<bool> ProbeMainPageHasFocusAsync(int masterPort, IntPtr masterHwnd = default)
    {
        try
        {
            PageConnection? conn = null;
            if (_connections.TryGetValue(masterPort, out var open) && open.Socket.State == WebSocketState.Open)
                conn = open;
            else
                conn = await EnsureActivePageConnectionAsync(masterPort, masterHwnd);

            if (conn == null) return false;
            var res = await SendCommandAsync(conn, "Runtime.evaluate", new { expression = "document.hasFocus()", returnByValue = true }, 180);
            if (res is { ValueKind: JsonValueKind.Object } rEl &&
                rEl.TryGetProperty("result", out var inner) &&
                inner.TryGetProperty("value", out var v) &&
                v.ValueKind == JsonValueKind.True)
            {
                return true;
            }
            foreach (var cs in conn.ChildSessions.Values)
            {
                if (cs.Type != "iframe") continue;
                var cRes = await SendCommandAsync(conn, "Runtime.evaluate", new { expression = "document.hasFocus()", returnByValue = true }, 150, cs.SessionId);
                if (cRes is { ValueKind: JsonValueKind.Object } cr &&
                    cr.TryGetProperty("result", out var ci) &&
                    ci.TryGetProperty("value", out var cv) &&
                    cv.ValueKind == JsonValueKind.True)
                {
                    return true;
                }
            }
        }
        catch { }
        return false;
    }

    public async Task WarmUpMasterSidePanelAsync(int masterPort, CdpTargetInfo masterSidePanelTarget)
    {
        if (masterPort <= 0) return;
        await EnsureSidePanelConnectionToTargetAsync(masterPort, masterSidePanelTarget, isMaster: true);
    }

    public async Task WarmUpMasterExtensionPopupAsync(int masterPort, IntPtr masterPopupHwnd, CdpTargetInfo masterPopupTarget)
    {
        if (masterPort <= 0) return;
        _masterPopupTargetCache[masterPort] = (masterPopupHwnd, masterPopupTarget, Environment.TickCount64);
        await EnsurePopupConnectionToTargetAsync(masterPort, masterPopupTarget, masterPopupHwnd, isMaster: true);
    }

    public async Task<bool> ProbeSidePanelHasFocusAsync(int masterPort, CdpTargetInfo masterSidePanelTarget)
    {
        try
        {
            var conn = await EnsureSidePanelConnectionToTargetAsync(masterPort, masterSidePanelTarget, isMaster: true);
            if (conn == null) return false;
            var res = await SendCommandAsync(conn, "Runtime.evaluate", new { expression = "document.hasFocus()", returnByValue = true }, 250);
            if (res is { ValueKind: JsonValueKind.Object } rEl &&
                rEl.TryGetProperty("result", out var inner) &&
                inner.TryGetProperty("value", out var v) &&
                v.ValueKind == JsonValueKind.True)
            {
                return true;
            }
            foreach (var cs in conn.ChildSessions.Values)
            {
                if (cs.Type != "iframe") continue;
                var cRes = await SendCommandAsync(conn, "Runtime.evaluate", new { expression = "document.hasFocus()", returnByValue = true }, 200, cs.SessionId);
                if (cRes is { ValueKind: JsonValueKind.Object } cr &&
                    cr.TryGetProperty("result", out var ci) &&
                    ci.TryGetProperty("value", out var cv) &&
                    cv.ValueKind == JsonValueKind.True)
                {
                    return true;
                }
            }
        }
        catch { }
        return false;
    }

    public async Task WarmUpSlaveSidePanelAsync(
        int masterPort,
        int slavePort,
        uint slavePid,
        IntPtr slaveMainHwnd,
        CdpTargetInfo masterSidePanelTarget)
    {
        var slaveConn = await EnsureSlaveSidePanelConnectionAsync(slavePort, slavePid, slaveMainHwnd, masterSidePanelTarget);
        if (slaveConn == null || slaveConn.HasSyncedInitialAutoFocus) return;
        await SyncSidePanelAutoFocusFromMasterAsync(masterPort, masterSidePanelTarget, slaveConn);
    }

    private async Task SyncSidePanelAutoFocusFromMasterAsync(
        int masterPort,
        CdpTargetInfo masterSidePanelTarget,
        PageConnection slaveConn)
    {
        if (slaveConn.HasSyncedInitialAutoFocus || masterPort <= 0) return;
        var mConn = await EnsureSidePanelConnectionToTargetAsync(masterPort, masterSidePanelTarget, isMaster: true);
        if (mConn == null) return;
        await SyncAutoFocusBetweenConnectionsAsync(mConn, slaveConn);
    }

    private async Task<PageConnection?> EnsureSlaveSidePanelConnectionAsync(
        int slavePort,
        uint slavePid,
        IntPtr slaveMainHwnd,
        CdpTargetInfo masterSidePanelTarget)
    {
        if (slavePort <= 0) return null;

        if (_sidePanelConnections.TryGetValue(slavePort, out var existing) &&
            existing.Socket.State == WebSocketState.Open &&
            IsSidePanelConnectionStillMatching(existing, masterSidePanelTarget))
        {
            await EnsureFreshViewportMetricsAsync(existing, IntPtr.Zero);
            return existing;
        }

        var gate = _sidePanelConnectLocks.GetOrAdd(slavePort, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync();
        try
        {
            if (_sidePanelConnections.TryGetValue(slavePort, out var again) &&
                again.Socket.State == WebSocketState.Open &&
                IsSidePanelConnectionStillMatching(again, masterSidePanelTarget))
            {
                return again;
            }

            var target = await EnsureSidePanelOpenOnSlaveAsync(slavePort, slavePid, slaveMainHwnd, masterSidePanelTarget);
            if (target == null) return null;

            return await ConnectSidePanelSocketUnlockedAsync(slavePort, target, isMaster: false);
        }
        finally
        {
            gate.Release();
        }
    }

    private static bool IsSidePanelConnectionStillMatching(PageConnection conn, CdpTargetInfo masterSidePanelTarget)
    {
        if (TryParseChromeExtensionUrl(masterSidePanelTarget.Url, out string mExt, out _, out _) &&
            TryParseChromeExtensionUrl(conn.TargetUrl, out string cExt, out _, out _))
        {
            return string.Equals(mExt, cExt, StringComparison.OrdinalIgnoreCase) || IsSidePanelTargetUrl(conn.TargetUrl);
        }
        return IsSidePanelTargetUrl(conn.TargetUrl);
    }

    private async Task<PageConnection?> EnsureSidePanelConnectionToTargetAsync(int port, CdpTargetInfo target, bool isMaster)
    {
        if (_sidePanelConnections.TryGetValue(port, out var existing) &&
            existing.Socket.State == WebSocketState.Open &&
            existing.TargetId == target.Id)
        {
            await EnsureFreshViewportMetricsAsync(existing, IntPtr.Zero);
            return existing;
        }

        var gate = _sidePanelConnectLocks.GetOrAdd(port, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync();
        try
        {
            if (_sidePanelConnections.TryGetValue(port, out var again) &&
                again.Socket.State == WebSocketState.Open &&
                again.TargetId == target.Id)
            {
                await EnsureFreshViewportMetricsAsync(again, IntPtr.Zero);
                return again;
            }
            return await ConnectSidePanelSocketUnlockedAsync(port, target, isMaster);
        }
        finally
        {
            gate.Release();
        }
    }

    private async Task<PageConnection?> ConnectSidePanelSocketUnlockedAsync(int port, CdpTargetInfo target, bool isMaster)
    {
        try
        {
            if (_sidePanelConnections.TryRemove(port, out var old))
                old.Dispose();

            var conn = new PageConnection
            {
                DebugPort = port,
                SurfaceKind = CdpSurfaceKind.SidePanel,
                IsMasterConnection = isMaster,
                TargetId = target.Id,
                TargetUrl = target.Url,
                AttachedTitle = target.Title?.Trim() ?? "",
                WsUrl = target.WebSocketDebuggerUrl,
            };

            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            await conn.Socket.ConnectAsync(new Uri(target.WebSocketDebuggerUrl), cts.Token);
            _ = Task.Run(() => ReceiveLoopAsync(conn));
            _sidePanelConnections[port] = conn;

            if (isMaster)
            {
                await AttachMasterImeToConnectionAsync(conn);
            }
            else
            {
                await EnableFlattenedAutoAttachAsync(conn);
                await SendCommandAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, 500);
                await SendFireAndForgetAsync(conn, "Page.enable", new { });
                await SendFireAndForgetAsync(conn, "Page.setWebLifecycleState", new { state = "active" });
            }

            await RefreshViewportMetricsAsync(conn);
            return conn;
        }
        catch
        {
            return null;
        }
    }

    public async Task CloseSlaveSidePanelAsync(int slavePort, IntPtr slaveMainHwnd = default, uint slavePid = 0)
    {
        if (slavePort <= 0) return;
        try
        {
            if (_sidePanelConnections.TryRemove(slavePort, out var oldSp))
                oldSp.Dispose();

            if (slaveMainHwnd != IntPtr.Zero && Win32.IsWindow(slaveMainHwnd))
            {
                IntPtr rwh = IntPtr.Zero;
                if (WindowTracker.TryGetMainWindowSurfaces(slaveMainHwnd, slavePid, ref rwh, 0, out var surf) && surf.HasSidePanel)
                {
                    double dpi = Math.Max(1.0, Win32.GetDpiForWindow(slaveMainHwnd) / 96.0);
                    var closeScreenPt = new Win32.POINT
                    {
                        X = surf.SidePanelRect.Right - (int)Math.Round(18 * dpi),
                        Y = (surf.SidePanelHeaderRect.Top + surf.SidePanelHeaderRect.Bottom) / 2,
                    };
                    Win32.ScreenToClient(slaveMainHwnd, ref closeScreenPt);
                    IntPtr lp = Win32.MakeLParam(closeScreenPt.X, closeScreenPt.Y);
                    Win32.PostMessage(slaveMainHwnd, Win32.WM_LBUTTONDOWN, (IntPtr)Win32.MK_LBUTTON, lp);
                    Win32.PostMessage(slaveMainHwnd, Win32.WM_LBUTTONUP, IntPtr.Zero, lp);
                    await Task.Delay(70);
                }
            }

            var all = await GetAllTargetsAsync(slavePort);
            foreach (var t in all.Where(x => x.Type is "page" or "other" && IsSidePanelTargetUrl(x.Url)))
            {
                try { await _http.GetStringAsync($"http://127.0.0.1:{slavePort}/json/close/{t.Id}"); } catch { }
            }
        }
        catch { }
    }

    // -------------------- EXTENSION POPUP / NOTIFICATION WINDOW MULTIPLEXING --------------------

    public bool TryGetCachedMasterPopupTarget(int masterPort, IntPtr masterPopupHwnd, out CdpTargetInfo? target)
    {
        target = null;
        if (_popupConnections.TryGetValue(masterPort, out var mPopConn) && mPopConn.Socket.State != WebSocketState.Open)
        {
            _masterPopupTargetCache.TryRemove(masterPort, out _);
            return false;
        }
        if (_masterPopupTargetCache.TryGetValue(masterPort, out var entry) &&
            entry.Hwnd == masterPopupHwnd &&
            Environment.TickCount64 - entry.Tick <= 350)
        {
            target = entry.Target;
            return true;
        }
        return false;
    }

    public async Task<CdpTargetInfo?> ResolveMasterPopupTargetAsync(int masterPort, IntPtr masterMainHwnd, IntPtr masterPopupHwnd)
    {
        if (masterPort <= 0 || masterPopupHwnd == IntPtr.Zero || !Win32.IsWindow(masterPopupHwnd))
            return null;

        // Native Aura/Views context menus are not web-rendered popups — never misroute them to an extension target!
        if (!WindowTracker.IsWebRenderedPopupWindow(masterPopupHwnd))
            return null;

        if (TryGetCachedMasterPopupTarget(masterPort, masterPopupHwnd, out var cached) && cached != null)
            return cached;

        var all = await GetAllTargetsAsync(masterPort);
        var pages = all.Where(t =>
            t.Type is "page" or "app" or "other" &&
            !IsTopChromeInternalUrl(t.Url) &&
            !IsOffscreenOrSandboxUrl(t.Url) &&
            !IsSidePanelTargetUrl(t.Url)).ToList();

        if (pages.Count == 0) return null;

        string popTitle = ExtractCleanTabTitleFromWindowTitle(Win32.GetWindowTitle(masterPopupHwnd));
        string mainTitle = masterMainHwnd != IntPtr.Zero ? ExtractCleanTabTitleFromWindowTitle(Win32.GetWindowTitle(masterMainHwnd)) : "";

        string? mainActiveId = _connections.TryGetValue(masterPort, out var mainConn) ? mainConn.TargetId : null;
        if (string.IsNullOrEmpty(mainActiveId) && !string.IsNullOrEmpty(mainTitle))
        {
            mainActiveId = pages.FirstOrDefault(t => !t.Url.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase) &&
                                                     string.Equals(t.Title?.Trim(), mainTitle, StringComparison.Ordinal))?.Id;
        }

        CdpTargetInfo? picked;

        if (string.IsNullOrWhiteSpace(popTitle))
        {
            picked = pages.FirstOrDefault(t => t.Id != mainActiveId && IsLikelyExtensionPopupUrl(t.Url))
                  ?? pages.FirstOrDefault(t => t.Id != mainActiveId && t.Url.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase));
        }
        else
        {
            picked = pages.FirstOrDefault(t => t.Id != mainActiveId &&
                                               t.Url.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase) &&
                                               string.Equals(ExtractCleanTabTitleFromWindowTitle(t.Title ?? ""), popTitle, StringComparison.Ordinal))
                  ?? pages.FirstOrDefault(t => t.Id != mainActiveId &&
                                               string.Equals(ExtractCleanTabTitleFromWindowTitle(t.Title ?? ""), popTitle, StringComparison.Ordinal))
                  ?? pages.FirstOrDefault(t => t.Id != mainActiveId &&
                                               !string.IsNullOrWhiteSpace(t.Title) &&
                                               popTitle.Contains(t.Title.Trim(), StringComparison.Ordinal))
                  ?? pages.FirstOrDefault(t => t.Id != mainActiveId &&
                                               IsLikelyExtensionPopupUrl(t.Url))
                  ?? pages.FirstOrDefault(t => t.Id != mainActiveId &&
                                               t.Url.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase));
        }

        if (picked != null)
        {
            _masterPopupTargetCache[masterPort] = (masterPopupHwnd, picked, Environment.TickCount64);
        }
        return picked;
    }

    private CdpTargetInfo? FindMatchingPopupTargetOnSlave(List<CdpTargetInfo> slaveAllTargets, int slavePort, IntPtr slaveMainHwnd, CdpTargetInfo masterPopupTarget)
    {
        var pages = slaveAllTargets.Where(t =>
            t.Type is "page" or "app" or "other" &&
            !IsTopChromeInternalUrl(t.Url) &&
            !IsOffscreenOrSandboxUrl(t.Url) &&
            !IsSidePanelTargetUrl(t.Url)).ToList();

        if (pages.Count == 0) return null;

        string? slaveMainId = _connections.TryGetValue(slavePort, out var mConn) ? mConn.TargetId : null;
        if (string.IsNullOrEmpty(slaveMainId) && slaveMainHwnd != IntPtr.Zero)
        {
            string sMainTitle = ExtractCleanTabTitleFromWindowTitle(Win32.GetWindowTitle(slaveMainHwnd));
            if (!string.IsNullOrEmpty(sMainTitle))
            {
                slaveMainId = pages.FirstOrDefault(t => !t.Url.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase) &&
                                                        string.Equals(t.Title?.Trim(), sMainTitle, StringComparison.Ordinal))?.Id;
            }
        }

        if (TryParseChromeExtensionUrl(masterPopupTarget.Url, out string mExtId, out _, out string mCleanPath))
        {
            var exactExt = pages.FirstOrDefault(t =>
                t.Id != slaveMainId &&
                TryParseChromeExtensionUrl(t.Url, out string sExtId, out _, out string sCleanPath) &&
                string.Equals(sExtId, mExtId, StringComparison.OrdinalIgnoreCase) &&
                string.Equals(sCleanPath, mCleanPath, StringComparison.OrdinalIgnoreCase));
            if (exactExt != null) return exactExt;

            var samePathAndTitle = pages.FirstOrDefault(t =>
                t.Id != slaveMainId &&
                TryParseChromeExtensionUrl(t.Url, out _, out _, out string sCleanPath) &&
                string.Equals(sCleanPath, mCleanPath, StringComparison.OrdinalIgnoreCase) &&
                string.Equals(ExtractCleanTabTitleFromWindowTitle(t.Title ?? ""), ExtractCleanTabTitleFromWindowTitle(masterPopupTarget.Title ?? ""), StringComparison.Ordinal));
            if (samePathAndTitle != null) return samePathAndTitle;

            var samePath = pages.FirstOrDefault(t =>
                t.Id != slaveMainId &&
                TryParseChromeExtensionUrl(t.Url, out _, out _, out string sCleanPath) &&
                string.Equals(sCleanPath, mCleanPath, StringComparison.OrdinalIgnoreCase));
            if (samePath != null) return samePath;
        }

        if (!string.IsNullOrWhiteSpace(masterPopupTarget.Title))
        {
            var byTitle = pages.FirstOrDefault(t =>
                t.Id != slaveMainId &&
                string.Equals(ExtractCleanTabTitleFromWindowTitle(t.Title ?? ""), ExtractCleanTabTitleFromWindowTitle(masterPopupTarget.Title), StringComparison.Ordinal));
            if (byTitle != null) return byTitle;
        }

        return pages.FirstOrDefault(t => t.Id != slaveMainId && string.Equals(t.Url, masterPopupTarget.Url, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>
    /// Resolves the relative extension URL to open on a Slave. Strips Master-specific #hash/?query
    /// on approval/notification pages or when a per-request UUID/hex ID is present so the Slave
    /// opens its own pending queue instead of failing on Master's foreign request ID; preserves
    /// static routes (e.g. popup.html?tab=settings) on ordinary pages.
    /// </summary>
    internal static string ResolveSlavePopupRelativeUrl(string relPathWithQuery, string cleanRelPath)
    {
        if (string.IsNullOrEmpty(cleanRelPath))
            return string.IsNullOrEmpty(relPathWithQuery) ? "popup.html" : relPathWithQuery;
        if (string.IsNullOrEmpty(relPathWithQuery) || string.Equals(relPathWithQuery, cleanRelPath, StringComparison.Ordinal))
            return cleanRelPath;

        bool isNotificationPage =
            cleanRelPath.Contains("notification", StringComparison.OrdinalIgnoreCase) ||
            cleanRelPath.Contains("notify", StringComparison.OrdinalIgnoreCase) ||
            cleanRelPath.Contains("confirm", StringComparison.OrdinalIgnoreCase) ||
            cleanRelPath.Contains("approve", StringComparison.OrdinalIgnoreCase);
        if (isNotificationPage)
            return cleanRelPath;

        string suffix = relPathWithQuery[cleanRelPath.Length..];
        if (System.Text.RegularExpressions.Regex.IsMatch(
                suffix,
                @"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}|[0-9a-fA-F]{12,}|(requestId|reqId|txId|approvalId)=",
                System.Text.RegularExpressions.RegexOptions.IgnoreCase))
        {
            return cleanRelPath;
        }
        return relPathWithQuery;
    }

    public async Task<CdpTargetInfo?> EnsureExtensionPopupOpenOnSlaveAsync(
        int slavePort,
        uint slavePid,
        IntPtr slaveMainHwnd,
        CdpTargetInfo masterPopupTarget,
        bool preferBubble = true,
        bool onlyIfBadgePresent = false)
    {
        if (slavePort <= 0) return null;

        var all = await GetAllTargetsAsync(slavePort);
        var existing = FindMatchingPopupTargetOnSlave(all, slavePort, slaveMainHwnd, masterPopupTarget);
        if (existing != null) return existing;

        if (!preferBubble && !onlyIfBadgePresent)
        {
            // Give Slave's own delayed DApp click ~130ms to open its authentic RPC notification popup before synthesizing one!
            for (int w = 0; w < 2; w++)
            {
                await Task.Delay(65);
                all = await GetAllTargetsAsync(slavePort);
                existing = FindMatchingPopupTargetOnSlave(all, slavePort, slaveMainHwnd, masterPopupTarget);
                if (existing != null) return existing;
            }
        }

        if (!TryParseChromeExtensionUrl(masterPopupTarget.Url, out string masterExtId, out string relPathWithQuery, out string cleanRelPath))
            return null;

        string cooldownKey = $"{slavePort}:{cleanRelPath}";
        long now = Environment.TickCount64;
        if (!onlyIfBadgePresent && _slavePopupOpenCooldown.TryGetValue(cooldownKey, out long lastAttempt) && now - lastAttempt < 320)
            return null;

        string relUrlToOpen = ResolveSlavePopupRelativeUrl(relPathWithQuery, cleanRelPath);

        // Prioritize real service_worker targets above background_page, and ALWAYS exclude offscreen.html (which lacks chrome.action/chrome.windows)!
        var workers = all.Where(t => t.Type is "service_worker" or "background_page" &&
                                     t.Url.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase) &&
                                     !IsOffscreenOrSandboxUrl(t.Url))
                         .Where(t => !onlyIfBadgePresent ||
                                     (TryParseChromeExtensionUrl(t.Url, out string widOnly, out _, out _) &&
                                      string.Equals(widOnly, masterExtId, StringComparison.OrdinalIgnoreCase)))
                         .OrderByDescending(t =>
                         {
                             int score = t.Type == "service_worker" ? 10 : 0;
                             if (TryParseChromeExtensionUrl(t.Url, out string wid, out _, out _) &&
                                 string.Equals(wid, masterExtId, StringComparison.OrdinalIgnoreCase))
                                 score += 20;
                             else if (!t.Url.Contains("autofill", StringComparison.OrdinalIgnoreCase))
                                 score += 5;
                             return score;
                         })
                         .ToList();

        foreach (var worker in workers)
        {
            string escapedRel = relUrlToOpen.Replace("\\", "\\\\").Replace("'", "\\'");
            string escapedExtPrefix = $"chrome-extension://{masterExtId}/".Replace("\\", "\\\\").Replace("'", "\\'");
            string badgeGuard = onlyIfBadgePresent
                ? @"let badge = '';
                    try {
                        if (chrome.action && chrome.action.getBadgeText) {
                            badge = (await chrome.action.getBadgeText({})) || '';
                            if (!badge.trim() && chrome.tabs && chrome.tabs.query) {
                                const activeTabs = await chrome.tabs.query({ active: true });
                                for (const tab of (activeTabs || [])) {
                                    if (typeof tab.id === 'number') {
                                        const tb = (await chrome.action.getBadgeText({ tabId: tab.id })) || '';
                                        if (tb.trim()) { badge = tb; break; }
                                    }
                                }
                            }
                        } else if (chrome.browserAction && chrome.browserAction.getBadgeText) {
                            badge = await new Promise(r => chrome.browserAction.getBadgeText({}, v => r(v || '')));
                        }
                    } catch (e) {}
                    if (!badge || !badge.trim()) return 'NO_BADGE';"
                : "";
            string atomicWinCheck = $@"if (chrome.windows && chrome.windows.getAll) {{
                    try {{
                        const existingPopups = await chrome.windows.getAll({{ populate: true, windowTypes: ['popup'] }});
                        const matchWin = (existingPopups || []).find(w => (w.tabs || []).some(t => ((t.url || t.pendingUrl || '') + '').toLowerCase().startsWith('{escapedExtPrefix}'.toLowerCase())));
                        if (matchWin) {{
                            if (matchWin.state === 'minimized' && chrome.windows.update) {{
                                try {{ await chrome.windows.update(matchWin.id, {{ state: 'normal', focused: false }}); }} catch (e) {{}}
                            }}
                            return 'ALREADY_OPEN';
                        }}
                    }} catch (e) {{}}
                }}";
            string js = preferBubble
                ? $@"(async () => {{
                        if (typeof chrome !== 'undefined') {{
                            {badgeGuard}
                            if (chrome.action && chrome.action.openPopup) {{
                                try {{ await chrome.action.openPopup(); return 'BUBBLE_OK'; }} catch (e) {{}}
                            }}
                            if (chrome.browserAction && chrome.browserAction.openPopup) {{
                                try {{ chrome.browserAction.openPopup(); return 'BUBBLE_MV2'; }} catch (e) {{}}
                            }}
                            {atomicWinCheck}
                            if (chrome.windows && chrome.windows.create) {{
                                try {{ await chrome.windows.create({{ url: '{escapedRel}', type: 'popup', width: 376, height: 600, focused: false }}); return 'WIN_OK'; }} catch (e) {{}}
                            }}
                        }}
                        return 'NONE';
                    }})()"
                : $@"(async () => {{
                        if (typeof chrome !== 'undefined') {{
                            {badgeGuard}
                            {atomicWinCheck}
                            if (chrome.windows && chrome.windows.create) {{
                                try {{ await chrome.windows.create({{ url: '{escapedRel}', type: 'popup', width: 376, height: 600, focused: false }}); return 'WIN_OK'; }} catch (e) {{}}
                            }}
                            if (chrome.action && chrome.action.openPopup) {{
                                try {{ await chrome.action.openPopup(); return 'BUBBLE_OK'; }} catch (e) {{}}
                            }}
                        }}
                        return 'NONE';
                    }})()";

            string outcome = await EvalOneShotPromiseAsync(worker.WebSocketDebuggerUrl, js, 1500, userGesture: preferBubble);
            if (outcome is "BUBBLE_OK" or "BUBBLE_MV2" or "WIN_OK" or "ALREADY_OPEN")
            {
                _slavePopupOpenCooldown[cooldownKey] = Environment.TickCount64;
                for (int w = 0; w < 8; w++)
                {
                    await Task.Delay(60);
                    var after = await GetAllTargetsAsync(slavePort);
                    var opened = FindMatchingPopupTargetOnSlave(after, slavePort, slaveMainHwnd, masterPopupTarget);
                    if (opened != null) return opened;
                }
            }
        }

        return null;
    }

    private static async Task<string> InvokeSidePanelOpenOnHelperAsync(string wsUrl, int timeoutMs)
    {
        const string expr = @"(async () => {
            if (location.protocol !== 'chrome-extension:' || !window.chrome || !chrome.sidePanel || !chrome.sidePanel.open)
                return 'WAIT_NAV';
            const w = await chrome.windows.getCurrent();
            await chrome.sidePanel.open({ windowId: w.id });
            return 'SP_OK';
        })()";

        try
        {
            using var cts = new CancellationTokenSource(timeoutMs);
            using var ws = new ClientWebSocket();
            await ws.ConnectAsync(new Uri(wsUrl), cts.Token);
            var buf = new byte[16384];

            for (int attempt = 1; attempt <= 16; attempt++)
            {
                string payload = JsonSerializer.Serialize(new
                {
                    id = attempt,
                    method = "Runtime.evaluate",
                    @params = new { expression = expr, awaitPromise = true, returnByValue = true, userGesture = true },
                });
                await ws.SendAsync(Encoding.UTF8.GetBytes(payload), WebSocketMessageType.Text, true, cts.Token);

                string val = "";
                while (true)
                {
                    var r = await ws.ReceiveAsync(buf, cts.Token);
                    using var doc = JsonDocument.Parse(buf.AsMemory(0, r.Count));
                    if (doc.RootElement.TryGetProperty("id", out var idEl) && idEl.GetInt32() == attempt)
                    {
                        if (doc.RootElement.TryGetProperty("result", out var res) &&
                            res.TryGetProperty("result", out var inner) &&
                            inner.TryGetProperty("value", out var v) &&
                            v.ValueKind == JsonValueKind.String)
                        {
                            val = v.GetString() ?? "";
                        }
                        break;
                    }
                }

                if (val == "SP_OK")
                    return "SP_OK";

                await Task.Delay(30, cts.Token);
            }
        }
        catch { }
        return "";
    }

    private static async Task<string> EvalOneShotPromiseAsync(string wsUrl, string expression, int timeoutMs, bool userGesture = false)
    {
        try
        {
            using var cts = new CancellationTokenSource(timeoutMs);
            using var ws = new ClientWebSocket();
            await ws.ConnectAsync(new Uri(wsUrl), cts.Token);
            string payload = JsonSerializer.Serialize(new
            {
                id = 1,
                method = "Runtime.evaluate",
                @params = new { expression, awaitPromise = true, returnByValue = true, userGesture },
            });
            await ws.SendAsync(Encoding.UTF8.GetBytes(payload), WebSocketMessageType.Text, true, cts.Token);
            var buf = new byte[16384];
            while (true)
            {
                var r = await ws.ReceiveAsync(buf, cts.Token);
                using var doc = JsonDocument.Parse(buf.AsMemory(0, r.Count));
                if (doc.RootElement.TryGetProperty("id", out var idEl) && idEl.GetInt32() == 1)
                {
                    if (doc.RootElement.TryGetProperty("result", out var res) &&
                        res.TryGetProperty("result", out var inner) &&
                        inner.TryGetProperty("value", out var v) &&
                        v.ValueKind == JsonValueKind.String)
                    {
                        return v.GetString() ?? "";
                    }
                    return "";
                }
            }
        }
        catch
        {
            return "";
        }
    }

    public async Task WarmUpSlaveExtensionPopupAsync(
        int masterPort,
        IntPtr masterPopupHwnd,
        int slavePort,
        uint slavePid,
        IntPtr slaveMainHwnd,
        CdpTargetInfo masterPopupTarget,
        bool preferBubble)
    {
        var slaveConn = await EnsureSlavePopupConnectionAsync(slavePort, slavePid, slaveMainHwnd, masterPopupTarget, preferBubble);
        if (slaveConn == null) return;

        IntPtr sPopHwnd = slaveConn.OwnerHwnd != IntPtr.Zero && Win32.IsWindow(slaveConn.OwnerHwnd)
            ? slaveConn.OwnerHwnd
            : WindowTracker.FindTopSecondaryPopupWindow(slavePid, slaveMainHwnd, preferUntitledBubble: preferBubble);
        if (sPopHwnd != IntPtr.Zero)
        {
            var (refDipW, refDipH) = LayoutEngine.TryGetStandalonePopupDipSize(masterPopupHwnd);
            LayoutEngine.ClampAndRaiseExtensionPopup(slaveMainHwnd, sPopHwnd, repositionStandalone: true, referencePopupDipW: refDipW, referencePopupDipH: refDipH);
        }

        if (slaveConn.HasSyncedInitialAutoFocus) return;
        await SyncPopupAutoFocusFromMasterAsync(masterPort, masterPopupHwnd, masterPopupTarget, slaveConn);
    }

    /// <summary>
    /// Checks a slower Slave that still has no open popup window while Master's popup is open:
    /// if the matching extension shows a pending badge (e.g. OKX Wallet badge "1"), atomically
    /// opens its clean notification page without duplicating an existing popup, then clamps &amp; raises it.
    /// </summary>
    public async Task<bool> EnsurePendingBadgeExtensionPopupOpenAsync(
        int masterPort,
        IntPtr masterPopupHwnd,
        int slavePort,
        uint slavePid,
        IntPtr slaveMainHwnd,
        CdpTargetInfo masterPopupTarget,
        bool preferBubble)
    {
        if (slavePort <= 0) return false;
        IntPtr existingPop = WindowTracker.FindTopSecondaryPopupWindow(slavePid, slaveMainHwnd, preferUntitledBubble: preferBubble);
        if (existingPop != IntPtr.Zero)
        {
            var (refDipW, refDipH) = LayoutEngine.TryGetStandalonePopupDipSize(masterPopupHwnd);
            LayoutEngine.ClampAndRaiseExtensionPopup(slaveMainHwnd, existingPop, repositionStandalone: true, referencePopupDipW: refDipW, referencePopupDipH: refDipH);
            return false;
        }

        var opened = await EnsureExtensionPopupOpenOnSlaveAsync(slavePort, slavePid, slaveMainHwnd, masterPopupTarget, preferBubble, onlyIfBadgePresent: true);
        if (opened == null) return false;

        await WarmUpSlaveExtensionPopupAsync(masterPort, masterPopupHwnd, slavePort, slavePid, slaveMainHwnd, masterPopupTarget, preferBubble);
        return true;
    }

    private async Task SyncPopupAutoFocusFromMasterAsync(
        int masterPort,
        IntPtr masterPopupHwnd,
        CdpTargetInfo masterPopupTarget,
        PageConnection slaveConn)
    {
        if (slaveConn.HasSyncedInitialAutoFocus || masterPort <= 0) return;
        var mConn = await EnsurePopupConnectionToTargetAsync(masterPort, masterPopupTarget, masterPopupHwnd, isMaster: true);
        if (mConn == null) return;
        await SyncAutoFocusBetweenConnectionsAsync(mConn, slaveConn);
    }

    private static async Task SyncAutoFocusBetweenConnectionsAsync(PageConnection mConn, PageConnection slaveConn)
    {
        if (slaveConn.HasSyncedInitialAutoFocus) return;
        try
        {
            if (!mConn.MasterImeAttached)
                await AttachMasterImeToConnectionAsync(mConn);
            if (mConn.MasterMainIsolatedCtxId <= 0) return;

            string activeSel = await EvalStringInContextAsync(mConn, "window.__amActiveInputSel ? window.__amActiveInputSel() : ''", mConn.MasterMainIsolatedCtxId, null, 240);
            if (string.IsNullOrWhiteSpace(activeSel)) return;

            if (activeSel.StartsWith("IFRAME|", StringComparison.Ordinal))
            {
                var sp = activeSel.Split('|', 3);
                string iframeSrc = sp.Length >= 2 ? sp[1] : "";
                string iframeSel = sp.Length >= 3 ? sp[2] : "";
                var mChild = MatchChildIframeSession(mConn, iframeSrc);
                var sChild = MatchChildIframeSession(slaveConn, iframeSrc);
                if (mChild == null || sChild == null) return;

                if (!mChild.MasterImeAttached || mChild.MasterIsolatedCtxId <= 0)
                    await InitializeMasterChildSessionAsync(mConn, mChild);
                if (mChild.MasterIsolatedCtxId <= 0) return;

                string childActiveSel = await EvalStringInContextAsync(mConn, "window.__amActiveInputSel ? window.__amActiveInputSel() : ''", mChild.MasterIsolatedCtxId, mChild.SessionId, 240);
                if (string.IsNullOrWhiteSpace(childActiveSel) || childActiveSel.StartsWith("IFRAME|", StringComparison.Ordinal))
                    return;

                await SendCommandAsync(slaveConn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, 250);
                await SendCommandAsync(slaveConn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, 250, sChild.SessionId);

                if (!string.IsNullOrEmpty(iframeSel))
                {
                    int pRoot = slaveConn.CachedDomRootNodeId > 0 ? slaveConn.CachedDomRootNodeId : await FetchDomRootNodeIdAsync(slaveConn);
                    if (pRoot > 0)
                    {
                        int ifNode = await QueryDomSelectorNodeIdAsync(slaveConn, pRoot, iframeSel);
                        if (ifNode > 0)
                            await SendCommandAsync(slaveConn, "DOM.focus", new { nodeId = ifNode }, 220);
                    }
                }

                int cRoot = sChild.CachedDomRootNodeId > 0 ? sChild.CachedDomRootNodeId : await FetchDomRootNodeIdAsync(slaveConn, sChild.SessionId, sChild);
                if (cRoot > 0)
                {
                    int cNode = await QueryDomSelectorNodeIdAsync(slaveConn, cRoot, childActiveSel, sChild.SessionId);
                    if (cNode > 0)
                    {
                        await SendCommandAsync(slaveConn, "DOM.focus", new { nodeId = cNode }, 250, sChild.SessionId);
                        slaveConn.ActiveChildSessionId = sChild.SessionId;
                        slaveConn.HasSyncedInitialAutoFocus = true;
                    }
                }
                return;
            }

            int rootId = slaveConn.CachedDomRootNodeId > 0 ? slaveConn.CachedDomRootNodeId : await FetchDomRootNodeIdAsync(slaveConn);
            if (rootId > 0)
            {
                int nodeId = await QueryDomSelectorNodeIdAsync(slaveConn, rootId, activeSel);
                if (nodeId > 0)
                {
                    await SendCommandAsync(slaveConn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, 250);
                    await SendCommandAsync(slaveConn, "DOM.focus", new { nodeId }, 250);
                    slaveConn.ActiveChildSessionId = null;
                    slaveConn.HasSyncedInitialAutoFocus = true;
                }
            }
        }
        catch { }
    }

    private async Task<PageConnection?> EnsureSlavePopupConnectionAsync(
        int slavePort,
        uint slavePid,
        IntPtr slaveMainHwnd,
        CdpTargetInfo masterPopupTarget,
        bool preferBubble = true)
    {
        if (slavePort <= 0) return null;

        if (_popupConnections.TryGetValue(slavePort, out var existing) &&
            existing.Socket.State == WebSocketState.Open &&
            IsPopupConnectionStillMatching(existing, masterPopupTarget))
        {
            IntPtr sPopHwnd = WindowTracker.FindTopSecondaryPopupWindow(slavePid, slaveMainHwnd);
            await EnsureFreshViewportMetricsAsync(existing, sPopHwnd);
            return existing;
        }

        var gate = _popupConnectLocks.GetOrAdd(slavePort, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync();
        try
        {
            if (_popupConnections.TryGetValue(slavePort, out var again) &&
                again.Socket.State == WebSocketState.Open &&
                IsPopupConnectionStillMatching(again, masterPopupTarget))
            {
                return again;
            }

            var target = await EnsureExtensionPopupOpenOnSlaveAsync(slavePort, slavePid, slaveMainHwnd, masterPopupTarget, preferBubble);
            if (target == null)
            {
                var all = await GetAllTargetsAsync(slavePort);
                target = FindMatchingPopupTargetOnSlave(all, slavePort, slaveMainHwnd, masterPopupTarget);
            }
            if (target == null) return null;

            IntPtr sPopHwnd = WindowTracker.FindTopSecondaryPopupWindow(slavePid, slaveMainHwnd);
            return await ConnectPopupSocketUnlockedAsync(slavePort, target, sPopHwnd, isMaster: false);
        }
        finally
        {
            gate.Release();
        }
    }

    private static bool IsPopupConnectionStillMatching(PageConnection conn, CdpTargetInfo masterPopupTarget)
    {
        if (TryParseChromeExtensionUrl(masterPopupTarget.Url, out _, out _, out string mClean) &&
            TryParseChromeExtensionUrl(conn.TargetUrl, out _, out _, out string cClean))
        {
            return string.Equals(mClean, cClean, StringComparison.OrdinalIgnoreCase);
        }
        return string.Equals(conn.AttachedTitle, masterPopupTarget.Title?.Trim() ?? "", StringComparison.Ordinal);
    }

    private async Task<PageConnection?> EnsurePopupConnectionToTargetAsync(int port, CdpTargetInfo target, IntPtr popupHwnd, bool isMaster)
    {
        if (_popupConnections.TryGetValue(port, out var existing) &&
            existing.Socket.State == WebSocketState.Open &&
            existing.TargetId == target.Id)
        {
            await EnsureFreshViewportMetricsAsync(existing, popupHwnd);
            return existing;
        }

        var gate = _popupConnectLocks.GetOrAdd(port, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync();
        try
        {
            if (_popupConnections.TryGetValue(port, out var again) &&
                again.Socket.State == WebSocketState.Open &&
                again.TargetId == target.Id)
            {
                await EnsureFreshViewportMetricsAsync(again, popupHwnd);
                return again;
            }
            return await ConnectPopupSocketUnlockedAsync(port, target, popupHwnd, isMaster);
        }
        finally
        {
            gate.Release();
        }
    }

    private async Task<PageConnection?> ConnectPopupSocketUnlockedAsync(int port, CdpTargetInfo target, IntPtr popupHwnd, bool isMaster)
    {
        try
        {
            if (_popupConnections.TryRemove(port, out var old))
                old.Dispose();

            var conn = new PageConnection
            {
                DebugPort = port,
                SurfaceKind = CdpSurfaceKind.ExtensionPopup,
                IsMasterConnection = isMaster,
                TargetId = target.Id,
                TargetUrl = target.Url,
                AttachedTitle = target.Title?.Trim() ?? "",
                WsUrl = target.WebSocketDebuggerUrl,
            };

            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            await conn.Socket.ConnectAsync(new Uri(target.WebSocketDebuggerUrl), cts.Token);
            _ = Task.Run(() => ReceiveLoopAsync(conn));
            _popupConnections[port] = conn;

            if (isMaster)
            {
                await AttachMasterImeToConnectionAsync(conn);
            }
            else
            {
                await EnableFlattenedAutoAttachAsync(conn);
                await SendCommandAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, 500);
                await SendFireAndForgetAsync(conn, "Page.enable", new { });
                await SendFireAndForgetAsync(conn, "Page.setWebLifecycleState", new { state = "active" });
            }

            await RefreshViewportMetricsAsync(conn, popupHwnd);
            return conn;
        }
        catch
        {
            return null;
        }
    }

    public async Task CloseLingeringExtensionPopupsAsync(int slavePort)
    {
        if (slavePort <= 0) return;
        try
        {
            if (_popupConnections.TryRemove(slavePort, out var oldPop))
                oldPop.Dispose();

            var all = await GetAllTargetsAsync(slavePort);
            foreach (var t in all.Where(x => x.Type == "page" && IsLikelyExtensionPopupUrl(x.Url)))
            {
                try { await _http.GetStringAsync($"http://127.0.0.1:{slavePort}/json/close/{t.Id}"); } catch { }
            }
        }
        catch { }
    }

    // ==================== MAIN PAGE ACTIVE TAB BINDING ====================

    public async Task<CdpTargetInfo?> PickVisibleActiveTargetAsync(int debugPort, List<CdpTargetInfo> targets, IntPtr hwnd = default)
    {
        var cleanTargets = targets.Where(t => !IsSidePanelTargetUrl(t.Url) && !IsOffscreenOrSandboxUrl(t.Url) && !IsTopChromeInternalUrl(t.Url)).ToList();
        if (cleanTargets.Count == 0) return null;
        if (cleanTargets.Count == 1) return cleanTargets[0];

        List<CdpTargetInfo>? candidates = null;
        if (hwnd != IntPtr.Zero && Win32.IsWindow(hwnd))
        {
            string cleanWinTitle = ExtractCleanTabTitleFromWindowTitle(Win32.GetWindowTitle(hwnd));
            if (!string.IsNullOrWhiteSpace(cleanWinTitle))
            {
                var exactMatches = cleanTargets.Where(t => string.Equals(t.Title?.Trim(), cleanWinTitle, StringComparison.Ordinal)).ToList();
                if (exactMatches.Count == 1)
                    return exactMatches[0];
                if (exactMatches.Count > 1)
                    candidates = exactMatches;
                else
                {
                    var subMatches = cleanTargets
                        .Where(t => !string.IsNullOrWhiteSpace(t.Title) && cleanWinTitle.Contains(t.Title, StringComparison.Ordinal))
                        .OrderByDescending(t => t.Title.Length)
                        .ToList();
                    if (subMatches.Count == 1)
                        return subMatches[0];
                    if (subMatches.Count > 1)
                        candidates = subMatches;
                }
            }
        }

        var basePool = candidates ?? cleanTargets;
        var nonPopupPool = basePool.Where(t => !IsLikelyExtensionPopupUrl(t.Url)).ToList();
        var pool = nonPopupPool.Count > 0 ? nonPopupPool : basePool;

        _connections.TryGetValue(debugPort, out var openConn);

        var checks = await Task.WhenAll(pool.Select(async t =>
        {
            bool vis;
            if (openConn != null && openConn.Socket.State == WebSocketState.Open && openConn.TargetId == t.Id)
            {
                var res = await SendCommandAsync(openConn, "Runtime.evaluate",
                    new { expression = "document.visibilityState==='visible'", returnByValue = true }, 400);
                vis = res is { ValueKind: JsonValueKind.Object } rEl &&
                      rEl.TryGetProperty("result", out var inner) &&
                      inner.TryGetProperty("value", out var v) &&
                      v.ValueKind == JsonValueKind.True;
            }
            else
            {
                vis = await ProbeIsTabVisibleAsync(t.WebSocketDebuggerUrl);
            }
            return (Target: t, IsVisible: vis);
        }));

        var visHit = checks.FirstOrDefault(c => c.IsVisible).Target;
        if (visHit != null) return visHit;

        if (openConn != null)
        {
            var bound = pool.FirstOrDefault(t => t.Id == openConn.TargetId);
            if (bound != null) return bound;
        }

        return pool[0];
    }

    private static async Task<bool> ProbeIsTabVisibleAsync(string wsUrl)
    {
        try
        {
            using var cts = new CancellationTokenSource(400);
            using var ws = new ClientWebSocket();
            await ws.ConnectAsync(new Uri(wsUrl), cts.Token);
            byte[] req = Encoding.UTF8.GetBytes("{\"id\":1,\"method\":\"Runtime.evaluate\",\"params\":{\"expression\":\"document.visibilityState==='visible'\",\"returnByValue\":true}}");
            await ws.SendAsync(req, WebSocketMessageType.Text, true, cts.Token);
            var buf = new byte[4096];
            while (true)
            {
                var r = await ws.ReceiveAsync(buf, cts.Token);
                using var doc = JsonDocument.Parse(buf.AsMemory(0, r.Count));
                if (doc.RootElement.TryGetProperty("id", out var idEl) && idEl.GetInt32() == 1)
                {
                    return doc.RootElement.TryGetProperty("result", out var res) &&
                           res.TryGetProperty("result", out var inner) &&
                           inner.TryGetProperty("value", out var v) &&
                           v.ValueKind == JsonValueKind.True;
                }
            }
        }
        catch
        {
            return false;
        }
    }

    private void SyncVisualTabOrder(int debugPort, List<CdpTargetInfo> currentMruTargets)
    {
        if (currentMruTargets.Count == 0) return;
        var order = _visualTabOrder.GetOrAdd(debugPort, _ =>
        {
            return currentMruTargets.AsEnumerable().Reverse().Select(t => t.Id).ToList();
        });

        lock (order)
        {
            var liveIds = new HashSet<string>(currentMruTargets.Select(t => t.Id), StringComparer.Ordinal);
            order.RemoveAll(id => !liveIds.Contains(id));
            foreach (var t in currentMruTargets.AsEnumerable().Reverse())
            {
                if (!order.Contains(t.Id))
                    order.Add(t.Id);
            }
        }
    }

    private async Task<PageConnection?> EnsureActivePageConnectionAsync(int debugPort, IntPtr hwnd = default, bool refreshActiveTab = false, bool isHoverProbe = false)
    {
        if (debugPort <= 0) return null;

        if (_connections.TryGetValue(debugPort, out var existing) &&
            existing.Socket.State == WebSocketState.Open &&
            !refreshActiveTab &&
            !existing.NeedsActiveTabCheck)
        {
            if (hwnd != IntPtr.Zero && Win32.IsWindow(hwnd))
            {
                string rawNow = Win32.GetWindowTitle(hwnd);
                if (!string.IsNullOrEmpty(rawNow) &&
                    !string.IsNullOrEmpty(existing.LastObservedRawWindowTitle) &&
                    !string.Equals(rawNow, existing.LastObservedRawWindowTitle, StringComparison.Ordinal))
                {
                    // Same-tab navigation updates AttachedTitle via Target.targetInfoChanged:
                    // if the window title already matches our currently attached tab, avoid an unnecessary tab-switch probe!
                    string cleanNow = ExtractCleanTabTitleFromWindowTitle(rawNow);
                    if (!string.IsNullOrEmpty(cleanNow) &&
                        !string.IsNullOrEmpty(existing.AttachedTitle) &&
                        string.Equals(cleanNow, existing.AttachedTitle, StringComparison.Ordinal))
                    {
                        existing.LastObservedRawWindowTitle = rawNow;
                    }
                    else
                    {
                        existing.NeedsActiveTabCheck = true;
                    }
                }
            }

            if (!existing.NeedsActiveTabCheck)
            {
                if (!isHoverProbe)
                {
                    await EnsureFreshViewportMetricsAsync(existing, hwnd);
                }
                else if ((DateTime.UtcNow - existing.LastMetricsAt).TotalSeconds > 2.0)
                {
                    TriggerBackgroundMetricsRefresh(debugPort, hwnd);
                }
                return existing;
            }
        }

        var gate = _connectLocks.GetOrAdd(debugPort, _ => new SemaphoreSlim(1, 1));
        if (isHoverProbe && gate.CurrentCount == 0)
            return null;

        if (existing != null && existing.NeedsActiveTabCheck)
        {
            long elapsed = Environment.TickCount64 - Interlocked.Read(ref existing.TargetCreatedTick);
            if (elapsed >= 0 && elapsed < 75)
                await Task.Delay((int)(75 - elapsed));
        }

        await gate.WaitAsync();
        try
        {
            // Double-check after acquiring gate so concurrent waiters never stampede /json/list!
            if (!refreshActiveTab &&
                _connections.TryGetValue(debugPort, out var rechecked) &&
                rechecked.Socket.State == WebSocketState.Open &&
                !rechecked.NeedsActiveTabCheck)
            {
                bool titleMatches = true;
                if (hwnd != IntPtr.Zero && Win32.IsWindow(hwnd))
                {
                    string rawCheck = Win32.GetWindowTitle(hwnd);
                    if (!string.IsNullOrEmpty(rawCheck) &&
                        !string.IsNullOrEmpty(rechecked.LastObservedRawWindowTitle) &&
                        !string.Equals(rawCheck, rechecked.LastObservedRawWindowTitle, StringComparison.Ordinal))
                    {
                        string cleanCheck = ExtractCleanTabTitleFromWindowTitle(rawCheck);
                        if (!string.IsNullOrEmpty(cleanCheck) &&
                            !string.IsNullOrEmpty(rechecked.AttachedTitle) &&
                            string.Equals(cleanCheck, rechecked.AttachedTitle, StringComparison.Ordinal))
                        {
                            rechecked.LastObservedRawWindowTitle = rawCheck;
                        }
                        else
                        {
                            titleMatches = false;
                        }
                    }
                }

                if (titleMatches)
                {
                    if (!isHoverProbe)
                        await EnsureFreshViewportMetricsAsync(rechecked, hwnd);
                    return rechecked;
                }
            }

            var targets = await GetPageTargetsAsync(debugPort);
            var active = await PickVisibleActiveTargetAsync(debugPort, targets, hwnd);
            if (active == null) return null;

            string observedRawTitle = hwnd != IntPtr.Zero && Win32.IsWindow(hwnd) ? Win32.GetWindowTitle(hwnd) : "";

            if (_connections.TryGetValue(debugPort, out var current))
            {
                if (current.Socket.State == WebSocketState.Open && current.TargetId == active.Id)
                {
                    current.TargetUrl = active.Url;
                    current.AttachedTitle = active.Title?.Trim() ?? "";
                    current.LastObservedRawWindowTitle = observedRawTitle;
                    current.NeedsActiveTabCheck = false;
                    await EnsureFreshViewportMetricsAsync(current, hwnd);
                    return current;
                }
                _connections.TryRemove(debugPort, out _);
                current.Dispose();
            }

            bool isMaster = debugPort == _watchedMasterPort;
            var conn = new PageConnection
            {
                DebugPort = debugPort,
                SurfaceKind = CdpSurfaceKind.MainTab,
                IsMasterConnection = isMaster,
                TargetId = active.Id,
                TargetUrl = active.Url,
                AttachedTitle = active.Title?.Trim() ?? "",
                LastObservedRawWindowTitle = observedRawTitle,
                WsUrl = active.WebSocketDebuggerUrl,
            };

            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(2.5));
            await conn.Socket.ConnectAsync(new Uri(active.WebSocketDebuggerUrl), cts.Token);
            _ = Task.Run(() => ReceiveLoopAsync(conn));
            _connections[debugPort] = conn;

            await SendCommandAsync(conn, "Target.setDiscoverTargets", new { discover = true }, 500);
            await EnableFlattenedAutoAttachAsync(conn);

            if (isMaster)
            {
                await AttachMasterImeToConnectionAsync(conn);
            }
            else
            {
                await SendCommandAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, 600);
                await SendFireAndForgetAsync(conn, "Page.enable", new { });
                await SendFireAndForgetAsync(conn, "Page.setWebLifecycleState", new { state = "active" });
            }

            await RefreshViewportMetricsAsync(conn, hwnd);
            return conn;
        }
        catch
        {
            return null;
        }
        finally
        {
            gate.Release();
        }
    }

    private static async Task EnsureFreshViewportMetricsAsync(PageConnection conn, IntPtr hwnd)
    {
        if (hwnd != IntPtr.Zero) conn.OwnerHwnd = hwnd;
        if (hwnd != IntPtr.Zero && Win32.GetClientRect(hwnd, out var rc) && rc.Width > 30 && rc.Height > 30)
        {
            if (rc.Width != conn.LastClientWidth || rc.Height != conn.LastClientHeight)
            {
                conn.InvalidateDomBoxCache();
                await RefreshViewportMetricsAsync(conn, hwnd);
                return;
            }
        }

        if ((DateTime.UtcNow - conn.LastMetricsAt).TotalSeconds > 2.0)
        {
            await RefreshViewportMetricsAsync(conn, hwnd);
        }
    }

    private async Task ReceiveLoopAsync(PageConnection conn)
    {
        var buffer = new byte[65536];
        var ms = new MemoryStream();
        try
        {
            while (conn.Socket.State == WebSocketState.Open && !conn.Cts.IsCancellationRequested)
            {
                ms.SetLength(0);
                WebSocketReceiveResult res;
                do
                {
                    res = await conn.Socket.ReceiveAsync(buffer, conn.Cts.Token);
                    if (res.MessageType == WebSocketMessageType.Close) return;
                    ms.Write(buffer, 0, res.Count);
                } while (!res.EndOfMessage);

                using var doc = JsonDocument.Parse(ms.GetBuffer().AsMemory(0, (int)ms.Length));
                var root = doc.RootElement;

                if (root.TryGetProperty("id", out var idEl) && idEl.TryGetInt32(out int id))
                {
                    if (conn.Pending.TryRemove(id, out var tcs))
                    {
                        if (root.TryGetProperty("result", out var resEl))
                            tcs.TrySetResult(resEl.Clone());
                        else
                            tcs.TrySetResult(default);
                    }
                    continue;
                }

                if (!root.TryGetProperty("method", out var mEl)) continue;
                string? method = mEl.GetString();
                string? eventSessionId = root.TryGetProperty("sessionId", out var sidProp) && sidProp.ValueKind == JsonValueKind.String
                    ? sidProp.GetString()
                    : null;

                if (method == "Target.attachedToTarget")
                {
                    if (root.TryGetProperty("params", out var ap) &&
                        ap.TryGetProperty("sessionId", out var newSidEl) &&
                        ap.TryGetProperty("targetInfo", out var ati))
                    {
                        string childSid = newSidEl.GetString() ?? "";
                        string cType = ati.TryGetProperty("type", out var ctEl) ? ctEl.GetString() ?? "" : "";
                        string cUrl = ati.TryGetProperty("url", out var cuEl) ? cuEl.GetString() ?? "" : "";
                        string cTid = ati.TryGetProperty("targetId", out var ctidEl) ? ctidEl.GetString() ?? "" : "";

                        if (!string.IsNullOrEmpty(childSid) && cType == "iframe")
                        {
                            var child = new ChildTargetSession
                            {
                                SessionId = childSid,
                                TargetId = cTid,
                                Type = cType,
                                Url = cUrl,
                            };
                            conn.ChildSessions[childSid] = child;
                            _ = Task.Run(async () =>
                            {
                                if (conn.IsMasterConnection || conn.DebugPort == _watchedMasterPort)
                                    await InitializeMasterChildSessionAsync(conn, child);
                                else
                                    await InitializeSlaveChildSessionAsync(conn, child);
                            });
                        }
                        else if (!string.IsNullOrEmpty(childSid))
                        {
                            // Never hold a debugger attachment on service_worker / shared_worker targets!
                            _ = SendFireAndForgetAsync(conn, "Target.detachFromTarget", new { sessionId = childSid });
                        }
                    }
                    continue;
                }

                if (method == "Target.detachedFromTarget")
                {
                    if (root.TryGetProperty("params", out var dp) &&
                        dp.TryGetProperty("sessionId", out var deadSidEl))
                    {
                        string deadSid = deadSidEl.GetString() ?? "";
                        if (!string.IsNullOrEmpty(deadSid))
                        {
                            conn.ChildSessions.TryRemove(deadSid, out _);
                            if (conn.ActiveChildSessionId == deadSid)
                                conn.ActiveChildSessionId = null;
                        }
                    }
                    continue;
                }

                if (method == "DOM.documentUpdated")
                {
                    if (!string.IsNullOrEmpty(eventSessionId) && conn.ChildSessions.TryGetValue(eventSessionId, out var cs))
                    {
                        cs.CachedDomRootNodeId = 0;
                        cs.CachedElementBoxes.Clear();
                    }
                    else
                    {
                        conn.CachedDomRootNodeId = 0;
                        conn.InvalidateDomBoxCache();
                    }
                    continue;
                }

                if (method is "Target.targetCreated" or "Target.targetInfoChanged" or "Target.targetDestroyed")
                {
                    if (root.TryGetProperty("params", out var tp))
                    {
                        if (method == "Target.targetDestroyed")
                        {
                            if (tp.TryGetProperty("targetId", out var deadIdEl))
                            {
                                string deadId = deadIdEl.GetString() ?? "";
                                if (!string.IsNullOrEmpty(deadId))
                                {
                                    _announcedMasterExtTargetIds.TryRemove(deadId, out _);
                                    if (_masterSidePanelTargetCache.TryGetValue(conn.DebugPort, out var spCache) && spCache.Target.Id == deadId)
                                        _masterSidePanelTargetCache.TryRemove(conn.DebugPort, out _);
                                }
                            }
                            if (conn.SurfaceKind == CdpSurfaceKind.MainTab)
                                conn.NeedsActiveTabCheck = true;
                            continue;
                        }

                        if (tp.TryGetProperty("targetInfo", out var ti) &&
                            ti.TryGetProperty("type", out var tt))
                        {
                            string tType = tt.GetString() ?? "";
                            string tUrl = ti.TryGetProperty("url", out var uEl) ? uEl.GetString() ?? "" : "";
                            string tId = ti.TryGetProperty("targetId", out var tidEl) ? tidEl.GetString() ?? "" : "";
                            string tTitle = ti.TryGetProperty("title", out var ttlEl) ? ttlEl.GetString() ?? "" : "";

                            // Keep attached tab's own title/url fresh so same-tab title changes never trigger false tab-switch checks
                            if (tId == conn.TargetId)
                            {
                                if (!string.IsNullOrWhiteSpace(tTitle))
                                    conn.AttachedTitle = tTitle.Trim();
                                if (!string.IsNullOrEmpty(tUrl))
                                    conn.TargetUrl = tUrl;
                            }

                            // Update child OOPIF URL if it changed dynamically
                            foreach (var cs in conn.ChildSessions.Values)
                            {
                                if (cs.TargetId == tId && !string.IsNullOrEmpty(tUrl))
                                    cs.Url = tUrl;
                            }

                            if (conn.DebugPort == _watchedMasterPort &&
                                conn.SurfaceKind == CdpSurfaceKind.MainTab &&
                                tType is "page" or "app" or "other" &&
                                tUrl.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase) &&
                                !tUrl.StartsWith("chrome-extension://bjdlgjbidlpbjgnpdchafhpmggfffjfi/", StringComparison.OrdinalIgnoreCase) &&
                                !IsOffscreenOrSandboxUrl(tUrl) &&
                                !tUrl.EndsWith("/manifest.json", StringComparison.OrdinalIgnoreCase) &&
                                !string.IsNullOrEmpty(tId))
                            {
                                if (IsSidePanelTargetUrl(tUrl))
                                {
                                    // Note: sidepanel-init.html redirects to sidepanel.html on same targetId — announce once resolved to sidepanel or on first see
                                    bool isFinalSp = !tUrl.Contains("sidepanel-init.html", StringComparison.OrdinalIgnoreCase);
                                    string announceKey = isFinalSp ? $"sp_final:{tId}" : $"sp_init:{tId}";
                                    if (_announcedMasterExtTargetIds.TryAdd(announceKey, 1))
                                    {
                                        var spInfo = new CdpTargetInfo(tId, tType, tTitle, tUrl, $"ws://127.0.0.1:{conn.DebugPort}/devtools/page/{tId}");
                                        _masterSidePanelTargetCache[conn.DebugPort] = (spInfo, Environment.TickCount64);
                                        MasterSidePanelTargetOpened?.Invoke(spInfo);
                                    }
                                }
                                else if (_announcedMasterExtTargetIds.TryAdd(tId, 1))
                                {
                                    string ws = $"ws://127.0.0.1:{conn.DebugPort}/devtools/page/{tId}";
                                    MasterExtensionTargetOpened?.Invoke(new CdpTargetInfo(tId, tType, tTitle, tUrl, ws));
                                }
                            }

                            // Chromium emits targetCreated with url="" first, then populates url in targetInfoChanged!
                            bool isMainTabCandidate = tType == "page" &&
                                                      tId != conn.TargetId &&
                                                      !string.IsNullOrEmpty(tUrl) &&
                                                      !IsAuxiliaryNonTabTargetUrl(tUrl) &&
                                                      !tUrl.EndsWith("/manifest.json", StringComparison.OrdinalIgnoreCase);
                            if (isMainTabCandidate && conn.SurfaceKind == CdpSurfaceKind.MainTab)
                            {
                                if (method == "Target.targetCreated")
                                    Interlocked.Exchange(ref conn.TargetCreatedTick, Environment.TickCount64);
                                conn.NeedsActiveTabCheck = true;
                            }
                        }
                    }
                    continue;
                }

                if (method == "Runtime.executionContextsCleared")
                {
                    if (!string.IsNullOrEmpty(eventSessionId) && conn.ChildSessions.TryGetValue(eventSessionId, out var clearedChild))
                    {
                        clearedChild.MasterIsolatedCtxId = 0;
                        clearedChild.CachedDomRootNodeId = 0;
                        clearedChild.CachedElementBoxes.Clear();
                    }
                    else
                    {
                        conn.MasterMainIsolatedCtxId = 0;
                        conn.CachedDomRootNodeId = 0;
                        conn.InvalidateDomBoxCache();
                        conn.LastResolvedPressCoords = null;
                        conn.LastDispatchedMousePos = null;
                    }
                    continue;
                }

                if (method == "Runtime.executionContextDestroyed" &&
                    root.TryGetProperty("params", out var edParams) &&
                    edParams.TryGetProperty("executionContextId", out var edIdEl) &&
                    edIdEl.TryGetInt32(out int deadCtxId))
                {
                    if (!string.IsNullOrEmpty(eventSessionId) && conn.ChildSessions.TryGetValue(eventSessionId, out var deadChild))
                    {
                        if (deadChild.MasterIsolatedCtxId == deadCtxId)
                            deadChild.MasterIsolatedCtxId = 0;
                    }
                    else if (conn.MasterMainIsolatedCtxId == deadCtxId)
                    {
                        conn.MasterMainIsolatedCtxId = 0;
                    }
                    continue;
                }

                if (method == "Runtime.executionContextCreated" &&
                    (conn.IsMasterConnection || conn.DebugPort == _watchedMasterPort) &&
                    root.TryGetProperty("params", out var ecParams) &&
                    ecParams.TryGetProperty("context", out var ecCtx) &&
                    ecCtx.TryGetProperty("name", out var ecNameEl) &&
                    ecNameEl.GetString() == "am_ime_world" &&
                    ecCtx.TryGetProperty("id", out var ecIdEl) &&
                    ecIdEl.TryGetInt32(out int newCtxId) &&
                    newCtxId > 0)
                {
                    if (!string.IsNullOrEmpty(eventSessionId) && conn.ChildSessions.TryGetValue(eventSessionId, out var ecChild))
                    {
                        ecChild.MasterIsolatedCtxId = newCtxId;
                    }
                    else
                    {
                        string ecFrameId = "";
                        if (ecCtx.TryGetProperty("auxData", out var ecAux) &&
                            ecAux.TryGetProperty("frameId", out var ecFrameEl))
                        {
                            ecFrameId = ecFrameEl.GetString() ?? "";
                        }
                        if (string.IsNullOrEmpty(conn.MainFrameId) || string.IsNullOrEmpty(ecFrameId) ||
                            string.Equals(ecFrameId, conn.MainFrameId, StringComparison.Ordinal))
                        {
                            conn.MasterMainIsolatedCtxId = newCtxId;
                        }
                    }
                    continue;
                }

                if (method == "Page.javascriptDialogOpening")
                {
                    bool isMasterConn = conn.IsMasterConnection || conn.DebugPort == _watchedMasterPort;
                    if (!string.IsNullOrEmpty(eventSessionId) && conn.ChildSessions.TryGetValue(eventSessionId, out var dlgChild))
                        dlgChild.HasOpenJsDialog = true;
                    else
                        conn.HasOpenJsDialog = true;

                    string dialogType = "";
                    if (root.TryGetProperty("params", out var jdParams) &&
                        jdParams.TryGetProperty("type", out var dtEl) &&
                        dtEl.ValueKind == JsonValueKind.String)
                    {
                        dialogType = dtEl.GetString() ?? "";
                    }

                    if (isMasterConn)
                    {
                        MasterJsDialogOpening?.Invoke(conn.SurfaceKind, dialogType, eventSessionId);
                    }
                    else
                    {
                        var pending = Interlocked.Exchange(ref conn.PendingJsDialogResolution, null);
                        if (pending != null && Environment.TickCount64 <= pending.ExpireTick)
                        {
                            object paramObj = pending.PromptText != null
                                ? new { accept = pending.Accept, promptText = pending.PromptText }
                                : (object)new { accept = pending.Accept };
                            string? capturedSid = eventSessionId;
                            _ = Task.Run(() => SendFireAndForgetAsync(conn, "Page.handleJavaScriptDialog", paramObj, capturedSid));
                        }
                    }
                    continue;
                }

                if (method == "Page.javascriptDialogClosed")
                {
                    bool isMasterConn = conn.IsMasterConnection || conn.DebugPort == _watchedMasterPort;
                    if (!string.IsNullOrEmpty(eventSessionId) && conn.ChildSessions.TryGetValue(eventSessionId, out var closedChild))
                        closedChild.HasOpenJsDialog = false;
                    else
                        conn.HasOpenJsDialog = false;

                    if (isMasterConn)
                    {
                        bool result = false;
                        string? userInput = null;
                        if (root.TryGetProperty("params", out var jcParams) && jcParams.ValueKind == JsonValueKind.Object)
                        {
                            if (jcParams.TryGetProperty("result", out var resProp) && resProp.ValueKind == JsonValueKind.True)
                                result = true;
                            if (jcParams.TryGetProperty("userInput", out var uiProp) && uiProp.ValueKind == JsonValueKind.String)
                                userInput = uiProp.GetString();
                        }
                        MasterJsDialogClosed?.Invoke(conn.SurfaceKind, result, userInput, eventSessionId);
                    }
                    continue;
                }

                if (method == "Page.frameNavigated" &&
                    root.TryGetProperty("params", out var fnParams) &&
                    fnParams.TryGetProperty("frame", out var fnFrame) &&
                    fnFrame.TryGetProperty("id", out var fnIdEl))
                {
                    string frameId = fnIdEl.GetString() ?? "";
                    string navUrl = fnFrame.TryGetProperty("url", out var nuEl) ? nuEl.GetString() ?? "" : "";
                    bool isChild = fnFrame.TryGetProperty("parentId", out _);
                    bool isMasterConn = conn.IsMasterConnection || conn.DebugPort == _watchedMasterPort;

                    if (!string.IsNullOrEmpty(eventSessionId) && conn.ChildSessions.TryGetValue(eventSessionId, out var childSess))
                    {
                        childSess.CachedDomRootNodeId = 0;
                        childSess.CachedElementBoxes.Clear();
                        if (!isChild && !string.IsNullOrEmpty(navUrl))
                            childSess.Url = navUrl;

                        if (!isMasterConn)
                        {
                            string capturedSid = eventSessionId;
                            _ = Task.Run(async () =>
                            {
                                await SendFireAndForgetAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, capturedSid);
                            });
                        }
                    }
                    else
                    {
                        conn.CachedDomRootNodeId = 0;
                        conn.InvalidateDomBoxCache();
                        conn.LastResolvedPressCoords = null;
                        conn.LastDispatchedMousePos = null;
                        if (!isChild)
                        {
                            if (!string.IsNullOrEmpty(frameId))
                                conn.MainFrameId = frameId;
                            if (!string.IsNullOrEmpty(navUrl))
                                conn.TargetUrl = navUrl;
                            conn.HasSyncedInitialAutoFocus = false;
                            if (isMasterConn)
                            {
                                conn.HasOpenJsDialog = false;
                                MasterJsDialogReset?.Invoke(conn.SurfaceKind);
                            }
                        }

                        if (!isMasterConn && !isChild)
                        {
                            // Re-assert Blink focus & active lifecycle on Slave after cross-origin navigation!
                            _ = Task.Run(async () =>
                            {
                                await SendFireAndForgetAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true });
                                await SendFireAndForgetAsync(conn, "Page.setWebLifecycleState", new { state = "active" });
                            });
                        }
                    }
                    continue;
                }

                if ((conn.IsMasterConnection || conn.DebugPort == _watchedMasterPort) &&
                    method == "Runtime.bindingCalled" &&
                    root.TryGetProperty("params", out var pEl) &&
                    pEl.TryGetProperty("name", out var nEl) &&
                    nEl.GetString() == MasterImeBindingName &&
                    pEl.TryGetProperty("payload", out var payEl))
                {
                    string? rawPayload = payEl.GetString();
                    if (!string.IsNullOrEmpty(rawPayload) &&
                        NormalizeAndDedupeMasterImePayload(conn, eventSessionId, rawPayload, out string payload))
                    {
                        if (conn.SurfaceKind == CdpSurfaceKind.SidePanel)
                        {
                            var spInfo = new CdpTargetInfo(conn.TargetId, "page", conn.AttachedTitle, conn.TargetUrl, conn.WsUrl);
                            MasterSidePanelImeCommitted?.Invoke(payload, spInfo);
                        }
                        else if (conn.SurfaceKind == CdpSurfaceKind.ExtensionPopup)
                        {
                            var popInfo = new CdpTargetInfo(conn.TargetId, "page", conn.AttachedTitle, conn.TargetUrl, conn.WsUrl);
                            MasterPopupImeCommitted?.Invoke(payload, popInfo);
                        }
                        else
                        {
                            MasterImeCommitted?.Invoke(payload);
                        }
                    }
                }
            }
        }
        catch { }
        finally
        {
            if (conn.IsMasterConnection || conn.DebugPort == _watchedMasterPort)
            {
                conn.HasOpenJsDialog = false;
                MasterJsDialogReset?.Invoke(conn.SurfaceKind);
            }
            foreach (var kv in conn.Pending)
                kv.Value.TrySetCanceled();
        }
    }

    private static bool NormalizeAndDedupeMasterImePayload(
        PageConnection conn,
        string? eventSessionId,
        string rawPayload,
        out string normalizedPayload)
    {
        if (rawPayload.Length >= 4 &&
            (rawPayload[0] == 'C' || rawPayload[0] == 'P' || rawPayload[0] == 'S') &&
            rawPayload[1] == '@')
        {
            int colon = rawPayload.IndexOf(':', 2);
            if (colon > 2 && long.TryParse(rawPayload.AsSpan(2, colon - 2), out long tsTag))
            {
                string rest = rawPayload[(colon + 1)..];
                normalizedPayload = $"{rawPayload[0]}:{rest}";
                string key = $"{eventSessionId ?? ""}|{rawPayload[0]}|{tsTag}|{rest}";
                long now = Environment.TickCount64;
                lock (conn.ImeDedupeLock)
                {
                    if (tsTag > 0 && conn.LastImeEventKey == key && (now - conn.LastImeEventTick) < 1000)
                        return false;
                    conn.LastImeEventKey = key;
                    conn.LastImeEventTick = now;
                }
                return true;
            }
        }
        normalizedPayload = rawPayload;
        return true;
    }

    private static async Task<JsonElement?> SendCommandAsync(
        PageConnection conn,
        string method,
        object? parameters = null,
        int timeoutMs = 1500,
        string? sessionId = null)
    {
        if (conn.Socket.State != WebSocketState.Open) return null;
        int id = Interlocked.Increment(ref conn.NextId);
        var tcs = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        conn.Pending[id] = tcs;

        string payload = string.IsNullOrEmpty(sessionId)
            ? JsonSerializer.Serialize(new { id, method, @params = parameters ?? new { } })
            : JsonSerializer.Serialize(new { id, method, @params = parameters ?? new { }, sessionId });
        byte[] bytes = Encoding.UTF8.GetBytes(payload);

        await conn.SendLock.WaitAsync();
        try
        {
            await conn.Socket.SendAsync(bytes, WebSocketMessageType.Text, true, conn.Cts.Token);
        }
        catch
        {
            conn.Pending.TryRemove(id, out _);
            return null;
        }
        finally
        {
            conn.SendLock.Release();
        }

        using var cts = new CancellationTokenSource(timeoutMs);
        await using var reg = cts.Token.Register(() =>
        {
            if (conn.Pending.TryRemove(id, out var pending))
                pending.TrySetCanceled();
        });

        try
        {
            var result = await tcs.Task;
            Interlocked.Exchange(ref conn.ConsecutiveTimeouts, 0);
            return result;
        }
        catch
        {
            if (Interlocked.Increment(ref conn.ConsecutiveTimeouts) >= 3)
            {
                try { conn.Cts.Cancel(); } catch { }
                try { conn.Socket.Abort(); } catch { }
            }
            return null;
        }
    }

    private static async Task SendFireAndForgetAsync(PageConnection conn, string method, object parameters, string? sessionId = null)
    {
        if (conn.Socket.State != WebSocketState.Open) return;
        int id = Interlocked.Increment(ref conn.NextId);
        string payload = string.IsNullOrEmpty(sessionId)
            ? JsonSerializer.Serialize(new { id, method, @params = parameters })
            : JsonSerializer.Serialize(new { id, method, @params = parameters, sessionId });
        byte[] bytes = Encoding.UTF8.GetBytes(payload);

        await conn.SendLock.WaitAsync();
        try
        {
            await conn.Socket.SendAsync(bytes, WebSocketMessageType.Text, true, conn.Cts.Token);
        }
        catch { }
        finally
        {
            conn.SendLock.Release();
        }
    }

    private static async Task RefreshViewportMetricsAsync(PageConnection conn, IntPtr hwnd = default)
    {
        conn.LastMetricsAt = DateTime.UtcNow;
        if (hwnd != IntPtr.Zero) conn.OwnerHwnd = hwnd;
        if (hwnd != IntPtr.Zero && Win32.GetClientRect(hwnd, out var rc) && rc.Width > 30 && rc.Height > 30)
        {
            conn.LastClientWidth = rc.Width;
            conn.LastClientHeight = rc.Height;
        }

        var res = await SendCommandAsync(conn, "Page.getLayoutMetrics", null, 800);
        if (res is { ValueKind: JsonValueKind.Object } el &&
            el.TryGetProperty("cssLayoutViewport", out var vp))
        {
            if (vp.TryGetProperty("clientWidth", out var w) && w.TryGetDouble(out double cw) && cw > 30)
                conn.CssViewportWidth = cw;
            if (vp.TryGetProperty("clientHeight", out var h) && h.TryGetDouble(out double ch) && ch > 30)
                conn.CssViewportHeight = ch;
        }
    }

    public async Task RefreshActiveTabBindingAsync(int debugPort, IntPtr hwnd = default)
    {
        await EnsureActivePageConnectionAsync(debugPort, hwnd, refreshActiveTab: true);
    }

    /// <summary>
    /// Self-healing warm-up invoked on StartSync and Pause-&gt;Resume:
    /// forces fresh active-tab binding, re-attaches Master IME/dialog hooks, wakes Slave web lifecycle +
    /// focus emulation on main &amp; OOPIF child sessions, and reconciles OOPIF focus from Master
    /// without stealing focus onto arbitrary page inputs.
    /// </summary>
    public async Task HealAndWarmUpTargetAsync(int debugPort, IntPtr hwnd = default, bool isMaster = false)
    {
        if (debugPort <= 0) return;
        try
        {
            if (isMaster)
                _watchedMasterPort = debugPort;

            var conn = await EnsureActivePageConnectionAsync(debugPort, hwnd, refreshActiveTab: true);
            if (conn == null) return;

            conn.PendingJsDialogResolution = null;

            if (isMaster || conn.IsMasterConnection || debugPort == _watchedMasterPort)
            {
                conn.IsMasterConnection = true;
                await AttachMasterImeToConnectionAsync(conn);
                return;
            }

            await SendCommandAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, 400);
            await SendFireAndForgetAsync(conn, "Page.setWebLifecycleState", new { state = "active" });

            foreach (var child in conn.ChildSessions.Values)
            {
                if (child.Type == "iframe" && !string.IsNullOrEmpty(child.SessionId))
                    await SendCommandAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, 350, child.SessionId);
            }

            await ReconcileOopifFocusFromMasterAsync(conn);
            string? sid = GetActiveInputSessionId(conn);
            if (!string.IsNullOrEmpty(sid))
                await SendCommandAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, 350, sid);
        }
        catch { }
    }

    public async Task<string?> GetActiveTabUrlAsync(int debugPort, IntPtr hwnd = default)
    {
        var targets = await GetPageTargetsAsync(debugPort);
        var active = await PickVisibleActiveTargetAsync(debugPort, targets, hwnd);
        return active?.Url;
    }

    // ==================== MOUSE DISPATCH (MAIN VIEWPORT + POPUPS + SIDE PANELS) ====================

    public async Task DispatchSmartMouseAsync(
        int debugPort,
        IntPtr slaveHwnd,
        string type,
        double masterCssX,
        double masterCssY,
        double masterCssW,
        double masterCssH,
        double normX,
        double normY,
        string button,
        int buttonsMask,
        int clickCount,
        int modifiers,
        MasterHitElement? hitElement = null,
        bool isClickReleaseWithoutDrag = false,
        double deltaX = 0,
        double deltaY = 0)
    {
        var conn = await EnsureActivePageConnectionAsync(debugPort, slaveHwnd);
        if (conn == null) return;
        await DispatchSmartMouseOnConnectionAsync(conn, type, masterCssX, masterCssY, masterCssW, masterCssH, normX, normY,
            button, buttonsMask, clickCount, modifiers, hitElement, isClickReleaseWithoutDrag, deltaX, deltaY);
    }

    public async Task DispatchSmartPopupMouseAsync(
        int slavePort,
        uint slavePid,
        IntPtr slaveMainHwnd,
        CdpTargetInfo masterPopupTarget,
        bool preferBubble,
        string type,
        double masterCssX,
        double masterCssY,
        double masterCssW,
        double masterCssH,
        double normX,
        double normY,
        string button,
        int buttonsMask,
        int clickCount,
        int modifiers,
        MasterHitElement? hitElement = null,
        bool isClickReleaseWithoutDrag = false,
        double deltaX = 0,
        double deltaY = 0)
    {
        var conn = await EnsureSlavePopupConnectionAsync(slavePort, slavePid, slaveMainHwnd, masterPopupTarget, preferBubble);
        if (conn == null) return;
        if (conn.OwnerHwnd == IntPtr.Zero) conn.OwnerHwnd = WindowTracker.FindTopSecondaryPopupWindow(slavePid, slaveMainHwnd);
        await DispatchSmartMouseOnConnectionAsync(conn, type, masterCssX, masterCssY, masterCssW, masterCssH, normX, normY,
            button, buttonsMask, clickCount, modifiers, hitElement, isClickReleaseWithoutDrag, deltaX, deltaY);
    }

    public async Task DispatchSmartSidePanelMouseAsync(
        int slavePort,
        uint slavePid,
        IntPtr slaveMainHwnd,
        CdpTargetInfo masterSidePanelTarget,
        string type,
        double masterCssX,
        double masterCssY,
        double masterCssW,
        double masterCssH,
        double normX,
        double normY,
        string button,
        int buttonsMask,
        int clickCount,
        int modifiers,
        MasterHitElement? hitElement = null,
        bool isClickReleaseWithoutDrag = false,
        double deltaX = 0,
        double deltaY = 0)
    {
        var conn = await EnsureSlaveSidePanelConnectionAsync(slavePort, slavePid, slaveMainHwnd, masterSidePanelTarget);
        if (conn == null) return;
        if (slaveMainHwnd != IntPtr.Zero) conn.OwnerHwnd = slaveMainHwnd;
        await DispatchSmartMouseOnConnectionAsync(conn, type, masterCssX, masterCssY, masterCssW, masterCssH, normX, normY,
            button, buttonsMask, clickCount, modifiers, hitElement, isClickReleaseWithoutDrag, deltaX, deltaY);
    }

    private async Task DispatchSmartMouseOnConnectionAsync(
        PageConnection conn,
        string type,
        double masterCssX,
        double masterCssY,
        double masterCssW,
        double masterCssH,
        double normX,
        double normY,
        string button,
        int buttonsMask,
        int clickCount,
        int modifiers,
        MasterHitElement? hitElement,
        bool isClickReleaseWithoutDrag,
        double deltaX,
        double deltaY)
    {
        // MoreLogin-aligned Win32 window-message backend: when enabled, user input goes
        // straight to the slave window via PostMessage/SendMessage instead of CDP Input.*.
        // The backend returns false when the surface cannot be resolved; fall back to CDP.
        //
        // Wheel is deliberately kept on the CDP path: CDP Input.dispatchMouseEvent(mouseWheel)
        // carries an absolute CSS-pixel delta shared by every slave, whereas WM_MOUSEWHEEL sends
        // wheel notches that each Chromium converts with its own scroll settings/viewport, and
        // the 20ms per-slave merge changes animation cadence. Keeping wheel on CDP restores the
        // original uniform, no-drop scrolling for both full-Win32 and Hybrid modes.
        bool useWin32Mouse = Win32Backend != null &&
            (Win32Backend.IsFullWin32Mode ? type != "mouseWheel" : type == "mouseMoved");
        if (useWin32Mouse && TryGetInputSurface(conn) is { } w32Surface)
        {
            if (Win32Backend!.DispatchMouse(w32Surface, type, normX, normY, button, buttonsMask, clickCount, modifiers, deltaX, deltaY))
            {
                conn.HasSyncedInitialAutoFocus = true;
                return;
            }
        }

        if (type == "mousePressed")
        {
            conn.HasSyncedInitialAutoFocus = true;
            // Ensure focus emulation is enabled on BOTH parent main frame AND any attached OOPIF sessions before click!
            await SendFireAndForgetAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true });
            foreach (var cs in conn.ChildSessions.Values)
            {
                if (cs.Type == "iframe")
                    await SendFireAndForgetAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, cs.SessionId);
            }
        }

        if (type == "mouseWheel")
            conn.InvalidateDomBoxCache();

        double x, y;
        bool sameViewportSize = masterCssW > 30 && masterCssH > 30 &&
                                Math.Abs(conn.CssViewportWidth - masterCssW) <= 8 &&
                                Math.Abs(conn.CssViewportHeight - masterCssH) <= 8;

        if (type == "mouseReleased" && isClickReleaseWithoutDrag && conn.LastResolvedPressCoords is { } lastPt)
        {
            (x, y) = lastPt;
            conn.LastResolvedPressCoords = null;
        }
        else if (hitElement != null && (type == "mousePressed" || (type == "mouseMoved" && buttonsMask == 0)))
        {
            var domCoords = await TryResolveSlaveElementCoordsCdpDomAsync(conn, hitElement, allowScrollIntoView: type == "mousePressed");
            if (domCoords is { } dc)
            {
                (x, y) = dc;
            }
            else if (sameViewportSize)
            {
                x = Math.Clamp(masterCssX, 0, conn.CssViewportWidth);
                y = Math.Clamp(masterCssY, 0, conn.CssViewportHeight);
            }
            else
            {
                x = Math.Clamp(normX, 0.0, 1.0) * conn.CssViewportWidth;
                y = Math.Clamp(normY, 0.0, 1.0) * conn.CssViewportHeight;
            }

            if (type == "mousePressed")
                conn.LastResolvedPressCoords = (x, y);
        }
        else if (sameViewportSize)
        {
            if (type == "mousePressed") conn.ActiveChildSessionId = null;
            x = Math.Clamp(masterCssX, 0, conn.CssViewportWidth);
            y = Math.Clamp(masterCssY, 0, conn.CssViewportHeight);
            if (type == "mousePressed") conn.LastResolvedPressCoords = (x, y);
        }
        else
        {
            if (type == "mousePressed") conn.ActiveChildSessionId = null;
            x = Math.Clamp(normX, 0.0, 1.0) * conn.CssViewportWidth;
            y = Math.Clamp(normY, 0.0, 1.0) * conn.CssViewportHeight;
            if (type == "mousePressed") conn.LastResolvedPressCoords = (x, y);
        }

        if (type == "mouseWheel")
        {
            await SendFireAndForgetAsync(conn, "Input.dispatchMouseEvent", new
            {
                type = "mouseWheel",
                x = Math.Round(x, 1),
                y = Math.Round(y, 1),
                modifiers,
                deltaX,
                deltaY,
                pointerType = "mouse",
            });
        }
        else
        {
            double rx = Math.Round(x, 1);
            double ry = Math.Round(y, 1);

            // Before first mousePressed on a target coordinate (e.g. fresh page, after ClearSurfaceHoverAsync(-5,-5),
            // or when hover moves were skipped), prime Chromium's pointer position with mouseMoved(rx, ry) so
            // pointerenter/mouseenter/:hover/hit-test state is guaranteed active before mousedown/click!
            if (type == "mousePressed")
            {
                long nowTick = Environment.TickCount64;
                bool needsPrimeMove = conn.LastDispatchedMousePos is not { } prevPos ||
                                      nowTick - prevPos.Tick > 1500 ||
                                      Math.Abs(prevPos.X - rx) > 2.0 ||
                                      Math.Abs(prevPos.Y - ry) > 2.0;
                if (needsPrimeMove)
                {
                    await SendFireAndForgetAsync(conn, "Input.dispatchMouseEvent", new
                    {
                        type = "mouseMoved",
                        x = rx,
                        y = ry,
                        button = "none",
                        buttons = 0,
                        clickCount = 0,
                        modifiers,
                        pointerType = "mouse",
                    });
                }
            }

            await SendFireAndForgetAsync(conn, "Input.dispatchMouseEvent", new
            {
                type,
                x = rx,
                y = ry,
                button,
                buttons = buttonsMask,
                clickCount,
                modifiers,
                pointerType = "mouse",
            });
            conn.LastDispatchedMousePos = (rx, ry, Environment.TickCount64);
        }
    }

    public Task DispatchProportionalMouseAsync(
        int debugPort,
        IntPtr slaveHwnd,
        string type,
        double normX,
        double normY,
        string button,
        int buttonsMask,
        int clickCount,
        int modifiers,
        double deltaX = 0,
        double deltaY = 0)
        => DispatchSmartMouseAsync(debugPort, slaveHwnd, type, 0, 0, 0, 0, normX, normY, button, buttonsMask, clickCount, modifiers, null, false, deltaX, deltaY);

    // ==================== KEYBOARD, PASTE & TEXT INPUT (MAIN + POPUPS + SIDE PANELS + OOPIF) ====================

    private static string? GetActiveInputSessionId(PageConnection conn)
    {
        string? sid = conn.ActiveChildSessionId;
        if (!string.IsNullOrEmpty(sid) && conn.ChildSessions.ContainsKey(sid))
            return sid;
        return null;
    }

    /// <summary>
    /// On pages hosting persistent OOPIFs (such as OKX Wallet's ses.html inside sidepanel.html / fullscreen.html / popup.html),
    /// keeps Slave's active frame &amp; auto-focused input synchronized whenever Master transitions between parent routes (#/)
    /// and SES OOPIF routes (#/unlock, #/send, #/import-...) even without a direct mouse click on the input!
    /// Zero overhead on normal pages that have no OOPIF child sessions.
    /// </summary>
    private async Task ReconcileOopifFocusFromMasterAsync(PageConnection slaveConn)
    {
        if (slaveConn.IsMasterConnection || _watchedMasterPort <= 0 || slaveConn.DebugPort == _watchedMasterPort)
            return;

        var dict = slaveConn.SurfaceKind switch
        {
            CdpSurfaceKind.ExtensionPopup => _popupConnections,
            CdpSurfaceKind.SidePanel => _sidePanelConnections,
            _ => _connections,
        };

        if (!dict.TryGetValue(_watchedMasterPort, out var mConn) || mConn.Socket.State != WebSocketState.Open)
            return;

        bool hasIframe = slaveConn.ChildSessions.Values.Any(c => c.Type == "iframe") ||
                         mConn.ChildSessions.Values.Any(c => c.Type == "iframe");
        if (!hasIframe)
            return;

        long now = Environment.TickCount64;
        if (now - slaveConn.LastOopifFocusProbeTick < 120)
            return;
        slaveConn.LastOopifFocusProbeTick = now;

        try
        {
            if (!mConn.MasterImeAttached || mConn.MasterMainIsolatedCtxId <= 0)
                return;

            string activeSel = await EvalStringInContextAsync(mConn, "window.__amActiveInputSel ? window.__amActiveInputSel() : ''", mConn.MasterMainIsolatedCtxId, null, 160);
            if (string.IsNullOrWhiteSpace(activeSel))
                return;

            if (activeSel.StartsWith("IFRAME|", StringComparison.Ordinal))
            {
                var sp = activeSel.Split('|', 3);
                string iframeSrc = sp.Length >= 2 ? sp[1] : "";
                string iframeSel = sp.Length >= 3 ? sp[2] : "";
                var mChild = MatchChildIframeSession(mConn, iframeSrc);
                var sChild = MatchChildIframeSession(slaveConn, iframeSrc);
                if (mChild == null || sChild == null) return;

                if (!mChild.MasterImeAttached || mChild.MasterIsolatedCtxId <= 0)
                    await InitializeMasterChildSessionAsync(mConn, mChild);
                if (mChild.MasterIsolatedCtxId <= 0) return;

                string childActiveSel = await EvalStringInContextAsync(mConn, "window.__amActiveInputSel ? window.__amActiveInputSel() : ''", mChild.MasterIsolatedCtxId, mChild.SessionId, 160);
                string focusKey = $"OOP:{sChild.SessionId}:{childActiveSel}";
                if (slaveConn.ActiveChildSessionId == sChild.SessionId &&
                    string.Equals(slaveConn.LastSyncedFocusKey, focusKey, StringComparison.Ordinal))
                {
                    return;
                }

                slaveConn.ActiveChildSessionId = sChild.SessionId;
                slaveConn.LastSyncedFocusKey = focusKey;

                if (!string.IsNullOrWhiteSpace(childActiveSel) && !childActiveSel.StartsWith("IFRAME|", StringComparison.Ordinal))
                {
                    await SendFireAndForgetAsync(slaveConn, "Emulation.setFocusEmulationEnabled", new { enabled = true });
                    await SendFireAndForgetAsync(slaveConn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, sChild.SessionId);
                    if (!string.IsNullOrEmpty(iframeSel))
                    {
                        int pRoot = slaveConn.CachedDomRootNodeId > 0 ? slaveConn.CachedDomRootNodeId : await FetchDomRootNodeIdAsync(slaveConn);
                        if (pRoot > 0)
                        {
                            int ifNode = await QueryDomSelectorNodeIdAsync(slaveConn, pRoot, iframeSel);
                            if (ifNode > 0) await SendCommandAsync(slaveConn, "DOM.focus", new { nodeId = ifNode }, 180);
                        }
                    }
                    int cRoot = sChild.CachedDomRootNodeId > 0 ? sChild.CachedDomRootNodeId : await FetchDomRootNodeIdAsync(slaveConn, sChild.SessionId, sChild);
                    if (cRoot > 0)
                    {
                        int cNode = await QueryDomSelectorNodeIdAsync(slaveConn, cRoot, childActiveSel, sChild.SessionId);
                        if (cNode > 0) await SendCommandAsync(slaveConn, "DOM.focus", new { nodeId = cNode }, 180, sChild.SessionId);
                    }
                }
            }
            else
            {
                string focusKey = $"MAIN:{activeSel}";
                bool wasInOopif = slaveConn.ActiveChildSessionId != null;
                slaveConn.ActiveChildSessionId = null;

                if (wasInOopif || !string.Equals(slaveConn.LastSyncedFocusKey, focusKey, StringComparison.Ordinal))
                {
                    slaveConn.LastSyncedFocusKey = focusKey;
                    if (wasInOopif || !slaveConn.HasSyncedInitialAutoFocus)
                    {
                        int rootId = slaveConn.CachedDomRootNodeId > 0 ? slaveConn.CachedDomRootNodeId : await FetchDomRootNodeIdAsync(slaveConn);
                        if (rootId > 0)
                        {
                            int nodeId = await QueryDomSelectorNodeIdAsync(slaveConn, rootId, activeSel);
                            if (nodeId > 0)
                            {
                                await SendFireAndForgetAsync(slaveConn, "Emulation.setFocusEmulationEnabled", new { enabled = true });
                                await SendCommandAsync(slaveConn, "DOM.focus", new { nodeId }, 180);
                                slaveConn.HasSyncedInitialAutoFocus = true;
                            }
                        }
                    }
                }
            }
        }
        catch { }
    }

    public async Task InsertTextAsync(int debugPort, string text, Func<int>? perCharDelaySampler = null, bool clearFirst = false, IntPtr hwnd = default, bool preferCdp = false)
    {
        var conn = await EnsureActivePageConnectionAsync(debugPort, hwnd, refreshActiveTab: clearFirst);
        if (conn == null) return;
        await ReconcileOopifFocusFromMasterAsync(conn);
        await InsertTextOnConnectionAsync(conn, text, perCharDelaySampler, clearFirst, isMaster: debugPort == _watchedMasterPort, preferCdp: preferCdp);
    }

    public async Task InsertPopupTextAsync(
        int targetPort,
        uint targetPid,
        IntPtr targetMainHwnd,
        CdpTargetInfo masterPopupTarget,
        bool preferBubble,
        string text,
        Func<int>? perCharDelaySampler = null,
        bool clearFirst = false,
        bool preferCdp = false)
    {
        PageConnection? conn = targetPort == _watchedMasterPort
            ? await EnsurePopupConnectionToTargetAsync(targetPort, masterPopupTarget, WindowTracker.FindTopSecondaryPopupWindow(targetPid, targetMainHwnd), isMaster: true)
            : await EnsureSlavePopupConnectionAsync(targetPort, targetPid, targetMainHwnd, masterPopupTarget, preferBubble);

        if (conn == null) return;
        if (targetPort != _watchedMasterPort && !conn.HasSyncedInitialAutoFocus && _watchedMasterPort > 0)
        {
            await SyncPopupAutoFocusFromMasterAsync(_watchedMasterPort, IntPtr.Zero, masterPopupTarget, conn);
        }
        await ReconcileOopifFocusFromMasterAsync(conn);
        await InsertTextOnConnectionAsync(conn, text, perCharDelaySampler, clearFirst, isMaster: targetPort == _watchedMasterPort, preferCdp: preferCdp);
    }

    public async Task InsertSidePanelTextAsync(
        int targetPort,
        uint targetPid,
        IntPtr targetMainHwnd,
        CdpTargetInfo masterSidePanelTarget,
        string text,
        Func<int>? perCharDelaySampler = null,
        bool clearFirst = false,
        bool preferCdp = false)
    {
        PageConnection? conn = targetPort == _watchedMasterPort
            ? await EnsureSidePanelConnectionToTargetAsync(targetPort, masterSidePanelTarget, isMaster: true)
            : await EnsureSlaveSidePanelConnectionAsync(targetPort, targetPid, targetMainHwnd, masterSidePanelTarget);

        if (conn == null) return;
        if (targetPort != _watchedMasterPort && !conn.HasSyncedInitialAutoFocus && _watchedMasterPort > 0)
        {
            await SyncSidePanelAutoFocusFromMasterAsync(_watchedMasterPort, masterSidePanelTarget, conn);
        }
        await ReconcileOopifFocusFromMasterAsync(conn);
        await InsertTextOnConnectionAsync(conn, text, perCharDelaySampler, clearFirst, isMaster: targetPort == _watchedMasterPort, preferCdp: preferCdp);
    }

    /// <summary>
    /// Dispatches native Blink C++ Paste command (commands: ["paste"]) so both regular inputs AND multi-box ClipboardEvent('paste')
    /// handlers (such as OKX Wallet 12/24-word seed phrase import &amp; 6-digit OTP inputs!) split pasted text natively with zero Slave JS!
    /// </summary>
    public async Task DispatchPasteAsync(int debugPort, IntPtr hwnd = default, string? clipboardText = null)
    {
        var conn = await EnsureActivePageConnectionAsync(debugPort, hwnd);
        if (conn == null) return;
        await ReconcileOopifFocusFromMasterAsync(conn);
        await DispatchPasteOnConnectionAsync(conn, clipboardText);
    }

    public async Task DispatchPopupPasteAsync(
        int slavePort,
        uint slavePid,
        IntPtr slaveMainHwnd,
        CdpTargetInfo masterPopupTarget,
        bool preferBubble,
        string? clipboardText = null)
    {
        var conn = await EnsureSlavePopupConnectionAsync(slavePort, slavePid, slaveMainHwnd, masterPopupTarget, preferBubble);
        if (conn == null) return;
        if (conn.OwnerHwnd == IntPtr.Zero) conn.OwnerHwnd = WindowTracker.FindTopSecondaryPopupWindow(slavePid, slaveMainHwnd);
        if (!conn.HasSyncedInitialAutoFocus && _watchedMasterPort > 0)
            await SyncPopupAutoFocusFromMasterAsync(_watchedMasterPort, IntPtr.Zero, masterPopupTarget, conn);
        await ReconcileOopifFocusFromMasterAsync(conn);
        await DispatchPasteOnConnectionAsync(conn, clipboardText);
    }

    public async Task DispatchSidePanelPasteAsync(
        int slavePort,
        uint slavePid,
        IntPtr slaveMainHwnd,
        CdpTargetInfo masterSidePanelTarget,
        string? clipboardText = null)
    {
        var conn = await EnsureSlaveSidePanelConnectionAsync(slavePort, slavePid, slaveMainHwnd, masterSidePanelTarget);
        if (conn == null) return;
        if (slaveMainHwnd != IntPtr.Zero) conn.OwnerHwnd = slaveMainHwnd;
        if (!conn.HasSyncedInitialAutoFocus && _watchedMasterPort > 0)
            await SyncSidePanelAutoFocusFromMasterAsync(_watchedMasterPort, masterSidePanelTarget, conn);
        await ReconcileOopifFocusFromMasterAsync(conn);
        await DispatchPasteOnConnectionAsync(conn, clipboardText);
    }

    private async Task DispatchPasteOnConnectionAsync(PageConnection conn, string? clipboardText)
    {
        // In Hybrid mode, ALWAYS use the CDP single-clipboard-read path so multi-process
        // OpenClipboard() contention and background AttachThreadInput failures never drop pastes.
        // Full Win32 mode keeps Win32 Ctrl+V except when OOPIF / extension / multiline fallback applies.
        bool useWin32Paste = Win32Backend != null &&
            Win32Backend.IsFullWin32Mode &&
            !ShouldUseCdpText(conn, clipboardText ?? string.Empty, clearFirst: false);
        if (useWin32Paste && TryGetInputSurface(conn) is { } w32PasteSurface)
        {
            if (Win32Backend!.SendPaste(w32PasteSurface)) return;
        }

        // Primary rock-solid path (same CDP Input.insertText engine as BatchInput!):
        // Avoids Windows OpenClipboard() multi-process lock contention when 5-50 Chromium slaves
        // simultaneously execute Ctrl+V, which previously caused random slaves to drop the paste!
        if (!string.IsNullOrEmpty(clipboardText))
        {
            await InsertTextOnConnectionAsync(conn, clipboardText, perCharDelaySampler: null, clearFirst: false, isMaster: false);
            return;
        }

        // Fallback only when clipboard contains non-text content (e.g., images)
        string? sid = GetActiveInputSessionId(conn);
        await SendFireAndForgetAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true });
        if (!string.IsNullOrEmpty(sid))
            await SendFireAndForgetAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, sid);

        await SendFireAndForgetAsync(conn, "Input.dispatchKeyEvent", new
        {
            type = "rawKeyDown",
            windowsVirtualKeyCode = 0x56,
            nativeVirtualKeyCode = 0x56,
            key = "v",
            code = "KeyV",
            modifiers = 2,
            commands = new[] { "paste" },
        }, sid);

        await SendFireAndForgetAsync(conn, "Input.dispatchKeyEvent", new
        {
            type = "keyUp",
            windowsVirtualKeyCode = 0x56,
            nativeVirtualKeyCode = 0x56,
            key = "v",
            code = "KeyV",
            modifiers = 2,
        }, sid);
    }

    private static bool LooksLikeMultiWordMnemonic(string text)
    {
        if (string.IsNullOrWhiteSpace(text) || !text.Contains(' ')) return false;
        var parts = text.Trim().Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
        return parts.Length is 12 or 15 or 18 or 21 or 24 && parts.All(w => w.All(char.IsLetter));
    }

    /// <summary>
    /// Decides whether text input must use the original CDP Input.insertText path instead of the
    /// Win32 WM_CHAR backend. WM_CHAR only reaches the top-level Chrome_RenderWidgetHostHWND, so it
    /// cannot target OOPIF child sessions, extension pages (OKX Wallet mnemonic/OTP inputs) or
    /// inputs that need a single whole-string insertText event. Those cases keep the proven CDP path.
    /// </summary>
    private static bool ShouldUseCdpText(PageConnection conn, string text, bool clearFirst)
    {
        // Clearing via Ctrl+A/Delete is unreliable on background windows; the CDP clear path is exact.
        if (clearFirst) return true;
        // Extension pages: chrome-extension://.../fullscreen.html (OKX Wallet etc.) rely on native
        // paste/insertText semantics and OOPIF focus routing.
        if (conn.TargetUrl.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase)) return true;
        // Any cross-origin iframe (OOPIF) or currently active child session needs child-session routing.
        if (!string.IsNullOrEmpty(conn.ActiveChildSessionId)) return true;
        if (conn.ChildSessions.Values.Any(c => c.Type == "iframe")) return true;
        // Surrogate pairs (emoji) and control characters: CDP insertText handles full runes reliably.
        foreach (char ch in text)
        {
            if (char.IsSurrogate(ch) || ch == '\r' || ch == '\n' || ch == '\t') return true;
        }
        return false;
    }

    private async Task InsertTextOnConnectionAsync(
        PageConnection conn,
        string text,
        Func<int>? perCharDelaySampler,
        bool clearFirst,
        bool isMaster,
        bool preferCdp = false)
    {
        // MoreLogin text input: WM_CHAR per character (Unicode) to the slave window; clearFirst = Ctrl+A + Delete.
        // Batch input and OOPIF/extension/multiline cases use the original CDP Input.insertText path (see ShouldUseCdpText).
        bool forceCdpText = preferCdp || ShouldUseCdpText(conn, text, clearFirst);
        if (!forceCdpText && Win32Backend != null && TryGetInputSurface(conn) is { } w32TextSurface)
        {
            if (await Win32Backend.SendTextAsync(w32TextSurface, text, perCharDelaySampler, clearFirst)) return;
        }

        string? sid = GetActiveInputSessionId(conn);
        if (!isMaster || clearFirst)
        {
            await SendCommandAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, 400);
            if (!string.IsNullOrEmpty(sid))
                await SendCommandAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, 400, sid);
        }

        if (clearFirst)
        {
            await ClearFocusedInputAsync(conn, sid, forceCdp: forceCdpText);
            await Task.Delay(25);
        }

        if (string.IsNullOrEmpty(text)) return;

        // Support BatchInputDialog ("不同文本") distinct 12/24-word seed phrase import inside local chrome-extension:// wallet UIs!
        if (conn.TargetUrl.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase) &&
            LooksLikeMultiWordMnemonic(text))
        {
            string escaped = JsonSerializer.Serialize(text);
            string pasteCheckExpr = $@"(() => {{
                const a = document.activeElement;
                if (!a || a.tagName !== 'INPUT') return 'FALLBACK';
                const dt = new DataTransfer();
                dt.setData('text/plain', {escaped});
                const ev = new ClipboardEvent('paste', {{ bubbles: true, cancelable: true, clipboardData: dt }});
                a.dispatchEvent(ev);
                return (ev.defaultPrevented || a.value.length > 0) ? 'PASTED' : 'FALLBACK';
            }})()";
            var pasteRes = await SendCommandAsync(conn, "Runtime.evaluate", new { expression = pasteCheckExpr, returnByValue = true }, 400, sid);
            if (pasteRes is { ValueKind: JsonValueKind.Object } pr &&
                pr.TryGetProperty("result", out var inner) &&
                inner.TryGetProperty("value", out var v) &&
                v.GetString() == "PASTED")
            {
                return;
            }
        }

        if (perCharDelaySampler == null)
        {
            if (clearFirst)
                await SendCommandAsync(conn, "Input.insertText", new { text }, 800, sid);
            else
                await SendFireAndForgetAsync(conn, "Input.insertText", new { text }, sid);
        }
        else
        {
            foreach (var rune in text.EnumerateRunes())
            {
                await SendCommandAsync(conn, "Input.insertText", new { text = rune.ToString() }, 800, sid);
                int d = perCharDelaySampler();
                if (d > 0) await Task.Delay(d);
            }
        }
    }

    public async Task ClearFocusedFieldAsync(int debugPort, IntPtr hwnd = default)
    {
        var conn = await EnsureActivePageConnectionAsync(debugPort, hwnd, refreshActiveTab: true);
        if (conn != null) await ClearFocusedInputAsync(conn, GetActiveInputSessionId(conn));
    }

    private async Task ClearFocusedInputAsync(PageConnection conn, string? sessionId = null, bool forceCdp = false)
    {
        // Win32 mode: MoreLogin inputValue clears via Ctrl+A + Delete window messages.
        if (!forceCdp && Win32Backend != null && TryGetInputSurface(conn) is { } w32ClearSurface)
        {
            if (Win32Backend.SendSpecialKey(w32ClearSurface, 0x41, 2, new[] { "selectAll" })) { await Task.Delay(20); Win32Backend.SendSpecialKey(w32ClearSurface, 0x2E, 0, null); return; }
        }
        // Step 1: Ensure a visible editable element is focused, then select-all & execCommand('delete')
        // with userGesture=true. Never mutate prototype setters inside isolated world (that bypasses
        // React's main-world _valueTracker and tricks Step 2 into skipping native key deletion).
        const string selectAndDeleteExpr = @"(() => {
            try {
                const isEditable = (el) => {
                    if (!el) return false;
                    const t = el.tagName;
                    return ((t === 'INPUT' || t === 'TEXTAREA') && !el.disabled && !el.readOnly) || !!el.isContentEditable;
                };
                const isVisible = (el) => {
                    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
                    const r = el.getBoundingClientRect();
                    if (r.width <= 0 || r.height <= 0) return false;
                    const st = getComputedStyle(el);
                    return st.visibility !== 'hidden' && st.display !== 'none';
                };
                const findTarget = () => {
                    let d = document, a = d.activeElement;
                    for (let i = 0; i < 8 && a; i++) {
                        if (a.shadowRoot && a.shadowRoot.activeElement) { a = a.shadowRoot.activeElement; continue; }
                        if (a.tagName === 'IFRAME') {
                            try { if (a.contentDocument && a.contentDocument.activeElement) { d = a.contentDocument; a = d.activeElement; continue; } } catch (_) {}
                        }
                        break;
                    }
                    if (isEditable(a) && a !== d.body && a !== d.documentElement) return { d, a };
                    const cands = document.querySelectorAll('input:not([type=""hidden""]):not([type=""checkbox""]):not([type=""radio""]):not([type=""button""]):not([type=""submit""]):not([type=""reset""]):not([type=""file""]):not([disabled]), textarea:not([disabled]), [contenteditable=""true""]');
                    for (const c of cands) {
                        if (isEditable(c) && isVisible(c)) return { d: document, a: c };
                    }
                    return null;
                };
                const found = findTarget();
                if (!found) return 'NONE';
                const { d, a } = found;
                if (typeof a.focus === 'function') a.focus({ preventScroll: true });
                const curLen = () => (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')
                    ? String(a.value || '').length
                    : String(a.textContent || '').length;
                if (curLen() === 0) return 'EMPTY';
                if (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') {
                    try { if (typeof a.select === 'function') a.select(); } catch (_) {}
                    try { if (typeof a.setSelectionRange === 'function') a.setSelectionRange(0, String(a.value || '').length); } catch (_) {}
                    let ok = false;
                    try { ok = d.execCommand('selectAll', false) && d.execCommand('delete', false); } catch (_) {}
                    return (ok && curLen() === 0) ? 'EMPTY' : 'NONEMPTY';
                }
                try {
                    const r = d.createRange();
                    r.selectNodeContents(a);
                    const sel = (d.defaultView || window).getSelection();
                    if (sel) { sel.removeAllRanges(); sel.addRange(r); }
                    d.execCommand('delete', false);
                } catch (_) {}
                return curLen() === 0 ? 'EMPTY' : 'NONEMPTY';
            } catch (_) { return 'NONEMPTY'; }
        })()";

        string? domStatus = await EvaluateInIsolatedWorldAsync(conn, sessionId, "__amBatchFocus", selectAndDeleteExpr, 500, userGesture: true);
        if (domStatus == "EMPTY") return;

        // Step 2: Native Blink C++ selectAll + deleteBackward/deleteForward key commands.
        await SendCommandAsync(conn, "Input.dispatchKeyEvent", new
        {
            type = "rawKeyDown",
            windowsVirtualKeyCode = 0x41,
            nativeVirtualKeyCode = 0x41,
            code = "KeyA",
            key = "a",
            modifiers = 2,
            commands = new[] { "selectAll" },
        }, 400, sessionId);
        await SendCommandAsync(conn, "Input.dispatchKeyEvent", new { type = "keyUp", windowsVirtualKeyCode = 0x41, nativeVirtualKeyCode = 0x41, code = "KeyA", key = "a", modifiers = 2 }, 400, sessionId);
        await SendCommandAsync(conn, "Input.dispatchKeyEvent", new
        {
            type = "rawKeyDown",
            windowsVirtualKeyCode = 0x08,
            nativeVirtualKeyCode = 0x08,
            code = "Backspace",
            key = "Backspace",
            commands = new[] { "deleteBackward" },
        }, 400, sessionId);
        await SendCommandAsync(conn, "Input.dispatchKeyEvent", new { type = "keyUp", windowsVirtualKeyCode = 0x08, nativeVirtualKeyCode = 0x08, code = "Backspace", key = "Backspace" }, 400, sessionId);
        await SendCommandAsync(conn, "Input.dispatchKeyEvent", new
        {
            type = "rawKeyDown",
            windowsVirtualKeyCode = 0x2E,
            nativeVirtualKeyCode = 0x2E,
            code = "Delete",
            key = "Delete",
            commands = new[] { "deleteForward" },
        }, 400, sessionId);
        await SendCommandAsync(conn, "Input.dispatchKeyEvent", new { type = "keyUp", windowsVirtualKeyCode = 0x2E, nativeVirtualKeyCode = 0x2E, code = "Delete", key = "Delete" }, 400, sessionId);
        await Task.Delay(15);

        // Step 3: Main-world verification & controlled-input fallback (resets React _valueTracker
        // and calls page's native prototype value setter when frameworks intercept key deletion).
        const string mainWorldFallbackExpr = @"(() => {
            try {
                let d = document, a = d.activeElement;
                for (let i = 0; i < 8 && a; i++) {
                    if (a.shadowRoot && a.shadowRoot.activeElement) { a = a.shadowRoot.activeElement; continue; }
                    if (a.tagName === 'IFRAME') {
                        try { if (a.contentDocument && a.contentDocument.activeElement) { d = a.contentDocument; a = d.activeElement; continue; } } catch (_) {}
                    }
                    break;
                }
                if (!a || a === d.body || a === d.documentElement) return 'NONE';
                const tag = a.tagName;
                if ((tag === 'INPUT' || tag === 'TEXTAREA') && !a.disabled && !a.readOnly) {
                    if (String(a.value || '').length === 0) return 'EMPTY';
                    try { if (a._valueTracker && typeof a._valueTracker.setValue === 'function') a._valueTracker.setValue('__mlio_force_clear__'); } catch (_) {}
                    const win = d.defaultView || window;
                    const proto = tag === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
                    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
                    if (setter) setter.call(a, '');
                    else a.value = '';
                    a.dispatchEvent(new win.InputEvent('input', { bubbles: true, cancelable: true, inputType: 'deleteContentBackward', data: null }));
                    a.dispatchEvent(new win.Event('change', { bubbles: true }));
                    return String(a.value || '').length === 0 ? 'FORCED' : 'FAILED';
                }
                if (a.isContentEditable && (a.textContent || '').length > 0) {
                    try {
                        const r = d.createRange();
                        r.selectNodeContents(a);
                        const sel = (d.defaultView || window).getSelection();
                        if (sel) { sel.removeAllRanges(); sel.addRange(r); }
                        d.execCommand('delete', false);
                    } catch (_) {}
                    if ((a.textContent || '').length > 0) {
                        a.textContent = '';
                        const win = d.defaultView || window;
                        a.dispatchEvent(new win.InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward', data: null }));
                    }
                    return (a.textContent || '').length === 0 ? 'FORCED' : 'FAILED';
                }
                return 'EMPTY';
            } catch (_) { return 'ERR'; }
        })()";

        await SendCommandAsync(conn, "Runtime.evaluate", new
        {
            expression = mainWorldFallbackExpr,
            returnByValue = true,
            userGesture = true,
        }, 400, sessionId);
    }

    public async Task DispatchSpecialKeyAsync(int debugPort, int vkCode, string key, string code, int modifiers, string[]? commands = null, IntPtr hwnd = default, bool preferCdp = false)
    {
        var conn = await EnsureActivePageConnectionAsync(debugPort, hwnd);
        if (conn == null) return;
        await ReconcileOopifFocusFromMasterAsync(conn);
        await DispatchSpecialKeyOnConnectionAsync(conn, vkCode, key, code, modifiers, commands, preferCdp: preferCdp);
    }

    public async Task DispatchPopupSpecialKeyAsync(
        int targetPort,
        uint targetPid,
        IntPtr targetMainHwnd,
        CdpTargetInfo masterPopupTarget,
        bool preferBubble,
        int vkCode,
        string key,
        string code,
        int modifiers,
        string[]? commands = null,
        bool preferCdp = false)
    {
        PageConnection? conn = targetPort == _watchedMasterPort
            ? await EnsurePopupConnectionToTargetAsync(targetPort, masterPopupTarget, WindowTracker.FindTopSecondaryPopupWindow(targetPid, targetMainHwnd), isMaster: true)
            : await EnsureSlavePopupConnectionAsync(targetPort, targetPid, targetMainHwnd, masterPopupTarget, preferBubble);
        if (conn == null) return;
        await ReconcileOopifFocusFromMasterAsync(conn);
        await DispatchSpecialKeyOnConnectionAsync(conn, vkCode, key, code, modifiers, commands, preferCdp: preferCdp);
    }

    public async Task DispatchSidePanelSpecialKeyAsync(
        int targetPort,
        uint targetPid,
        IntPtr targetMainHwnd,
        CdpTargetInfo masterSidePanelTarget,
        int vkCode,
        string key,
        string code,
        int modifiers,
        string[]? commands = null,
        bool preferCdp = false)
    {
        PageConnection? conn = targetPort == _watchedMasterPort
            ? await EnsureSidePanelConnectionToTargetAsync(targetPort, masterSidePanelTarget, isMaster: true)
            : await EnsureSlaveSidePanelConnectionAsync(targetPort, targetPid, targetMainHwnd, masterSidePanelTarget);
        if (conn == null) return;
        if (targetPort != _watchedMasterPort && !conn.HasSyncedInitialAutoFocus && _watchedMasterPort > 0)
            await SyncSidePanelAutoFocusFromMasterAsync(_watchedMasterPort, masterSidePanelTarget, conn);
        await ReconcileOopifFocusFromMasterAsync(conn);
        await DispatchSpecialKeyOnConnectionAsync(conn, vkCode, key, code, modifiers, commands, preferCdp: preferCdp);
    }

    private async Task DispatchSpecialKeyOnConnectionAsync(PageConnection conn, int vkCode, string key, string code, int modifiers, string[]? commands, bool preferCdp = false)
    {
        // Honor MoreLogin's SuppressCtrlCX protection across ALL modes so slaves never clobber the shared clipboard.
        bool isCtrlOnly = (modifiers & 2) != 0 && (modifiers & 1) == 0;
        if (Win32Backend?.SuppressCtrlCX == true &&
            ((isCtrlOnly && (vkCode == 0x43 || vkCode == 0x58)) ||
             (commands != null && commands.Any(c => string.Equals(c, "cut", StringComparison.OrdinalIgnoreCase) || string.Equals(c, "copy", StringComparison.OrdinalIgnoreCase)))))
        {
            return;
        }

        // Batch input (Tab/Enter), OOPIF/extension pages, and Hybrid Ctrl/Alt/command shortcuts use CDP
        // Input.dispatchKeyEvent so background AttachThreadInput failures never swallow or corrupt chords.
        bool hasCtrlOrAlt = (modifiers & 3) != 0;
        bool forceCdpKey = preferCdp
            || !string.IsNullOrEmpty(conn.ActiveChildSessionId)
            || conn.TargetUrl.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase)
            || (Win32Backend != null && !Win32Backend.IsFullWin32Mode && (hasCtrlOrAlt || (commands is { Length: > 0 })));
        if (!forceCdpKey && Win32Backend != null && TryGetInputSurface(conn) is { } w32KeySurface)
        {
            if (Win32Backend.SendSpecialKey(w32KeySurface, vkCode, modifiers, commands)) return;
        }

        string? sid = GetActiveInputSessionId(conn);
        await SendFireAndForgetAsync(conn, "Input.dispatchKeyEvent", new
        {
            type = "rawKeyDown",
            windowsVirtualKeyCode = vkCode,
            nativeVirtualKeyCode = vkCode,
            key,
            code,
            modifiers,
            commands = commands ?? Array.Empty<string>(),
        }, sid);

        if (vkCode is 0x0D or 0x20)
        {
            string ch = vkCode == 0x0D ? "\r" : " ";
            await SendFireAndForgetAsync(conn, "Input.dispatchKeyEvent", new
            {
                type = "char",
                text = ch,
                unmodifiedText = ch,
                windowsVirtualKeyCode = vkCode,
                key,
                code,
                modifiers,
            }, sid);
        }

        await SendFireAndForgetAsync(conn, "Input.dispatchKeyEvent", new
        {
            type = "keyUp",
            windowsVirtualKeyCode = vkCode,
            nativeVirtualKeyCode = vkCode,
            key,
            code,
            modifiers,
        }, sid);
    }

    public async Task SelectFocusedDropdownOptionByRankAsync(int debugPort, int enabledRank, IntPtr hwnd = default)
    {
        var conn = await EnsureActivePageConnectionAsync(debugPort, hwnd);
        if (conn == null) return;
        await SelectDropdownByRankOnConnectionAsync(conn, enabledRank);
    }

    public async Task SelectPopupDropdownOptionByRankAsync(int slavePort, uint slavePid, IntPtr slaveMainHwnd, CdpTargetInfo masterPopupTarget, bool preferBubble, int enabledRank)
    {
        var conn = await EnsureSlavePopupConnectionAsync(slavePort, slavePid, slaveMainHwnd, masterPopupTarget, preferBubble);
        if (conn == null) return;
        if (conn.OwnerHwnd == IntPtr.Zero) conn.OwnerHwnd = WindowTracker.FindTopSecondaryPopupWindow(slavePid, slaveMainHwnd);
        await SelectDropdownByRankOnConnectionAsync(conn, enabledRank);
    }

    public async Task SelectSidePanelDropdownOptionByRankAsync(int slavePort, uint slavePid, IntPtr slaveMainHwnd, CdpTargetInfo masterSidePanelTarget, int enabledRank)
    {
        var conn = await EnsureSlaveSidePanelConnectionAsync(slavePort, slavePid, slaveMainHwnd, masterSidePanelTarget);
        if (conn == null) return;
        if (slaveMainHwnd != IntPtr.Zero) conn.OwnerHwnd = slaveMainHwnd;
        await SelectDropdownByRankOnConnectionAsync(conn, enabledRank);
    }

    private async Task SelectDropdownByRankOnConnectionAsync(PageConnection conn, int enabledRank)
    {
        string? sid = GetActiveInputSessionId(conn);
        await DispatchKeySyncAsync(conn, 0x1B, "Escape", "Escape", sid);
        await DispatchKeySyncAsync(conn, 0x24, "Home", "Home", sid);
        int steps = Math.Clamp(enabledRank, 0, 500);
        for (int i = 0; i < steps; i++)
        {
            await DispatchKeySyncAsync(conn, 0x28, "ArrowDown", "ArrowDown", sid);
        }
    }

    private async Task DispatchKeySyncAsync(PageConnection conn, int vkCode, string key, string code, string? sessionId = null)
    {
        if (Win32Backend != null && Win32Backend.IsFullWin32Mode && string.IsNullOrEmpty(sessionId) && TryGetInputSurface(conn) is { } w32SyncKeySurface)
        {
            if (Win32Backend.SendSpecialKey(w32SyncKeySurface, vkCode, 0, null)) return;
        }

        await SendCommandAsync(conn, "Input.dispatchKeyEvent", new
        {
            type = "rawKeyDown",
            windowsVirtualKeyCode = vkCode,
            nativeVirtualKeyCode = vkCode,
            key,
            code,
        }, 400, sessionId);
        await SendCommandAsync(conn, "Input.dispatchKeyEvent", new
        {
            type = "keyUp",
            windowsVirtualKeyCode = vkCode,
            nativeVirtualKeyCode = vkCode,
            key,
            code,
        }, 400, sessionId);
    }

    // ==================== MoreLogin Tab Management ====================

    public async Task UnifyTabsToMasterAsync(int masterPort, IntPtr masterHwnd, IEnumerable<(int Port, IntPtr Hwnd)> slaves)
    {
        var masterAllPages = await GetPageTargetsAsync(masterPort);
        var masterTabs = masterAllPages.Where(t => !IsAuxiliaryNonTabTargetUrl(t.Url)).ToList();
        if (masterTabs.Count == 0) return;

        var masterActive = await PickVisibleActiveTargetAsync(masterPort, masterTabs, masterHwnd) ?? masterTabs[0];
        string activeUrl = masterActive.Url;
        var orderedUrls = masterTabs.AsEnumerable().Reverse().Select(t => t.Url).ToList();

        await Task.WhenAll(slaves.Where(s => s.Port > 0 && s.Port != masterPort).Select(async s =>
        {
            try
            {
                var oldTabs = (await GetPageTargetsAsync(s.Port)).Where(t => !IsAuxiliaryNonTabTargetUrl(t.Url)).ToList();
                string? activeMatchId = null;

                foreach (string url in orderedUrls)
                {
                    using var req = new HttpRequestMessage(HttpMethod.Put, $"http://127.0.0.1:{s.Port}/json/new?{url}");
                    using var resp = await _http.SendAsync(req);
                    if (resp.IsSuccessStatusCode)
                    {
                        using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync());
                        if (doc.RootElement.TryGetProperty("id", out var idEl))
                        {
                            string nid = idEl.GetString() ?? "";
                            if (url == activeUrl) activeMatchId = nid;
                        }
                    }
                }

                foreach (var old in oldTabs)
                {
                    try { await _http.GetStringAsync($"http://127.0.0.1:{s.Port}/json/close/{old.Id}"); } catch { }
                }

                if (!string.IsNullOrEmpty(activeMatchId))
                {
                    try { await _http.GetStringAsync($"http://127.0.0.1:{s.Port}/json/activate/{activeMatchId}"); } catch { }
                }

                _connections.TryRemove(s.Port, out var oldConn);
                oldConn?.Dispose();
            }
            catch { }
        }));
    }

    public Task UnifyTabsToMasterAsync(int masterPort, IEnumerable<int> slavePorts)
        => UnifyTabsToMasterAsync(masterPort, IntPtr.Zero, slavePorts.Select(p => (p, IntPtr.Zero)));

    public async Task OpenUrlAsync(int debugPort, string url, bool inNewTab = true, IntPtr hwnd = default)
    {
        if (debugPort <= 0 || string.IsNullOrWhiteSpace(url)) return;
        string normalized = NormalizeUrl(url);
        try
        {
            if (inNewTab)
            {
                using var req = new HttpRequestMessage(HttpMethod.Put, $"http://127.0.0.1:{debugPort}/json/new?{normalized}");
                using var resp = await _http.SendAsync(req);
                if (resp.IsSuccessStatusCode)
                {
                    try
                    {
                        using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync());
                        if (doc.RootElement.TryGetProperty("id", out var idEl))
                        {
                            string newId = idEl.GetString() ?? "";
                            if (!string.IsNullOrEmpty(newId))
                                await _http.GetStringAsync($"http://127.0.0.1:{debugPort}/json/activate/{newId}");
                        }
                    }
                    catch { }
                }
                _connections.TryRemove(debugPort, out var old);
                old?.Dispose();
                // Immediately re-warm connection on the newly opened tab so viewport metrics & focus emulation are warm before Click #1!
                await EnsureActivePageConnectionAsync(debugPort, hwnd, refreshActiveTab: true);
            }
            else
            {
                var conn = await EnsureActivePageConnectionAsync(debugPort, hwnd, refreshActiveTab: true);
                if (conn != null)
                    await SendCommandAsync(conn, "Page.navigate", new { url = normalized });
            }
        }
        catch { }
    }

    public async Task SwitchTabByIndexAsync(int debugPort, int index)
    {
        var targets = (await GetPageTargetsAsync(debugPort)).Where(t => !IsAuxiliaryNonTabTargetUrl(t.Url)).ToList();
        if (targets.Count <= 1) return;

        string? targetId = null;
        if (_visualTabOrder.TryGetValue(debugPort, out var order))
        {
            lock (order)
            {
                if (order.Count > 0)
                {
                    int pick = index < 0 ? order.Count - 1 : Math.Clamp(index, 0, order.Count - 1);
                    targetId = order[pick];
                }
            }
        }
        targetId ??= targets[index < 0 ? 0 : Math.Clamp(targets.Count - 1 - index, 0, targets.Count - 1)].Id;

        var targetInfo = targets.FirstOrDefault(t => t.Id == targetId) ?? targets[0];
        try
        {
            if (_connections.TryRemove(debugPort, out var old))
                old.Dispose();

            try { await _http.GetStringAsync($"http://127.0.0.1:{debugPort}/json/activate/{targetInfo.Id}"); } catch { }

            bool isMaster = debugPort == _watchedMasterPort;
            var conn = new PageConnection
            {
                DebugPort = debugPort,
                SurfaceKind = CdpSurfaceKind.MainTab,
                IsMasterConnection = isMaster,
                TargetId = targetInfo.Id,
                TargetUrl = targetInfo.Url,
                AttachedTitle = targetInfo.Title?.Trim() ?? "",
                WsUrl = targetInfo.WebSocketDebuggerUrl,
            };
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            await conn.Socket.ConnectAsync(new Uri(targetInfo.WebSocketDebuggerUrl), cts.Token);
            _ = Task.Run(() => ReceiveLoopAsync(conn));
            _connections[debugPort] = conn;

            await SendCommandAsync(conn, "Target.setDiscoverTargets", new { discover = true }, 500);
            await SendCommandAsync(conn, "Target.activateTarget", new { targetId = targetInfo.Id }, 400);
            await EnableFlattenedAutoAttachAsync(conn);
            if (isMaster)
                await AttachMasterImeToConnectionAsync(conn);
            else
            {
                await SendCommandAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, 500);
                await SendFireAndForgetAsync(conn, "Page.enable", new { });
                await SendFireAndForgetAsync(conn, "Page.setWebLifecycleState", new { state = "active" });
            }
            await RefreshViewportMetricsAsync(conn);
        }
        catch { }
    }

    public async Task CloseCurrentTabAsync(int debugPort, IntPtr hwnd = default)
    {
        var targets = (await GetPageTargetsAsync(debugPort)).Where(t => !IsAuxiliaryNonTabTargetUrl(t.Url)).ToList();
        if (targets.Count == 0) return;
        try
        {
            var active = await PickVisibleActiveTargetAsync(debugPort, targets, hwnd) ?? targets[0];
            if (targets.Count == 1)
                await OpenUrlAsync(debugPort, "about:blank", inNewTab: true);
            await _http.GetStringAsync($"http://127.0.0.1:{debugPort}/json/close/{active.Id}");
            _connections.TryRemove(debugPort, out var old);
            old?.Dispose();
        }
        catch { }
    }

    public async Task CloseOtherTabsAsync(int debugPort, IntPtr hwnd = default)
    {
        var targets = (await GetPageTargetsAsync(debugPort)).Where(t => !IsAuxiliaryNonTabTargetUrl(t.Url)).ToList();
        if (targets.Count <= 1) return;
        var active = await PickVisibleActiveTargetAsync(debugPort, targets, hwnd) ?? targets[0];
        foreach (var t in targets.Where(x => x.Id != active.Id))
        {
            try { await _http.GetStringAsync($"http://127.0.0.1:{debugPort}/json/close/{t.Id}"); } catch { }
        }
    }

    public async Task CloseBlankTabsAsync(int debugPort)
    {
        var targets = (await GetPageTargetsAsync(debugPort)).Where(t => !IsAuxiliaryNonTabTargetUrl(t.Url)).ToList();
        var blanks = targets.Where(t => IsBlankUrl(t.Url)).ToList();
        if (blanks.Count == 0) return;
        int keep = blanks.Count == targets.Count ? 1 : 0;
        foreach (var b in blanks.Skip(keep))
        {
            try { await _http.GetStringAsync($"http://127.0.0.1:{debugPort}/json/close/{b.Id}"); } catch { }
        }
        _connections.TryRemove(debugPort, out var old);
        old?.Dispose();
    }

    public async Task ReloadAsync(int debugPort, IntPtr hwnd = default)
    {
        var conn = await EnsureActivePageConnectionAsync(debugPort, hwnd, refreshActiveTab: true);
        if (conn != null) await SendCommandAsync(conn, "Page.reload");
    }

    private static bool IsBlankUrl(string url)
    {
        if (string.IsNullOrWhiteSpace(url)) return true;
        string u = url.Trim().ToLowerInvariant();
        return u is "about:blank" or "chrome://newtab/" or "chrome://newtab" or "chrome://new-tab-page/" or "chrome://ungoogled-first-run/";
    }

    public static string NormalizeUrl(string raw)
    {
        string s = raw.Trim();
        if (string.Equals(s, "about:blank", StringComparison.OrdinalIgnoreCase)) return "about:blank";
        if (!Regex.IsMatch(s, @"^[a-zA-Z][a-zA-Z0-9+.-]*://"))
            s = "https://" + s;
        return s;
    }

    internal async Task<string> EvalForAuditAsync(int port, bool isPopup, string expression)
    {
        var dict = isPopup ? _popupConnections : _connections;
        if ((!dict.TryGetValue(port, out var conn) || conn.Socket.State != WebSocketState.Open) && isPopup)
        {
            var all = await GetAllTargetsAsync(port);
            var pop = all.FirstOrDefault(t => t.Type is "page" or "app" && IsLikelyExtensionPopupUrl(t.Url));
            if (pop != null)
                conn = await EnsurePopupConnectionToTargetAsync(port, pop, IntPtr.Zero, isMaster: port == _watchedMasterPort);
        }

        if (conn != null && conn.Socket.State == WebSocketState.Open)
        {
            var res = await SendCommandAsync(conn, "Runtime.evaluate", new { expression, returnByValue = true, awaitPromise = true }, 1500);
            if (res is { ValueKind: JsonValueKind.Object } rEl &&
                rEl.TryGetProperty("result", out var inner) &&
                inner.TryGetProperty("value", out var val))
            {
                return val.ToString();
            }
        }
        return "<no-open-conn>";
    }

    internal async Task<string> EvalSidePanelForAuditAsync(int port, string expression, bool inOopif = false)
    {
        if (!_sidePanelConnections.TryGetValue(port, out var conn) || conn.Socket.State != WebSocketState.Open)
        {
            var all = await GetAllTargetsAsync(port);
            var sp = all.FirstOrDefault(t => IsSidePanelTargetUrl(t.Url));
            if (sp != null)
                conn = await EnsureSidePanelConnectionToTargetAsync(port, sp, isMaster: port == _watchedMasterPort);
        }

        if (conn != null && conn.Socket.State == WebSocketState.Open)
        {
            string? sid = null;
            if (inOopif)
            {
                var child = MatchChildIframeSession(conn, "ses.html") ?? conn.ChildSessions.Values.FirstOrDefault(c => c.Type == "iframe");
                sid = child?.SessionId;
                if (string.IsNullOrEmpty(sid)) return "<no-oopif-session>";
            }

            var res = await SendCommandAsync(conn, "Runtime.evaluate", new { expression, returnByValue = true, awaitPromise = true }, 1800, sid);
            if (res is { ValueKind: JsonValueKind.Object } rEl &&
                rEl.TryGetProperty("result", out var inner) &&
                inner.TryGetProperty("value", out var val))
            {
                return val.ToString();
            }
        }
        return "<no-sp-conn>";
    }

    public void CloseAllPools()
        => PruneClosedPorts(Array.Empty<int>());

    public async Task WaitForTabReadyAfterOpenAsync(int debugPort, int timeoutMs = 2500)
    {
        if (debugPort <= 0) return;
        long deadline = Environment.TickCount64 + timeoutMs;
        while (Environment.TickCount64 < deadline)
        {
            try
            {
                var conn = await EnsureActivePageConnectionAsync(debugPort, IntPtr.Zero, refreshActiveTab: true);
                if (conn != null && !string.Equals(conn.TargetUrl, "about:blank", StringComparison.OrdinalIgnoreCase))
                {
                    var docRes = await SendCommandAsync(conn, "DOM.getDocument", new { depth = 1 }, 500);
                    if (docRes is { ValueKind: JsonValueKind.Object } d &&
                        d.TryGetProperty("root", out var root) &&
                        root.TryGetProperty("childNodeCount", out var cnt) &&
                        cnt.GetInt32() > 0)
                    {
                        return;
                    }
                }
            }
            catch { }
            await Task.Delay(75);
        }
    }

    private static async Task<string?> EvaluateInIsolatedWorldAsync(
        PageConnection conn,
        string? sid,
        string worldName,
        string expression,
        int timeoutMs = 500,
        bool userGesture = false)
    {
        var frameTree = await SendCommandAsync(conn, "Page.getFrameTree", new { }, 500, sid);
        if (frameTree is not { ValueKind: JsonValueKind.Object } ft ||
            !ft.TryGetProperty("frameTree", out var treeEl) ||
            !treeEl.TryGetProperty("frame", out var frameEl) ||
            !frameEl.TryGetProperty("id", out var frameIdEl))
        {
            return null;
        }

        string? frameId = frameIdEl.GetString();
        if (string.IsNullOrEmpty(frameId)) return null;

        var worldRes = await SendCommandAsync(conn, "Page.createIsolatedWorld", new
        {
            frameId,
            worldName,
            grantUniveralAccess = true,
        }, 500, sid);

        if (worldRes is not { ValueKind: JsonValueKind.Object } wr ||
            !wr.TryGetProperty("executionContextId", out var ctxEl))
        {
            return null;
        }

        int ctxId = ctxEl.GetInt32();
        var evalRes = await SendCommandAsync(conn, "Runtime.evaluate", new
        {
            expression,
            contextId = ctxId,
            returnByValue = true,
            userGesture,
        }, timeoutMs, sid);

        if (evalRes is { ValueKind: JsonValueKind.Object } er &&
            er.TryGetProperty("result", out var resObj) &&
            resObj.TryGetProperty("value", out var valEl))
        {
            return valEl.ValueKind == JsonValueKind.String ? valEl.GetString() : valEl.GetRawText();
        }
        return null;
    }

    public async Task PrepareBatchInputTargetAsync(int debugPort, IntPtr hwnd = default)
    {
        if (debugPort <= 0) return;
        try
        {
            var conn = await EnsureActivePageConnectionAsync(debugPort, hwnd, refreshActiveTab: true);
            if (conn == null) return;
            await ReconcileOopifFocusFromMasterAsync(conn);
            string? sid = GetActiveInputSessionId(conn);
            await SendCommandAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, 400);
            if (!string.IsNullOrEmpty(sid))
                await SendCommandAsync(conn, "Emulation.setFocusEmulationEnabled", new { enabled = true }, 400, sid);

            const string focusCheckExpr = @"(() => {
                const isVisible = (el) => {
                    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
                    const r = el.getBoundingClientRect();
                    if (r.width <= 0 || r.height <= 0) return false;
                    const st = getComputedStyle(el);
                    return st.visibility !== 'hidden' && st.display !== 'none';
                };
                let d = document, a = d.activeElement;
                for (let i = 0; i < 8 && a; i++) {
                    if (a.shadowRoot && a.shadowRoot.activeElement) { a = a.shadowRoot.activeElement; continue; }
                    if (a.tagName === 'IFRAME') {
                        try { if (a.contentDocument && a.contentDocument.activeElement) { d = a.contentDocument; a = d.activeElement; continue; } } catch (_) {}
                    }
                    break;
                }
                if (a && a !== d.body && a !== d.documentElement) {
                    const t = a.tagName;
                    if (t === 'INPUT' || t === 'TEXTAREA' || a.isContentEditable) return 'ALREADY_FOCUSED';
                }
                const cands = document.querySelectorAll('input:not([type=""hidden""]):not([type=""checkbox""]):not([type=""radio""]):not([type=""button""]):not([type=""submit""]):not([type=""reset""]):not([type=""file""]):not([disabled]), textarea:not([disabled]), [contenteditable=""true""]');
                for (const cand of cands) {
                    if (isVisible(cand) && typeof cand.focus === 'function') {
                        cand.focus({ preventScroll: true });
                        return 'FOCUSED_FIRST';
                    }
                }
                return 'NONE';
            })()";

            await EvaluateInIsolatedWorldAsync(conn, sid, "__amBatchFocus", focusCheckExpr, 500, userGesture: true);
        }
        catch { }
    }

    public async Task<ScrollCalibrationSnapshot?> ReadMasterScrollSnapshotAsync(int debugPort, IntPtr hwnd, double cssX, double cssY)
    {
        if (debugPort <= 0) return null;
        try
        {
            var conn = await EnsureActivePageConnectionAsync(debugPort, hwnd, refreshActiveTab: false);
            if (conn == null) return null;
            string sx = cssX.ToString("F1", CultureInfo.InvariantCulture);
            string sy = cssY.ToString("F1", CultureInfo.InvariantCulture);
            string expr = $@"(() => {{
                try {{
                    const deepHit = (x, y) => {{
                        let el = document.elementFromPoint(x, y);
                        for (let i = 0; i < 8 && el && el.shadowRoot; i++) {{
                            const inner = el.shadowRoot.elementFromPoint(x, y);
                            if (!inner || inner === el) break;
                            el = inner;
                        }}
                        return el;
                    }};
                    const isScrollable = (el) => {{
                        if (!el || el === document.body || el === document.documentElement) return false;
                        const st = getComputedStyle(el);
                        const oy = st.overflowY, ox = st.overflowX;
                        const canY = (oy === 'auto' || oy === 'scroll' || oy === 'overlay') && el.scrollHeight > el.clientHeight + 2;
                        const canX = (ox === 'auto' || ox === 'scroll' || ox === 'overlay') && el.scrollWidth > el.clientWidth + 2;
                        return canY || canX;
                    }};
                    let cur = deepHit({sx}, {sy});
                    let scroller = null;
                    while (cur) {{
                        if (isScrollable(cur)) {{ scroller = cur; break; }}
                        cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
                    }}
                    return JSON.stringify({{
                        wx: Math.round((window.scrollX || document.documentElement.scrollLeft || 0) * 10) / 10,
                        wy: Math.round((window.scrollY || document.documentElement.scrollTop || 0) * 10) / 10,
                        wmx: Math.round(Math.max(0, Math.max(document.documentElement.scrollWidth || 0, (document.body && document.body.scrollWidth) || 0) - window.innerWidth) * 10) / 10,
                        wmy: Math.round(Math.max(0, Math.max(document.documentElement.scrollHeight || 0, (document.body && document.body.scrollHeight) || 0) - window.innerHeight) * 10) / 10,
                        il: scroller ? Math.round(scroller.scrollLeft * 10) / 10 : null,
                        it: scroller ? Math.round(scroller.scrollTop * 10) / 10 : null,
                        iml: scroller ? Math.round(Math.max(0, scroller.scrollWidth - scroller.clientWidth) * 10) / 10 : null,
                        imt: scroller ? Math.round(Math.max(0, scroller.scrollHeight - scroller.clientHeight) * 10) / 10 : null
                    }});
                }} catch (_) {{ return ''; }}
            }})()";

            string? json = await EvaluateInIsolatedWorldAsync(conn, null, "__amSyncScroll", expr, 400);
            if (string.IsNullOrWhiteSpace(json)) return null;
            using var doc = JsonDocument.Parse(json);
            var r = doc.RootElement;
            double wx = r.TryGetProperty("wx", out var wxEl) && wxEl.ValueKind == JsonValueKind.Number ? wxEl.GetDouble() : 0;
            double wy = r.TryGetProperty("wy", out var wyEl) && wyEl.ValueKind == JsonValueKind.Number ? wyEl.GetDouble() : 0;
            double wmx = r.TryGetProperty("wmx", out var wmxEl) && wmxEl.ValueKind == JsonValueKind.Number ? wmxEl.GetDouble() : 0;
            double wmy = r.TryGetProperty("wmy", out var wmyEl) && wmyEl.ValueKind == JsonValueKind.Number ? wmyEl.GetDouble() : 0;
            double? il = r.TryGetProperty("il", out var ilEl) && ilEl.ValueKind == JsonValueKind.Number ? ilEl.GetDouble() : null;
            double? it = r.TryGetProperty("it", out var itEl) && itEl.ValueKind == JsonValueKind.Number ? itEl.GetDouble() : null;
            double? iml = r.TryGetProperty("iml", out var imlEl) && imlEl.ValueKind == JsonValueKind.Number ? imlEl.GetDouble() : null;
            double? imt = r.TryGetProperty("imt", out var imtEl) && imtEl.ValueKind == JsonValueKind.Number ? imtEl.GetDouble() : null;
            return new ScrollCalibrationSnapshot(wx, wy, il, it, wmx, wmy, iml, imt);
        }
        catch
        {
            return null;
        }
    }

    public async Task AlignSlaveScrollSnapshotAsync(
        int debugPort,
        IntPtr hwnd,
        ScrollCalibrationSnapshot snapshot,
        double masterCssX,
        double masterCssY,
        double masterCssW,
        double masterCssH,
        double normX,
        double normY,
        double tolerancePx = 2.0)
    {
        if (debugPort <= 0) return;
        try
        {
            var conn = await EnsureActivePageConnectionAsync(debugPort, hwnd, refreshActiveTab: false);
            if (conn == null) return;
            bool sameVp = masterCssW > 30 && masterCssH > 30 &&
                          Math.Abs(conn.CssViewportWidth - masterCssW) <= 8 &&
                          Math.Abs(conn.CssViewportHeight - masterCssH) <= 8;
            double sx = sameVp ? Math.Clamp(masterCssX, 0, conn.CssViewportWidth) : Math.Clamp(normX, 0.0, 1.0) * conn.CssViewportWidth;
            double sy = sameVp ? Math.Clamp(masterCssY, 0, conn.CssViewportHeight) : Math.Clamp(normY, 0.0, 1.0) * conn.CssViewportHeight;

            string sxS = sx.ToString("F1", CultureInfo.InvariantCulture);
            string syS = sy.ToString("F1", CultureInfo.InvariantCulture);
            string wxS = snapshot.WinX.ToString("F1", CultureInfo.InvariantCulture);
            string wyS = snapshot.WinY.ToString("F1", CultureInfo.InvariantCulture);
            string wmxS = snapshot.WinMaxX.ToString("F1", CultureInfo.InvariantCulture);
            string wmyS = snapshot.WinMaxY.ToString("F1", CultureInfo.InvariantCulture);
            string ilS = snapshot.InnerLeft.HasValue ? snapshot.InnerLeft.Value.ToString("F1", CultureInfo.InvariantCulture) : "null";
            string itS = snapshot.InnerTop.HasValue ? snapshot.InnerTop.Value.ToString("F1", CultureInfo.InvariantCulture) : "null";
            string imlS = snapshot.InnerMaxLeft.HasValue ? snapshot.InnerMaxLeft.Value.ToString("F1", CultureInfo.InvariantCulture) : "null";
            string imtS = snapshot.InnerMaxTop.HasValue ? snapshot.InnerMaxTop.Value.ToString("F1", CultureInfo.InvariantCulture) : "null";
            string tolS = Math.Max(0.0, tolerancePx).ToString("F2", CultureInfo.InvariantCulture);

            string expr = $@"(() => {{
                try {{
                    const wx = {wxS}, wy = {wyS}, wmx = {wmxS}, wmy = {wmyS};
                    const il = {ilS}, it = {itS}, iml = {imlS}, imt = {imtS}, tol = {tolS};
                    const canAlign = (curPos, targetPos, curMax, masterMax) =>
                        Math.abs(curMax - masterMax) <= 24 &&
                        targetPos > 2 &&
                        targetPos < masterMax - 2 &&
                        Math.abs(curPos - targetPos) > tol &&
                        Math.abs(curPos - targetPos) <= 150;
                    if (il !== null || it !== null) {{
                        const deepHit = (x, y) => {{
                            let el = document.elementFromPoint(x, y);
                            for (let i = 0; i < 8 && el && el.shadowRoot; i++) {{
                                const inner = el.shadowRoot.elementFromPoint(x, y);
                                if (!inner || inner === el) break;
                                el = inner;
                            }}
                            return el;
                        }};
                        const isScrollable = (el) => {{
                            if (!el || el === document.body || el === document.documentElement) return false;
                            const st = getComputedStyle(el);
                            const oy = st.overflowY, ox = st.overflowX;
                            const canY = (oy === 'auto' || oy === 'scroll' || oy === 'overlay') && el.scrollHeight > el.clientHeight + 2;
                            const canX = (ox === 'auto' || ox === 'scroll' || ox === 'overlay') && el.scrollWidth > el.clientWidth + 2;
                            return canY || canX;
                        }};
                        let cur = deepHit({sxS}, {syS});
                        while (cur) {{
                            if (isScrollable(cur)) {{
                                const cMaxX = Math.max(0, cur.scrollWidth - cur.clientWidth);
                                const cMaxY = Math.max(0, cur.scrollHeight - cur.clientHeight);
                                const nl = il !== null && iml !== null && canAlign(cur.scrollLeft, il, cMaxX, iml) ? il : cur.scrollLeft;
                                const nt = it !== null && imt !== null && canAlign(cur.scrollTop, it, cMaxY, imt) ? it : cur.scrollTop;
                                if (nl !== cur.scrollLeft || nt !== cur.scrollTop) {{
                                    try {{ cur.scrollTo({{ left: nl, top: nt, behavior: 'instant' }}); }}
                                    catch (_) {{ cur.scrollLeft = nl; cur.scrollTop = nt; }}
                                }}
                                break;
                            }}
                            cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
                        }}
                    }}
                    const curX = window.scrollX || document.documentElement.scrollLeft || 0;
                    const curY = window.scrollY || document.documentElement.scrollTop || 0;
                    const sMaxX = Math.max(0, Math.max(document.documentElement.scrollWidth || 0, (document.body && document.body.scrollWidth) || 0) - window.innerWidth);
                    const sMaxY = Math.max(0, Math.max(document.documentElement.scrollHeight || 0, (document.body && document.body.scrollHeight) || 0) - window.innerHeight);
                    const nx = canAlign(curX, wx, sMaxX, wmx) ? wx : curX;
                    const ny = canAlign(curY, wy, sMaxY, wmy) ? wy : curY;
                    if (nx !== curX || ny !== curY) {{
                        try {{ window.scrollTo({{ left: nx, top: ny, behavior: 'instant' }}); }}
                        catch (_) {{ window.scrollTo(nx, ny); }}
                    }}
                    return 'OK';
                }} catch (_) {{ return ''; }}
            }})()";

            await EvaluateInIsolatedWorldAsync(conn, null, "__amSyncScroll", expr, 400);
        }
        catch { }
    }

    public async Task<bool> HandleJavaScriptDialogAsync(
        int debugPort,
        IntPtr hwnd,
        CdpSurfaceKind surfaceKind,
        bool accept,
        string? promptText)
    {
        if (debugPort <= 0) return false;
        PageConnection? conn = surfaceKind switch
        {
            CdpSurfaceKind.ExtensionPopup => _popupConnections.TryGetValue(debugPort, out var pop) && pop.Socket.State == WebSocketState.Open ? pop : null,
            CdpSurfaceKind.SidePanel => _sidePanelConnections.TryGetValue(debugPort, out var sp) && sp.Socket.State == WebSocketState.Open ? sp : null,
            _ => _connections.TryGetValue(debugPort, out var existing) && existing.Socket.State == WebSocketState.Open
                ? existing
                : await EnsureActivePageConnectionAsync(debugPort, hwnd),
        };
        if (conn == null) return false;

        object paramObj = promptText != null
            ? new { accept, promptText }
            : (object)new { accept };

        var res = await SendCommandAsync(conn, "Page.handleJavaScriptDialog", paramObj, 800);
        if (res is { ValueKind: JsonValueKind.Object })
        {
            conn.HasOpenJsDialog = false;
            conn.PendingJsDialogResolution = null;
            return true;
        }

        var children = conn.ChildSessions.Values
            .OrderByDescending(c => c.HasOpenJsDialog ? 1 : 0)
            .ToList();
        foreach (var child in children)
        {
            var cRes = await SendCommandAsync(conn, "Page.handleJavaScriptDialog", paramObj, 800, child.SessionId);
            if (cRes is { ValueKind: JsonValueKind.Object })
            {
                child.HasOpenJsDialog = false;
                conn.PendingJsDialogResolution = null;
                return true;
            }
        }

        conn.PendingJsDialogResolution = new PendingJsDialogDecision(accept, promptText, Environment.TickCount64 + 3000);
        return false;
    }

    public void Dispose()
    {
        foreach (var kv in _connections)
            kv.Value.Dispose();
        foreach (var kv in _popupConnections)
            kv.Value.Dispose();
        foreach (var kv in _sidePanelConnections)
            kv.Value.Dispose();
        _connections.Clear();
        _popupConnections.Clear();
        _sidePanelConnections.Clear();
        _http.Dispose();
    }
}
