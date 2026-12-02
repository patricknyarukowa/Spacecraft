using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.Logging;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Auth;
using Spacecraft.Infrastructure.Identity;

namespace Spacecraft.Infrastructure.Auth;

/// <summary>
/// Bundled fallback list: SecLists' top one million passwords filtered to the 12+ character entries that
/// our length rule would otherwise accept (about 31,000). Compared case-insensitively, which is stricter.
/// </summary>
public sealed class CommonPasswordList
{
    private const string ResourceName = "Spacecraft.CommonPasswords";

    private readonly Lazy<HashSet<string>> _passwords = new(Load);

    public int Count => _passwords.Value.Count;

    public bool Contains(string password) => _passwords.Value.Contains(password);

    private static HashSet<string> Load()
    {
        using var resource = typeof(CommonPasswordList).Assembly.GetManifestResourceStream(ResourceName)
            ?? throw new InvalidOperationException($"Embedded resource '{ResourceName}' is missing.");
        using var gzip = new GZipStream(resource, CompressionMode.Decompress);
        using var reader = new StreamReader(gzip, Encoding.UTF8);

        var set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        while (reader.ReadLine() is { } line)
        {
            if (line.Length > 0)
            {
                set.Add(line);
            }
        }

        return set;
    }
}

/// <summary>
/// Have I Been Pwned range check with k-anonymity (ADR-031): only the first five hex characters of the
/// SHA-1 leave the server, padding hides the response size, and the outbound host is fixed (A10).
/// Falls back to <see cref="CommonPasswordList"/> when HIBP is unreachable, and fails open only after that.
/// </summary>
public sealed partial class HibpBreachedPasswordChecker(
    HttpClient http,
    CommonPasswordList commonPasswords,
    ILogger<HibpBreachedPasswordChecker> logger) : IBreachedPasswordChecker
{
    public static readonly Uri BaseAddress = new("https://api.pwnedpasswords.com/");

    public async Task<bool> IsBreachedAsync(string password, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(password);
        if (commonPasswords.Contains(password))
        {
            return true;
        }

#pragma warning disable CA5350 // SHA-1 is what the HIBP range API is keyed on; it is not used for security here.
        var hash = Convert.ToHexString(SHA1.HashData(Encoding.UTF8.GetBytes(password)));
#pragma warning restore CA5350
        var prefix = hash[..5];
        var suffix = hash[5..];

        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, new Uri($"range/{prefix}", UriKind.Relative));
            request.Headers.Add("Add-Padding", "true");
            using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
            response.EnsureSuccessStatusCode();

            var body = await response.Content.ReadAsStringAsync(cancellationToken);
            return ContainsSuffix(body, suffix);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !cancellationToken.IsCancellationRequested)
        {
            LogHibpUnavailable(logger, ex.GetType().Name);
            return false; // The bundled list already passed; fail open rather than block every registration.
        }
    }

    /// <summary>Parses "SUFFIX:COUNT" lines. Padding entries have a count of 0 and are ignored.</summary>
    internal static bool ContainsSuffix(string body, string suffix)
    {
        foreach (var line in body.AsSpan().EnumerateLines())
        {
            var colon = line.IndexOf(':');
            if (colon <= 0 || !line[..colon].Equals(suffix, StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            return int.TryParse(line[(colon + 1)..].Trim(), out var count) && count > 0;
        }

        return false;
    }

    [LoggerMessage(EventId = 1201, EventName = "BreachCheckUnavailable", Level = LogLevel.Warning,
        Message = "HIBP range check unavailable ({Error}); used the bundled list only.")]
    private static partial void LogHibpUnavailable(ILogger logger, string error);
}

/// <summary>
/// Identity password validator for everything beyond length: the maximum length, the breach check, and
/// context words (the password must not be the email or display name). No composition rules (NIST 800-63B).
/// </summary>
public sealed class PolicyPasswordValidator(IBreachedPasswordChecker breaches) : IPasswordValidator<AppUser>
{
    public const string BreachedCode = "PasswordBreached";

    public async Task<IdentityResult> ValidateAsync(UserManager<AppUser> manager, AppUser user, string? password)
    {
        ArgumentNullException.ThrowIfNull(user);
        if (string.IsNullOrEmpty(password))
        {
            return IdentityResult.Failed(new IdentityError { Code = "PasswordRequired", Description = "Enter a password." });
        }

        if (password.Length > PasswordRules.MaxLength)
        {
            return IdentityResult.Failed(new IdentityError
            {
                Code = "PasswordTooLong",
                Description = $"Use at most {PasswordRules.MaxLength} characters.",
            });
        }

        if (IsContextWord(password, user.Email) || IsContextWord(password, user.DisplayName))
        {
            return IdentityResult.Failed(new IdentityError
            {
                Code = "PasswordIsPersonal",
                Description = "Do not use your email address or name as your password.",
            });
        }

        if (await breaches.IsBreachedAsync(password, CancellationToken.None))
        {
            return IdentityResult.Failed(new IdentityError
            {
                Code = BreachedCode,
                Description = "This password has appeared in a data breach, so it is easy to guess. Choose a different one.",
            });
        }

        return IdentityResult.Success;
    }

    private static bool IsContextWord(string password, string? word) =>
        !string.IsNullOrWhiteSpace(word) && string.Equals(password.Trim(), word.Trim(), StringComparison.OrdinalIgnoreCase);
}
