using System.Security.Claims;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Options;

namespace CookieLab.Handlers;

// No HttpContext or cookie escapes the invocation except a deliberately captured
// immutable snapshot in the circuit. Clear the ambient holder even in child tasks.
public sealed class HubCookieFilter(IOptionsMonitor<CookieAuthenticationOptions> options) : IHubFilter
{
    internal sealed class Snapshot(string cookie, string account, DateTimeOffset expires)
    {
        internal string Cookie { get; } = cookie;
        internal string Account { get; } = account;
        internal DateTimeOffset Expires { get; } = expires;
    }
    internal sealed class Frame(Snapshot? snapshot, string status)
    {
        internal Snapshot? Snapshot { get; set; } = snapshot;
        internal string Status { get; } = status;
    }
    private static readonly AsyncLocal<Frame?> current = new();
    internal static Frame? Current => current.Value;
    internal static string? AccountOf(ClaimsPrincipal? principal)
    {
        var identities = principal?.Identities.Where(x => x.IsAuthenticated).ToArray();
        if (identities is not { Length: 1 }) return null;
        var claims = identities[0].FindAll(ClaimTypes.NameIdentifier).ToArray();
        return claims.Length == 1 && !string.IsNullOrWhiteSpace(claims[0].Value) ? claims[0].Value : null;
    }
    public async ValueTask<object?> InvokeMethodAsync(HubInvocationContext invocation,
        Func<HubInvocationContext, ValueTask<object?>> next)
    {
        if (invocation.HubMethodName is not ("StartCircuit" or "ConnectCircuit"))
            return await next(invocation);
        var previous = current.Value;
        var frame = Capture(invocation.Context);
        current.Value = frame;
        try { return await next(invocation); }
        finally { frame.Snapshot = null; current.Value = previous; }
    }
    private Frame Capture(HubCallerContext caller)
    {
        var context = caller.GetHttpContext();
        if (context is null) return new(null, "missing-hub-context");
        var account = AccountOf(caller.User);
        if (account is null) return new(null, "missing-account");
        var config = options.Get("LabCookie");
        var raw = config.CookieManager.GetRequestCookie(context, "Lab.Auth");
        if (string.IsNullOrWhiteSpace(raw)) return new(null, "missing-cookie");
        var ticket = config.TicketDataFormat.Unprotect(raw);
        if (ticket is null || AccountOf(ticket.Principal) != account ||
            ticket.Properties.ExpiresUtc is not { } expires || expires <= DateTimeOffset.UtcNow)
            return new(null, "invalid-ticket");
        return new(new(raw, account, expires), "captured");
    }
}
