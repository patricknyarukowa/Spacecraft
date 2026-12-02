using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Respawn;
using Spacecraft.Infrastructure.Persistence;
using Testcontainers.MsSql;

namespace Spacecraft.Api.IntegrationTests.Infrastructure;

/// <summary>Image pins for Testcontainers; keep in step with docker-compose.yml.</summary>
public static class TestImages
{
    public const string SqlServer = "mcr.microsoft.com/mssql/server:2025-CU9-GDR1-ubuntu-24.04";
}

/// <summary>
/// One real SQL Server container shared by every test in the "database" collection (ADR-032). Requires Docker.
/// Migrations are applied once. Tests use unique emails, so most need no reset; tests that depend on global
/// state (for example "no admin exists") call <see cref="ResetAsync"/>, which clears data with Respawn.
/// </summary>
public sealed class SqlServerFixture : IAsyncLifetime
{
    private readonly MsSqlContainer _container = new MsSqlBuilder(TestImages.SqlServer).Build();
    private Respawner? _respawner;

    public DatabaseApiFactory Factory { get; private set; } = null!;

    public string ConnectionString { get; private set; } = string.Empty;

    public async ValueTask InitializeAsync()
    {
        await _container.StartAsync();
        ConnectionString = new SqlConnectionStringBuilder(_container.GetConnectionString())
        {
            InitialCatalog = "Spacecraft",
        }.ConnectionString;

        Factory = new DatabaseApiFactory(ConnectionString);
        await using var scope = Factory.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<AppDbContext>().Database.MigrateAsync();
    }

    /// <summary>Deletes all rows except seeded reference data (roles, room templates) and the migrations history.</summary>
    public async Task ResetAsync()
    {
        await using var connection = new SqlConnection(ConnectionString);
        await connection.OpenAsync();
        _respawner ??= await Respawner.CreateAsync(connection, new RespawnerOptions
        {
            DbAdapter = DbAdapter.SqlServer,
            TablesToIgnore = ["__EFMigrationsHistory", "Roles", "RoomTemplates"], // reference data seeded by migrations
        });
        await _respawner.ResetAsync(connection);
    }

    public async ValueTask DisposeAsync()
    {
        if (Factory is not null)
        {
            await Factory.DisposeAsync();
        }

        await _container.DisposeAsync();
    }
}

public sealed class DatabaseApiFactory(string connectionString) : ApiFactory(connectionString);

[CollectionDefinition(Name)]
public sealed class DatabaseTests : ICollectionFixture<SqlServerFixture>
{
    public const string Name = "database";
}
