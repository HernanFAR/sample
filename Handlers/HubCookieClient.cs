using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Components.Authorization;
using Microsoft.AspNetCore.Components.Server.Circuits;

namespace CookieLab.Handlers;

public sealed class HubCookieClient(AuthenticationStateProvider states) : CircuitHandler, IDisposable
{
    private readonly HttpClient client = new(new HttpClientHandler { UseCookies = false, AllowAutoRedirect = false });
    private readonly string scopeId = Guid.NewGuid().ToString("N");
    private HubCookieFilter.Snapshot? snapshot;
    private string captureStatus = "not-connected";
    private int connectionUps;

    public override Task OnConnectionUpAsync(Circuit circuit, CancellationToken cancellationToken)
    {
        connectionUps++;
        snapshot = HubCookieFilter.Current?.Snapshot;
        captureStatus = HubCookieFilter.Current?.Status ?? "missing-ambient-frame";
        return Task.CompletedTask;
    }

    public override Task OnConnectionDownAsync(Circuit circuit, CancellationToken cancellationToken)
    {
        snapshot = null;
        return Task.CompletedTask;
    }

    public async Task<string> ProbeAsync(Uri target)
    {
        var account = HubCookieFilter.AccountOf((await states.GetAuthenticationStateAsync()).User);
        var captured = snapshot;
        var usable = captured is not null && account is not null &&
            account == captured.Account && captured.Expires > DateTimeOffset.UtcNow;
        using var request = new HttpRequestMessage(HttpMethod.Get, target);
        if (usable) request.Headers.TryAddWithoutValidation("Cookie", "Lab.Auth=" + captured!.Cookie);
        using var response = await client.SendAsync(request);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return JsonSerializer.Serialize(new
        {
            scopeId, connectionUps, captureStatus, usable,
            account, owner = doc.RootElement.Clone()
        });
    }

    public void Dispose() => client.Dispose();
}
