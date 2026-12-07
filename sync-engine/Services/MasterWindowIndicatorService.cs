using System.IO;
using System.Net.Http;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using MlioNixSync.Models;

namespace MlioNixSync.Services;

/// <summary>
/// MoreLogin-style native Chromium indicator without any extension-installed infobar:
/// - When sync starts:
///   * Master gets a vivid high-saturation blue theme (`hue = 220` / `#0055FF`) via hidden
///     `chrome://customize-chrome-side-panel.top-chrome` CDP control, making it unmistakably
///     distinct in BOTH Light mode (where Chromium's default theme is already pale blue!)
///     and Dark mode.
///   * All active Slaves are switched concurrently to `#greyDefaultColor` (crisp white-grey in
///     Light mode, pure neutral dark-grey in Dark mode) so no slave can ever collide in blue.
/// - When sync stops, switches master, or exits:
///   * Master is cleanly switched back to `#greyDefaultColor`, matching Slaves.
/// </summary>
public sealed class MasterWindowIndicatorService : IDisposable
{
    private const string CustomizeChromeUrl = "chrome://customize-chrome-side-panel.top-chrome";

    private enum AppliedThemeMode
    {
        MasterBlue,
        NeutralGrey,
    }

    private readonly object _stateLock = new();
    private readonly SemaphoreSlim _cdpGate = new(1, 1);
    private readonly HttpClient _http;
    private readonly Dictionary<int, AppliedThemeMode> _portModes = new();
    private readonly HashSet<int> _desiredSlavePorts = new();

    private int _desiredMasterPort;
    private bool _disposed;

    public MasterWindowIndicatorService()
    {
        var handler = new SocketsHttpHandler
        {
            UseProxy = false,
            AllowAutoRedirect = false,
            PooledConnectionLifetime = TimeSpan.FromMinutes(2),
        };
        _http = new HttpClient(handler)
        {
            Timeout = TimeSpan.FromMilliseconds(1500),
        };
    }

    public void Apply(ProfileItem? master, IReadOnlyList<ProfileItem>? slaves, bool isSyncing, bool isPaused)
    {
        _ = isPaused;
        int nextMasterPort = (isSyncing && master is { IsRunning: true } && master.DebugPort > 0)
            ? master.DebugPort
            : 0;

        var nextSlavePorts = new HashSet<int>();
        if (isSyncing && slaves != null)
        {
            foreach (var slave in slaves)
            {
                if (slave is { IsRunning: true } && slave.DebugPort > 0 && slave.DebugPort != nextMasterPort)
                    nextSlavePorts.Add(slave.DebugPort);
            }
        }

        lock (_stateLock)
        {
            if (_disposed) return;

            bool sameMaster = _desiredMasterPort == nextMasterPort
                && (nextMasterPort == 0
                    ? !_portModes.Any(kv => kv.Value == AppliedThemeMode.MasterBlue)
                    : _portModes.TryGetValue(nextMasterPort, out var mMode) && mMode == AppliedThemeMode.MasterBlue);

            bool sameSlaves = _desiredSlavePorts.SetEquals(nextSlavePorts)
                && nextSlavePorts.All(sp => _portModes.TryGetValue(sp, out var sMode) && sMode == AppliedThemeMode.NeutralGrey);

            if (sameMaster && sameSlaves)
                return;

            _desiredMasterPort = nextMasterPort;
            _desiredSlavePorts.Clear();
            foreach (int p in nextSlavePorts) _desiredSlavePorts.Add(p);
        }

        _ = Task.Run(() => ReconcileAsync());
    }

    public void Clear(bool waitBrieflyForRestore = false)
    {
        bool hasBlue;
        lock (_stateLock)
        {
            _desiredMasterPort = 0;
            _desiredSlavePorts.Clear();
            hasBlue = _portModes.Any(kv => kv.Value == AppliedThemeMode.MasterBlue);
        }

        if (!hasBlue && !waitBrieflyForRestore)
        {
            lock (_stateLock) { _portModes.Clear(); }
            return;
        }

        var task = Task.Run(() => ReconcileAsync());
        if (waitBrieflyForRestore)
        {
            try { task.Wait(1400); } catch { }
        }
    }

