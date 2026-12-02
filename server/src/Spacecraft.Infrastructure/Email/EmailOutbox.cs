using System.Threading.Channels;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Spacecraft.Application.Auth;
using Spacecraft.Application.Common;

namespace Spacecraft.Infrastructure.Email;

/// <summary>
/// Hands emails to a background dispatcher instead of sending inside the request. Besides keeping requests
/// fast, this matters for enumeration resistance: "forgot password" for a real account would otherwise take
/// measurably longer (SMTP round trip) than for an unknown address.
/// </summary>
public sealed class QueuedEmailSender(EmailOutbox queue) : IEmailSender
{
    public Task SendAsync(EmailMessage message, CancellationToken cancellationToken) =>
        queue.Writer.WriteAsync(message, cancellationToken).AsTask();
}

/// <summary>Bounded in-memory queue. Messages still queued at shutdown are lost; users can request a new link.</summary>
public sealed class EmailOutbox
{
    private readonly Channel<EmailMessage> _channel = Channel.CreateBounded<EmailMessage>(new BoundedChannelOptions(1000)
    {
        FullMode = BoundedChannelFullMode.Wait,
        SingleReader = true,
    });

    public ChannelWriter<EmailMessage> Writer => _channel.Writer;

    public ChannelReader<EmailMessage> Reader => _channel.Reader;
}

/// <summary>Sends queued emails one at a time with a few retries.</summary>
public sealed partial class EmailDispatcher(EmailOutbox queue, SmtpEmailSender sender, ILogger<EmailDispatcher> logger) : BackgroundService
{
    private const int MaxAttempts = 3;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await foreach (var message in queue.Reader.ReadAllAsync(stoppingToken))
        {
            for (var attempt = 1; attempt <= MaxAttempts; attempt++)
            {
                try
                {
                    await sender.SendAsync(message, stoppingToken);
                    break;
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    LogSendFailed(logger, EmailMasker.Mask(message.To), attempt, ex.GetType().Name);
                    if (attempt < MaxAttempts)
                    {
                        await Task.Delay(TimeSpan.FromSeconds(attempt * 2), stoppingToken);
                    }
                }
            }
        }
    }

    [LoggerMessage(EventId = 1302, EventName = "EmailDeliveryFailed", Level = LogLevel.Error,
        Message = "Email to {Recipient} failed (attempt {Attempt}): {Error}.")]
    private static partial void LogSendFailed(ILogger logger, string recipient, int attempt, string error);
}
