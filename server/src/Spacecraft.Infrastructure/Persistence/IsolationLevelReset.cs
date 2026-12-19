using System.Data;
using System.Data.Common;
using System.Runtime.CompilerServices;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace Spacecraft.Infrastructure.Persistence;

/// <summary>
/// Puts a connection back at READ COMMITTED when a transaction that started at another isolation level ends. SQL Server
/// keeps a session's isolation level after the transaction, and a pooled connection keeps it for its next user, so one
/// Serializable transaction (deactivating a user, deleting an account) left later requests running Serializable: the
/// photo job worker's READPAST claim failed, and ordinary reads took range locks that held up other writes (found in
/// the Phase 16 gate).
/// </summary>
internal sealed class IsolationLevelReset : DbTransactionInterceptor
{
    public static readonly IsolationLevelReset Instance = new();

    private const string ResetSql = "SET TRANSACTION ISOLATION LEVEL READ COMMITTED";

    // Weak, so a transaction that is never ended (a dropped connection) doesn't keep its entry alive.
    private readonly ConditionalWeakTable<DbTransaction, object> _needsReset = [];

    private IsolationLevelReset() { }

    public override DbTransaction TransactionStarted(DbConnection connection, TransactionEndEventData eventData, DbTransaction result)
    {
        Track(result);
        return result;
    }

    public override ValueTask<DbTransaction> TransactionStartedAsync(
        DbConnection connection, TransactionEndEventData eventData, DbTransaction result, CancellationToken cancellationToken = default)
    {
        Track(result);
        return ValueTask.FromResult(result);
    }

    public override void TransactionCommitted(DbTransaction transaction, TransactionEndEventData eventData) => Reset(transaction, eventData);

    public override Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData, CancellationToken cancellationToken = default) =>
        ResetAsync(transaction, eventData, cancellationToken);

    public override void TransactionRolledBack(DbTransaction transaction, TransactionEndEventData eventData) => Reset(transaction, eventData);

    public override Task TransactionRolledBackAsync(DbTransaction transaction, TransactionEndEventData eventData, CancellationToken cancellationToken = default) =>
        ResetAsync(transaction, eventData, cancellationToken);

    private void Track(DbTransaction transaction)
    {
        if (transaction.IsolationLevel is not (IsolationLevel.ReadCommitted or IsolationLevel.Unspecified))
        {
            _needsReset.AddOrUpdate(transaction, true);
        }
    }

    private DbConnection? ConnectionToReset(DbTransaction transaction, TransactionEndEventData eventData)
    {
        if (!_needsReset.Remove(transaction))
        {
            return null;
        }

        var connection = eventData.Context?.Database.GetDbConnection();
        return connection is { State: ConnectionState.Open } ? connection : null;
    }

    private void Reset(DbTransaction transaction, TransactionEndEventData eventData)
    {
        var connection = ConnectionToReset(transaction, eventData);
        if (connection is not null)
        {
            using var command = connection.CreateCommand();
            command.CommandText = ResetSql;
            command.ExecuteNonQuery();
        }
    }

    private async Task ResetAsync(DbTransaction transaction, TransactionEndEventData eventData, CancellationToken cancellationToken)
    {
        var connection = ConnectionToReset(transaction, eventData);
        if (connection is not null)
        {
            await using var command = connection.CreateCommand();
            command.CommandText = ResetSql;
            await command.ExecuteNonQueryAsync(cancellationToken);
        }
    }
}
