using MailKit;
using MailKit.Net.Smtp;
using MailKit.Security;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using MimeKit;
using Spacecraft.Application.Auth;
using Spacecraft.Application.Common;
using Spacecraft.Infrastructure.Configuration;

namespace Spacecraft.Infrastructure.Email;

/// <summary>SMTP delivery with MailKit (ADR-028). Mailpit in development; STARTTLS is required elsewhere.</summary>
public sealed partial class SmtpEmailSender(IOptions<EmailSettings> settings, ILogger<SmtpEmailSender> logger) : IEmailSender
{
    private readonly EmailSettings _settings = settings.Value;

    public async Task SendAsync(EmailMessage message, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(message);

        using var mime = new MimeMessage();
        mime.From.Add(new MailboxAddress(_settings.FromName, _settings.FromAddress));
        mime.To.Add(MailboxAddress.Parse(message.To));
        mime.Subject = message.Subject;
        mime.Body = new BodyBuilder { HtmlBody = message.HtmlBody, TextBody = message.TextBody }.ToMessageBody();

        using var client = new SmtpClient { Timeout = 10_000 };
        var security = _settings.RequireTls ? SecureSocketOptions.StartTls : SecureSocketOptions.None;
        await client.ConnectAsync(_settings.Host, _settings.Port, security, cancellationToken);
        if (!string.IsNullOrEmpty(_settings.Username))
        {
            await client.AuthenticateAsync(_settings.Username, _settings.Password ?? string.Empty, cancellationToken);
        }

        await client.SendAsync(new SendRequest(mime), cancellationToken);
        await client.DisconnectAsync(quit: true, cancellationToken);
        var recipient = EmailMasker.Mask(message.To);
        LogSent(logger, message.Subject, recipient);
    }

    [LoggerMessage(EventId = 1301, EventName = "EmailSent", Level = LogLevel.Information, Message = "Sent \"{Subject}\" to {Recipient}.")]
    private static partial void LogSent(ILogger logger, string subject, string recipient);
}
