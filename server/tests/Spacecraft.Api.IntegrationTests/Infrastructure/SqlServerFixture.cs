using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Infrastructure.Persistence;
using Testcontainers.MsSql;

namespace Spacecraft.Api.IntegrationTests.Infrastructure;

/// <summary>Image pins for Testcontainers; keep in step with docker-compose.yml.</summary>
public static class TestImages
{
    public const string SqlServer = "mcr.microsoft.com/mssql/server:2025-CU9-GDR1-ubuntu-24.04";
}

/// <summary>
/// One real SQL Server container shared by every test in the "database" collection (ADR-032).
/// Requires Docker. Migrations are applied once; Respawn resets data between tests from Phase 2 on.
/// </summary>
public sealed class SqlServerFixture : IAsyncLifetime
{
    private readonly MsSqlContainer _container = new MsSqlBuilder(TestImages.SqlServer).Build();

    public DatabaseApiFactory Factory { get; private set; } = null!;

    public async ValueTask InitializeAsync()
    {
        await _container.StartAsync();
        var connectionString = new Microsoft.Data.SqlClient.SqlConnectionStringBuilder(_container.GetConnectionString())
        {
            InitialCatalog = "Spacecraft",
        }.ConnectionString;

        Factory = new DatabaseApiFactory(connectionString);
        await using var scope = Factory.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<AppDbContext>().Database.MigrateAsync();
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