    public void Dispose()
    {
        lock (_stateLock)
        {
            if (_disposed) return;
            _disposed = true;
        }
        Clear(waitBrieflyForRestore: true);
        try { _http.Dispose(); } catch { }
        try { _cdpGate.Dispose(); } catch { }
    }

    private async Task ReconcileAsync()
    {
        bool acquired = false;
        try
        {
            acquired = await _cdpGate.WaitAsync(1500).ConfigureAwait(false);
            if (!acquired) return;

            while (true)
            {
                int targetMasterPort;
                List<int> slavePortsToGrey;
                List<int> staleBlueToGrey;

                lock (_stateLock)
                {
                    targetMasterPort = _disposed ? 0 : _desiredMasterPort;
                    staleBlueToGrey = _portModes
                        .Where(kv => kv.Value == AppliedThemeMode.MasterBlue && kv.Key != targetMasterPort)
                        .Select(kv => kv.Key)
                        .ToList();

                    slavePortsToGrey = _disposed
                        ? new List<int>()
                        : _desiredSlavePorts
                            .Where(p => p > 0 && p != targetMasterPort
                                && (!_portModes.TryGetValue(p, out var m) || m != AppliedThemeMode.NeutralGrey))
                            .ToList();
                }

                // 1) Demote any former Master port back to neutral grey (#greyDefaultColor)
                //    AND force all un-styled Slaves to neutral grey concurrently so none look blue.
                var greyTargets = staleBlueToGrey.Concat(slavePortsToGrey).Distinct().ToList();
                if (greyTargets.Count > 0)
                {
                    var tasks = greyTargets.Select(async port =>
                    {
                        bool ok = await ApplyNativeColorAsync(port, masterBlue: false).ConfigureAwait(false);
                        return (port, ok);
                    });
                    var results = await Task.WhenAll(tasks).ConfigureAwait(false);
                    lock (_stateLock)
                    {
                        foreach (var (port, ok) in results)
                        {
                            if (targetMasterPort == 0 || _disposed)
                            {
                                _portModes.Remove(port);
                            }
                            else if (ok)
                            {
                                _portModes[port] = AppliedThemeMode.NeutralGrey;
                            }
                        }
                        if (targetMasterPort == 0 || _disposed)
                            _portModes.Clear();
                    }
                }
                else if (targetMasterPort == 0 || _disposed)
                {
                    lock (_stateLock) { _portModes.Clear(); }
                }

                // 2) Apply vivid blue (HUE_220) to active Master port
                bool needMasterBlue;
                lock (_stateLock)
                {
                    needMasterBlue = !_disposed && targetMasterPort > 0 && _desiredMasterPort == targetMasterPort
                        && (!_portModes.TryGetValue(targetMasterPort, out var m) || m != AppliedThemeMode.MasterBlue);
                }

                if (needMasterBlue)
                {
                    bool ok = await ApplyNativeColorAsync(targetMasterPort, masterBlue: true).ConfigureAwait(false);
                    if (ok)
                    {
                        lock (_stateLock)
                        {
                            if (!_disposed && _desiredMasterPort == targetMasterPort)
                                _portModes[targetMasterPort] = AppliedThemeMode.MasterBlue;
                        }
                    }
                }

                lock (_stateLock)
                {
                    int curMaster = _disposed ? 0 : _desiredMasterPort;
                    bool staleBlueLeft = _portModes.Any(kv => kv.Value == AppliedThemeMode.MasterBlue && kv.Key != curMaster);
                    bool newSlaveLeft = !_disposed && _desiredSlavePorts.Any(p => p > 0 && p != curMaster && !_portModes.ContainsKey(p));
                    bool newMasterLeft = !_disposed && curMaster > 0 && !needMasterBlue
                        && (!_portModes.TryGetValue(curMaster, out var m) || m != AppliedThemeMode.MasterBlue);
                    if (!staleBlueLeft && !newSlaveLeft && !newMasterLeft)
                        break;
                }
            }
        }
        catch
        {
            // Best-effort theme indicator; never disrupt sync hooks.
        }
        finally
        {
            if (acquired)
            {
                try { _cdpGate.Release(); } catch { }
            }
        }
    }

