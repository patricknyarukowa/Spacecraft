namespace Spacecraft.Application.Common;

/// <summary>An outgoing email. Bodies contain links to time-limited tokens only, never secrets (ADR-028).</summary>
public sealed record EmailMessage(string To, string Subject, string HtmlBody, string TextBody);

public interface IEmailSender
{
    Task SendAsync(EmailMessage message, CancellationToken cancellationToken);
}

/// <summary>Checks a candidate password against known breaches without sending the password anywhere (ADR-031).</summary>
public interface IBreachedPasswordChecker
{
    Task<bool> IsBreachedAsync(string password, CancellationToken cancellationToken);
}

/// <summary>Who is calling and from where; read from the HTTP request by the API.</summary>
public sealed record RequestContext(string? IpAddress, string? UserAgent)
{
    public static RequestContext None { get; } = new(null, null);
}
