using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Spacecraft.Application.Auth;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Auth;
using Spacecraft.Infrastructure.Audit;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Auth;

/// <summary>A refresh token as handed to the client once; only its hash is stored.</summary>
public sealed record IssuedRefreshToken(string Token, Guid FamilyId, DateTimeOffset ExpiresAt);

/// <summary>Outcome of presenting a refresh token.</summary>
public enum RefreshOutcome
{
    Rotated,
    Invalid,
    ReuseDetected,
}

/// <summary>
/// Refresh-token families with rotation and reuse detection (ADR-013). Rotation marks the presented token
/// with a conditional UPDATE (<c>WHERE RevokedAt IS NULL</c>), so of two concurrent refreshes with the
/// same token exactly one wins and the other is treated as reuse.
/// </summary>
public sealed partial class RefreshTokenService(
    AppDbContext db,
    AuditWriter audit,
    TimeProvider time,
    IOptions<AuthSettings> settings,
    ILogger<RefreshTokenService> logger)
{
    private readonly AuthSettings _settings = settings.Value;

    public async Task<IssuedRefreshToken> StartFamilyAsync(
        Guid userId,
        ClientType client,
        RequestContext request,
        CancellationToken cancellationToken,
        bool multiFactor = false)
    {
        ArgumentNullException.ThrowIfNull(request);
        var (token, hash) = RefreshTokenCodec.Generate();
        var entity = RefreshToken.StartFamily(
            userId, hash, client, request.UserAgent, time.GetUtcNow(),
            _settings.RefreshSlidingLifetime(client), _settings.RefreshAbsoluteLifetime, multiFactor);

        db.RefreshTokens.Add(entity);
        await db.SaveChangesAsync(cancellationToken);
        return new IssuedRefreshToken(token, entity.FamilyId, entity.ExpiresAt);
    }

    /// <summary>
    /// Validates and rotates a presented token. A token is only accepted through the channel it was issued
    /// for (<paramref name="expectedClient"/>: web tokens from the CSRF-checked cookie, mobile tokens from the body).
    /// <paramref name="isEligible"/> decides whether the token's user may still hold a session (active,
    /// confirmed, no forced password change); if not, the family is revoked.
    /// </summary>
    public async Task<(RefreshOutcome Outcome, RefreshToken? Current, IssuedRefreshToken? Next)> RotateAsync(
        string? presentedToken,
        ClientType expectedClient,
        RequestContext request,
        Func<Guid, CancellationToken, Task<bool>> isEligible,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(isEligible);
        if (!RefreshTokenCodec.TryHash(presentedToken, out var hash))
        {
            return (RefreshOutcome.Invalid, null, null);
        }

        var current = await db.RefreshTokens.AsNoTracking().SingleOrDefaultAsync(t => t.TokenHash == hash, cancellationToken);
        if (current is null || current.ClientType != expectedClient)
        {
            return (RefreshOutcome.Invalid, null, null);
        }

        var now = time.GetUtcNow();
        if (current.RevokedReason == RefreshTokenRevocationReason.Rotated)
        {
            await HandleReuseAsync(current, request, cancellationToken);
            return (RefreshOutcome.ReuseDetected, current, null);
        }

        // The configured web window also binds tokens issued under a longer one, so shortening it takes effect at once.
        var sliding = _settings.RefreshSlidingLifetime(current.ClientType);
        var outlived = current.ClientType == ClientType.Web && now >= current.CreatedAt + sliding;
        if (outlived || !current.IsActive(now))
        {
            return (RefreshOutcome.Invalid, current, null);
        }

        if (!await isEligible(current.UserId, cancellationToken))
        {
            await RevokeFamilyAsync(current.FamilyId, RefreshTokenRevocationReason.Deactivated, cancellationToken);
            return (RefreshOutcome.Invalid, current, null);
        }

        var (token, nextHash) = RefreshTokenCodec.Generate();
        var successor = current.CreateSuccessor(nextHash, request.UserAgent, now, sliding);

        var rotated = await db.Database.CreateExecutionStrategy().ExecuteAsync(async ct =>
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            db.RefreshTokens.Add(successor);
            await db.SaveChangesAsync(ct);

            var updated = await db.RefreshTokens
                .Where(t => t.Id == current.Id && t.RevokedAt == null)
                .ExecuteUpdateAsync(
                    s => s.SetProperty(t => t.RevokedAt, now)
                        .SetProperty(t => t.RevokedReason, RefreshTokenRevocationReason.Rotated)
                        .SetProperty(t => t.ReplacedById, successor.Id),
                    ct);

            if (updated == 0)
            {
                await transaction.RollbackAsync(ct);
                db.Entry(successor).State = EntityState.Detached;
                return false;
            }

            await transaction.CommitAsync(ct);
            return true;
        }, cancellationToken);

        if (!rotated)
        {
            // Another request rotated the same token between our read and our update.
            await HandleReuseAsync(current, request, cancellationToken);
            return (RefreshOutcome.ReuseDetected, current, null);
        }

        return (RefreshOutcome.Rotated, current, new IssuedRefreshToken(token, successor.FamilyId, successor.ExpiresAt));
    }

    /// <summary>Revokes the family of a presented token (logout). Unknown or malformed tokens are ignored.</summary>
    public async Task RevokeFamilyOfAsync(string? presentedToken, RefreshTokenRevocationReason reason, CancellationToken cancellationToken)
    {
        if (!RefreshTokenCodec.TryHash(presentedToken, out var hash))
        {
            return;
        }

        var familyId = await db.RefreshTokens.AsNoTracking()
            .Where(t => t.TokenHash == hash)
            .Select(t => (Guid?)t.FamilyId)
            .SingleOrDefaultAsync(cancellationToken);

        if (familyId is { } id)
        {
            await RevokeFamilyAsync(id, reason, cancellationToken);
        }
    }

    public Task<int> RevokeFamilyAsync(Guid familyId, RefreshTokenRevocationReason reason, CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        return db.RefreshTokens
            .Where(t => t.FamilyId == familyId && t.RevokedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.RevokedAt, now).SetProperty(t => t.RevokedReason, reason), cancellationToken);
    }

    public Task<int> RevokeAllForUserAsync(Guid userId, RefreshTokenRevocationReason reason, CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        return db.RefreshTokens
            .Where(t => t.UserId == userId && t.RevokedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.RevokedAt, now).SetProperty(t => t.RevokedReason, reason), cancellationToken);
    }

    private async Task HandleReuseAsync(RefreshToken token, RequestContext request, CancellationToken cancellationToken)
    {
        var revoked = await RevokeFamilyAsync(token.FamilyId, RefreshTokenRevocationReason.Reuse, cancellationToken);
        LogReuseDetected(logger, token.UserId, token.FamilyId, revoked);

        audit.Add(
            actorUserId: token.UserId,
            action: AuditActions.RefreshTokenReuse,
            targetType: "Session",
            targetId: token.FamilyId.ToString("D"),
            outcome: AuditOutcome.Denied,
            ipAddress: request.IpAddress,
            details: new { revokedTokens = revoked, client = token.ClientType.ToString() });
        await db.SaveChangesAsync(cancellationToken);
    }

    [LoggerMessage(EventId = 1101, EventName = "RefreshReuseDetected", Level = LogLevel.Warning,
        Message = "Refresh token reuse detected for user {UserId}; session family {FamilyId} revoked ({RevokedCount} active tokens).")]
    private static partial void LogReuseDetected(ILogger logger, Guid userId, Guid familyId, int revokedCount);
}
