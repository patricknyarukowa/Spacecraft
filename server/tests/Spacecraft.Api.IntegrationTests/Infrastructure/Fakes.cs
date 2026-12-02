using System.Collections.Concurrent;
using System.Text.RegularExpressions;
using Spacecraft.Application.Common;

namespace Spacecraft.Api.IntegrationTests.Infrastructure;

/// <summary>Captures emails instead of sending them. Tests use unique addresses, so lookups by recipient are isolated.</summary>
public sealed partial class FakeEmailSender : IEmailSender
{
    private readonly ConcurrentQueue<EmailMessage> _sent = new();

    public IReadOnlyCollection<EmailMessage> Sent => _sent;

    public Task SendAsync(EmailMessage message, CancellationToken cancellationToken)
    {
        _sent.Enqueue(message);
        return Task.CompletedTask;
    }

    public IReadOnlyList<EmailMessage> To(string email) =>
        _sent.Where(m => string.Equals(m.To, email, StringComparison.OrdinalIgnoreCase)).ToList();

    /// <summary>Parses the key/value pairs in the URL fragment of the first link in the plain-text body.</summary>
    public static IReadOnlyDictionary<string, string> LinkFragment(EmailMessage message)
    {
        ArgumentNullException.ThrowIfNull(message);
        var link = LinkPattern().Match(message.TextBody);
        if (!link.Success)
        {
            throw new InvalidOperationException("The email contains no link with a fragment.");
        }

        return link.Groups["fragment"].Value.Split('&')
            .Select(pair => pair.Split('=', 2))
            .ToDictionary(p => p[0], p => Uri.UnescapeDataString(p[1]));
    }

    [GeneratedRegex(@"https?://\S+?#(?<fragment>\S+)")]
    private static partial Regex LinkPattern();
}

/// <summary>Deterministic breach check: only <see cref="BreachedPassword"/> counts as breached.</summary>
public sealed class FakeBreachedPasswordChecker : IBreachedPasswordChecker
{
    public const string BreachedPassword = "breached-but-long-enough";

    public Task<bool> IsBreachedAsync(string password, CancellationToken cancellationToken) =>
        Task.FromResult(password == BreachedPassword);
}