    private async Task<string?> GetBrowserWsUrlAsync(int debugPort, CancellationToken ct)
    {
        string json = await _http.GetStringAsync($"http://127.0.0.1:{debugPort}/json/version", ct).ConfigureAwait(false);
        using var doc = JsonDocument.Parse(json);
        if (!doc.RootElement.TryGetProperty("webSocketDebuggerUrl", out var wsEl)) return null;
        string? wsUrl = wsEl.GetString();
        if (string.IsNullOrWhiteSpace(wsUrl)) return null;
        if (!Uri.TryCreate(wsUrl, UriKind.Absolute, out Uri? uri) || !uri.IsLoopback) return null;
        return wsUrl;
    }

    private async Task<bool> ApplyNativeColorAsync(int debugPort, bool masterBlue)
    {
        if (debugPort <= 0) return false;
        try
        {
            using var cts = new CancellationTokenSource(3200);
            string? wsUrl = await GetBrowserWsUrlAsync(debugPort, cts.Token).ConfigureAwait(false);
            if (string.IsNullOrWhiteSpace(wsUrl)) return false;

            using var ws = new ClientWebSocket();
            await ws.ConnectAsync(new Uri(wsUrl), cts.Token).ConfigureAwait(false);
            int seq = 0;

            using var createDoc = await SendCommandAsync(
                ws,
                ++seq,
                "Target.createTarget",
                new { url = CustomizeChromeUrl, hidden = true },
                sessionId: null,
                cts.Token).ConfigureAwait(false);

            string? targetId = createDoc != null
                && createDoc.RootElement.TryGetProperty("result", out var cRes)
                && cRes.TryGetProperty("targetId", out var tidEl)
                ? tidEl.GetString()
                : null;

            if (string.IsNullOrWhiteSpace(targetId))
                return false;

            try
            {
                using var attachDoc = await SendCommandAsync(
                    ws,
                    ++seq,
                    "Target.attachToTarget",
                    new { targetId, flatten = true },
                    sessionId: null,
                    cts.Token).ConfigureAwait(false);

                string? sessionId = attachDoc != null
                    && attachDoc.RootElement.TryGetProperty("result", out var aRes)
                    && aRes.TryGetProperty("sessionId", out var sidEl)
                    ? sidEl.GetString()
                    : null;

                if (string.IsNullOrWhiteSpace(sessionId))
                    return false;

                bool ready = false;
                for (int i = 0; i < 20; i++)
                {
                    using var probeDoc = await SendCommandAsync(
                        ws,
                        ++seq,
                        "Runtime.evaluate",
                        new
                        {
                            expression = "!!document.querySelector('customize-chrome-app')?.shadowRoot?.querySelector('customize-chrome-appearance')?.shadowRoot?.querySelector('cr-theme-color-picker')?.shadowRoot?.querySelector('#greyDefaultColor')",
                            returnByValue = true,
                        },
                        sessionId,
                        cts.Token).ConfigureAwait(false);

                    if (TryGetBoolResult(probeDoc, out bool isReady) && isReady)
                    {
                        ready = true;
                        break;
                    }
                    await Task.Delay(80, cts.Token).ConfigureAwait(false);
                }

                if (!ready)
                    return false;

                string actionJs = masterBlue
                    ? """
                      (() => {
                        const picker = document.querySelector('customize-chrome-app')?.shadowRoot?.querySelector('customize-chrome-appearance')?.shadowRoot?.querySelector('cr-theme-color-picker');
                        if (!picker) return 'NO_PICKER';
                        const slider = picker.shadowRoot?.querySelector('#hueSlider');
                        if (slider) {
                          slider.selectedHue = 220;
                          slider.dispatchEvent(new CustomEvent('selected-hue-changed', { detail: { value: 220 }, bubbles: true, composed: true }));
                          return 'OK';
                        }
                        const swatch = picker.shadowRoot?.querySelector("cr-theme-color[data-index='0']");
                        if (!swatch) return 'NO_SWATCH';
                        swatch.click();
                        return 'OK';
                      })()
                      """
                    : """
                      (() => {
                        const picker = document.querySelector('customize-chrome-app')?.shadowRoot?.querySelector('customize-chrome-appearance')?.shadowRoot?.querySelector('cr-theme-color-picker');
                        if (!picker) return 'NO_PICKER';
                        const btn = picker.shadowRoot?.querySelector('#greyDefaultColor') || picker.shadowRoot?.querySelector('#defaultColor');
                        if (!btn) return 'NO_BTN';
                        btn.click();
                        return 'OK';
                      })()
                      """;

                using var evalDoc = await SendCommandAsync(
                    ws,
                    ++seq,
                    "Runtime.evaluate",
                    new { expression = actionJs, returnByValue = true },
                    sessionId,
                    cts.Token).ConfigureAwait(false);

                string? val = GetStringResult(evalDoc);
                await Task.Delay(120, cts.Token).ConfigureAwait(false);
                return val == "OK";
            }
            finally
            {
                try
                {
                    using var closeCts = new CancellationTokenSource(500);
                    using var _ = await SendCommandAsync(
                        ws,
                        ++seq,
                        "Target.closeTarget",
                        new { targetId },
                        sessionId: null,
                        closeCts.Token).ConfigureAwait(false);
                }
                catch
                {
                    // Best-effort cleanup of hidden Customize Chrome target.
                }
            }
        }
        catch
        {
            return false;
        }
    }

