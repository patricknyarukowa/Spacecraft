using Serilog.Events;
using Serilog.Parsing;
using Spacecraft.Api.Logging;
using Spacecraft.Infrastructure.Auth;

namespace Spacecraft.Api.IntegrationTests.Auth;

/// <summary>Focused tests for auth building blocks that live in the Api and Infrastructure projects (no host, no database).</summary>
public sealed class AuthComponentTests
{
    [Fact]
    public void Log_enricher_redacts_secrets_and_masks_emails()
    {
        var logEvent = new LogEvent(DateTimeOffset.UtcNow, LogEventLevel.Information, null, new MessageTemplateParser().Parse("x"),
        [
            new LogEventProperty("Password", new ScalarValue("hunter2")),
            new LogEventProperty("RefreshToken", new ScalarValue("abc")),
            new LogEventProperty("Authorization", new ScalarValue("Bearer xyz")),
            new LogEventProperty("Email", new ScalarValue("pat@example.com")),
            new LogEventProperty("UserId", new ScalarValue("42")),
        ]);

        new SensitiveDataEnricher().Enrich(logEvent, null!);

        Value(logEvent, "Password").Should().Be(SensitiveDataEnricher.Redacted);
        Value(logEvent, "RefreshToken").Should().Be(SensitiveDataEnricher.Redacted);
        Value(logEvent, "Authorization").Should().Be(SensitiveDataEnricher.Redacted);
        Value(logEvent, "Email").Should().Be("p***@e***.com");
        Value(logEvent, "UserId").Should().Be("42");
    }

    [Fact]
    public void Hibp_response_parsing_ignores_padding_and_other_suffixes()
    {
        const string body = "0018A45C4D1DEF81644B54AB7F969B88D65:3\r\n1E4C9B93F3F0682250B6CF8331B7EE68FD8:0\r\nABCDEF:12";

        HibpBreachedPasswordChecker.ContainsSuffix(body, "0018a45c4d1def81644b54ab7f969b88d65").Should().BeTrue();
        HibpBreachedPasswordChecker.ContainsSuffix(body, "1E4C9B93F3F0682250B6CF8331B7EE68FD8").Should().BeFalse("count 0 is padding");
        HibpBreachedPasswordChecker.ContainsSuffix(body, "FFFFFF").Should().BeFalse();
    }

    [Fact]
    public void The_bundled_common_password_list_loads_and_matches_case_insensitively()
    {
        var list = new CommonPasswordList();

        list.Count.Should().BeGreaterThan(29_000, "31,094 entries, fewer after case-insensitive de-duplication");
        list.Contains("qwerty123456").Should().BeTrue();
        list.Contains("QWERTY123456").Should().BeTrue();
        list.Contains("a truly unusual passphrase 9f3k").Should().BeFalse();
    }

    private static string? Value(LogEvent logEvent, string name) => (logEvent.Properties[name] as ScalarValue)?.Value?.ToString();
}
