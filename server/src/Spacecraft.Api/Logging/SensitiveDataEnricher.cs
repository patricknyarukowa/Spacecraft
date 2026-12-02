using Serilog.Core;
using Serilog.Events;
using Spacecraft.Application.Auth;

namespace Spacecraft.Api.Logging;

/// <summary>
/// Last line of defence for log hygiene (PLAN section 4.11): any property whose name suggests a secret is replaced,
/// and email-like values in "email" properties are masked. Code should never log these in the first place.
/// </summary>
public sealed class SensitiveDataEnricher : ILogEventEnricher
{
    public const string Redacted = "[redacted]";

    private static readonly string[] SecretMarkers = ["password", "token", "secret", "authorization", "cookie", "signingkey", "connectionstring"];

    public void Enrich(LogEvent logEvent, ILogEventPropertyFactory propertyFactory)
    {
        ArgumentNullException.ThrowIfNull(logEvent);
        foreach (var (name, value) in logEvent.Properties.ToList())
        {
            if (SecretMarkers.Any(marker => name.Contains(marker, StringComparison.OrdinalIgnoreCase)))
            {
                logEvent.AddOrUpdateProperty(new LogEventProperty(name, new ScalarValue(Redacted)));
            }
            else if (name.Contains("email", StringComparison.OrdinalIgnoreCase)
                && value is ScalarValue { Value: string text }
                && text.Contains('@', StringComparison.Ordinal))
            {
                logEvent.AddOrUpdateProperty(new LogEventProperty(name, new ScalarValue(EmailMasker.Mask(text))));
            }
        }
    }
}