    private static async Task<JsonDocument?> SendCommandAsync(
        ClientWebSocket ws,
        int id,
        string method,
        object parameters,
        string? sessionId,
        CancellationToken ct)
    {
        string payload = string.IsNullOrEmpty(sessionId)
            ? JsonSerializer.Serialize(new { id, method, @params = parameters })
            : JsonSerializer.Serialize(new { id, method, @params = parameters, sessionId });

        await ws.SendAsync(Encoding.UTF8.GetBytes(payload), WebSocketMessageType.Text, true, ct).ConfigureAwait(false);

        var buf = new byte[8192];
        using var ms = new MemoryStream();
        while (true)
        {
            ms.SetLength(0);
            WebSocketReceiveResult r;
            do
            {
                r = await ws.ReceiveAsync(buf, ct).ConfigureAwait(false);
                if (r.MessageType == WebSocketMessageType.Close) return null;
                if (r.Count > 0) ms.Write(buf, 0, r.Count);
            }
            while (!r.EndOfMessage);

            var doc = JsonDocument.Parse(ms.GetBuffer().AsMemory(0, (int)ms.Length));
            if (doc.RootElement.TryGetProperty("id", out var idEl) && idEl.GetInt32() == id)
                return doc;
            doc.Dispose();
        }
    }

    private static bool TryGetBoolResult(JsonDocument? doc, out bool value)
    {
        value = false;
        if (doc == null) return false;
        if (doc.RootElement.TryGetProperty("result", out var r1)
            && r1.TryGetProperty("result", out var r2)
            && r2.TryGetProperty("value", out var v)
            && (v.ValueKind == JsonValueKind.True || v.ValueKind == JsonValueKind.False))
        {
            value = v.GetBoolean();
            return true;
        }
        return false;
    }

    private static string? GetStringResult(JsonDocument? doc)
    {
        if (doc == null) return null;
        if (doc.RootElement.TryGetProperty("result", out var r1)
            && r1.TryGetProperty("result", out var r2)
            && r2.TryGetProperty("value", out var v)
            && v.ValueKind == JsonValueKind.String)
        {
            return v.GetString();
        }
        return null;
    }
}
