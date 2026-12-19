using System.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Api.IntegrationTests;

/// <summary>
/// SQL Server keeps a session's isolation level after a transaction ends, and a pooled connection keeps it for its next
/// user. Found in the Phase 16 gate: after an admin deactivation (Serializable), the photo job worker's claim failed
/// with "You can only specify the READPAST lock in the READ COMMITTED or REPEATABLE READ isolation levels", and
/// ordinary requests ran Serializable, holding range locks that held up other writes for seconds.
/// </summary>
[Collection(DatabaseTests.Name)]
public sealed class PooledIsolationTests(SqlServerFixture fixture)
{
    private const short ReadCommitted = 2;
    private const short Serializable = 4;

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_connection_is_back_at_read_committed_when_a_serializable_transaction_ends(bool commit)
    {
        var ct = TestContext.Current.CancellationToken;
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();

        // Keep one connection open throughout, so the check reads the same session the transaction used. The app's
        // retrying strategy needs the whole unit inside it, as the services that use Serializable do.
        await db.Database.OpenConnectionAsync(ct);
        try
        {
            var after = await db.Database.CreateExecutionStrategy().ExecuteAsync(async token =>
            {
                await using (var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, token))
                {
                    (await LevelAsync(db, token)).Should().Be(Serializable);
                    if (commit)
                    {
                        await transaction.CommitAsync(token);
                    }
                    else
                    {
                        await transaction.RollbackAsync(token);
                    }
                }

                return await LevelAsync(db, token);
            }, ct);

            after.Should().Be(ReadCommitted, "the next user of this connection must not inherit Serializable");
        }
        finally
        {
            await db.Database.CloseConnectionAsync();
        }
    }

    private static Task<short> LevelAsync(AppDbContext db, CancellationToken ct) =>
        db.Database.SqlQuery<short>($"SELECT transaction_isolation_level AS Value FROM sys.dm_exec_sessions WHERE session_id = @@SPID")
            .SingleAsync(ct);
}
