using System.Net.Http;
using System.Text.Json;
using MlioNixSync.Models;

namespace MlioNixSync.Services;

public class MlioNixClient
{
    private readonly HttpClient _http;
    private string _baseUrl = "http://127.0.0.1:50400";

    public static bool TryValidateLoopbackBaseUrl(string? raw, out string normalized)
    {
        normalized = "";
        if (string.IsNullOrWhiteSpace(raw)) return false;
        string trimmed = raw.Trim().TrimEnd('/');
        if (!Uri.TryCreate(trimmed, UriKind.Absolute, out Uri? uri)) return false;
        if (uri.Scheme != Uri.UriSchemeHttp) return false;
        if (!string.IsNullOrEmpty(uri.UserInfo)) return false;
        string host = uri.Host.ToLowerInvariant();
        if (!(uri.IsLoopback || host == "127.0.0.1" || host == "localhost" || host == "::1" || host == "[::1]"))
            return false;
        normalized = uri.GetLeftPart(UriPartial.Authority).TrimEnd('/');
        return true;
    }

    public string BaseUrl
    {
        get => _baseUrl;
        set
        {
            if (!TryValidateLoopbackBaseUrl(value, out string normalized))
                throw new ArgumentException("BaseUrl must be an http:// loopback URL without credentials.", nameof(value));
            _baseUrl = normalized;
        }
    }

    private static string SanitizeException(Exception ex)
    {
        return ex switch
        {
            OperationCanceledException or TaskCanceledException => "请求超时",
            HttpRequestException => "本地服务连接失败",
            JsonException => "本地服务响应格式异常",
            _ => "本地服务调用失败"
        };
    }

    public MlioNixClient()
    {
        var handler = new SocketsHttpHandler
        {
            UseProxy = false,
            AllowAutoRedirect = false,
            PooledConnectionLifetime = TimeSpan.FromMinutes(2),
        };
        _http = new HttpClient(handler)
        {
            Timeout = TimeSpan.FromSeconds(90),
        };
        var token = Environment.GetEnvironmentVariable("MLIONIX_LOCAL_API_TOKEN")?.Trim();
        Environment.SetEnvironmentVariable("MLIONIX_LOCAL_API_TOKEN", null);
        if (!string.IsNullOrEmpty(token))
        {
            _http.DefaultRequestHeaders.Authorization =
                new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token);
        }
    }

    public async Task<bool> CheckHealthAsync(CancellationToken ct = default)
    {
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(2));
            using var resp = await _http.GetAsync($"{BaseUrl}/api/v1/status", cts.Token);
            if (!resp.IsSuccessStatusCode) return false;
            var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(cts.Token));
            return doc.RootElement.TryGetProperty("code", out var c) && c.GetInt32() == 0;
        }
        catch
        {
            return false;
        }
    }

    public async Task<List<ProfileItem>> FetchAllProfilesAsync(CancellationToken ct = default)
    {
        var result = new List<ProfileItem>();
        int page = 1;
        const int pageSize = 200;

        while (page <= 25)
        {
            string url = $"{BaseUrl}/api/v1/user/list?page={page}&page_size={pageSize}";
            using var resp = await _http.GetAsync(url, ct);
            resp.EnsureSuccessStatusCode();
            using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(ct));
            if (!doc.RootElement.TryGetProperty("code", out var codeEl) || codeEl.GetInt32() != 0)
                break;

            if (!doc.RootElement.TryGetProperty("data", out var dataEl) ||
                !dataEl.TryGetProperty("list", out var listEl) ||
                listEl.ValueKind != JsonValueKind.Array)
                break;

            int count = 0;
            foreach (var item in listEl.EnumerateArray())
            {
                count++;
                string id = item.TryGetProperty("user_id", out var uid) ? uid.GetString() ?? "" : "";
                if (string.IsNullOrWhiteSpace(id)) continue;
                string name = item.TryGetProperty("name", out var nm) ? nm.GetString() ?? "" : "";
                string group = item.TryGetProperty("group_id", out var gp) ? gp.GetString() ?? "" : "";
                string serialStr = item.TryGetProperty("serial_number", out var sn) ? sn.ToString() : "";
                int serial = int.TryParse(serialStr, out int s) ? s : (int.TryParse(id, out int idNum) ? idNum : 0);

                result.Add(new ProfileItem
                {
                    ProfileId = id,
                    Name = name,
                    SerialNumber = serial,
                    GroupId = group,
                });
            }

            if (count < pageSize) break;
            page++;
        }

        // Sort strictly by numeric SerialNumber / numeric ID (1 .. 150)
        return result
            .OrderBy(p => int.TryParse(p.ProfileId, out int n) ? n : (p.SerialNumber > 0 ? p.SerialNumber : int.MaxValue))
            .ThenBy(p => p.ProfileId, StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    public async Task<(bool Ok, int DebugPort, string Ws, string Error)> StartProfileAsync(string profileId, CancellationToken ct = default)
    {
        try
        {
            string url = $"{BaseUrl}/api/v1/browser/start?user_id={Uri.EscapeDataString(profileId)}";
            using var resp = await _http.GetAsync(url, ct);
            string json = await resp.Content.ReadAsStringAsync(ct);
            using var doc = JsonDocument.Parse(json);
            int code = doc.RootElement.TryGetProperty("code", out var c) ? c.GetInt32() : -1;
            if (code != 0)
            {
                string msg = doc.RootElement.TryGetProperty("msg", out var m) ? m.GetString() ?? "启动失败" : "启动失败";
                return (false, 0, "", msg);
            }
            int port = 0;
            string ws = "";
            if (doc.RootElement.TryGetProperty("data", out var data))
            {
                if (data.TryGetProperty("debug_port", out var dp))
                    int.TryParse(dp.ToString(), out port);
                if (data.TryGetProperty("ws", out var wsObj) && wsObj.ValueKind == JsonValueKind.Object &&
                    wsObj.TryGetProperty("puppeteer", out var pup))
                    ws = pup.GetString() ?? "";
            }
            return (true, port, ws, "");
        }
        catch (Exception ex)
        {
            return (false, 0, "", SanitizeException(ex));
        }
    }

    public async Task<(bool Ok, string Error)> StopProfileAsync(string profileId, CancellationToken ct = default)
    {
        try
        {
            string url = $"{BaseUrl}/api/v1/browser/stop?user_id={Uri.EscapeDataString(profileId)}";
            using var resp = await _http.GetAsync(url, ct);
            string json = await resp.Content.ReadAsStringAsync(ct);
            using var doc = JsonDocument.Parse(json);
            int code = doc.RootElement.TryGetProperty("code", out var c) ? c.GetInt32() : -1;
            if (code != 0)
            {
                string msg = doc.RootElement.TryGetProperty("msg", out var m) ? m.GetString() ?? "关闭失败" : "关闭失败";
                return (false, msg);
            }
            return (true, "");
        }
        catch (Exception ex)
        {
            return (false, SanitizeException(ex));
        }
    }

    public async Task SetWindowFitPausedAsync(bool paused)
    {
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            using var content = new StringContent(
                paused ? "{\"paused\":true}" : "{\"paused\":false}",
                System.Text.Encoding.UTF8,
                "application/json");
            using var _ = await _http.PostAsync($"{BaseUrl}/ui/api/sync/window-fit", content, cts.Token);
        }
        catch
        {
            // Older sidecar or offline mode: safe to ignore
        }
    }
}
